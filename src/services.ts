import { NotFoundError, Sql, ValidationError, db, sql } from "@elements/app";
import {
  ledgerAccountOptions,
  ledgerBalance,
  reportTransaction,
  reportTransactionChanged,
  reportTransactionRemoved,
} from "./configure";
import { readBankCsv } from "./csv";
import {
  AccountPage,
  AccountSummary,
  BankAccount,
  BankTransaction,
  CsvImportResult,
  DuplicateStatus,
  NewBankAccount,
  NewBankTransaction,
  NewStatement,
  PossibleDuplicate,
  Reconciliation,
  RecordResult,
  Statement,
  StatementPage,
  StatementSummary,
  TransactionFilter,
  TransactionPage,
  TransactionPeriod,
} from "./models";

/** How many rows a page of a list holds: transactions, accounts or statements. */
export const PAGE_SIZE = 50;

/* The page of a list to read: the page asked for, from 1 to the last page of `total` rows. */
function shownPage(page: number, total: number): number {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return Math.min(Math.max(1, Math.floor(page) || 1), pages);
}

/* The columns of a BankAccount, read from bankFeeds.accounts under the name `a`. */
const ACCOUNT_COLUMNS = sql`
  a.id,
  a.name,
  a.institution,
  a.mask,
  a.kind,
  a.currency,
  a.ledgerAccountId,
  a.vendor,
  a.vendorId,
  a.openingBalanceCents::float8 as openingBalanceCents,
  to_char(a.openingBalanceOn, 'YYYY-MM-DD') as openingBalanceOn
`;

/* The columns of a BankTransaction, read from bankFeeds.transactions. */
const TRANSACTION_COLUMNS = sql`
  id,
  accountId,
  to_char(postedOn, 'YYYY-MM-DD') as postedOn,
  description,
  amountCents::float8 as amountCents,
  pending,
  vendor,
  vendorId,
  fingerprint,
  raw,
  reportedAt
`;

/*
 * The balance of the account `a` at the end of the day `asOf`: its opening
 * balance plus its posted transactions from the opening date through that
 * day. With a null `asOf`, every posted transaction counts. This is the one
 * place a balance is defined.
 */
function balanceCents(asOf: string | null): Sql {
  return sql`
    (
      a.openingBalanceCents + coalesce((
        select sum(t.amountCents)
        from bankFeeds.transactions t
        where t.accountId = a.id
          and not t.pending
          and (a.openingBalanceOn is null or t.postedOn >= a.openingBalanceOn)
          and (${asOf}::date is null or t.postedOn <= ${asOf}::date)
      ), 0)
    )::float8
  `;
}

/** @server */
export function listAccounts(): BankAccount[] {
  return db.query<BankAccount>`
    select ${ACCOUNT_COLUMNS}
    from bankFeeds.accounts a
    order by
      a.name,
      a.mask,
      a.id
  `.all();
}

/**
 * The account with an id.
 *
 * @server
 */
export function findAccount(id: string): BankAccount {
  return db.query<BankAccount>`
    select ${ACCOUNT_COLUMNS}
    from bankFeeds.accounts a
    where a.id = ${id}
  `.firstOrThrow("No bank account has that id.");
}

/*
 * The account with an id, locked until the transaction ends, so two calls
 * that store transactions for one account run one after another. Storing a
 * row reads the stored rows and then writes. Two imports of the same rows at
 * once would each find none stored, and the second would be refused by the
 * unique index. With the rows in opposite orders each would wait for a row
 * the other holds, and Postgres would stop one with "deadlock detected". The
 * lock leaves the account's key alone, so a row that names the account can
 * still be added.
 */
function lockAccount(id: string): BankAccount {
  db.query`
    select a.id
    from bankFeeds.accounts a
    where a.id = ${id}
    for no key update
  `;

  return findAccount(id);
}

/* The id of the stored account a NewBankAccount names, or null for a new one. */
function existingAccountId(account: NewBankAccount): string | null {
  if (account.id) {
    return findAccount(account.id).id;
  }

  if (account.vendor === undefined || account.vendorId === undefined) {
    return null;
  }

  const linked = db.query<{ id: string }>`
    select id
    from bankFeeds.accounts
    where vendor = ${account.vendor}
      and vendorId = ${account.vendorId}
  `.first();

  if (linked) {
    return linked.id;
  }

  /* An account made for CSV files, with the same last four digits and kind
     at the same bank, is the same bank account. The vendor takes it over,
     so its CSV rows and the vendor's transactions are compared for
     duplicates. An account whose bank was not given matches any bank. */
  if (account.mask === undefined || account.mask === null) {
    return null;
  }

  const institution = account.institution ?? null;

  const unlinked = db.query<{ id: string }>`
    select id
    from bankFeeds.accounts
    where vendorId is null
      and mask = ${account.mask}
      and kind = ${account.kind}
      and (
        institution is null
        or ${institution}::text is null
        or lower(institution) = lower(${institution}::text)
      )
    order by
      createdAt,
      id
    limit 1
  `.first();

  return unlinked ? unlinked.id : null;
}

/* The value given for a field, or the stored one when the field was left out. Null is a value. */
function keep<T>(given: T | undefined, stored: T): T {
  return given === undefined ? stored : given;
}

/**
 * Adds a bank account, or changes the stored one it names, and returns it.
 * See NewBankAccount for how the stored account is found. A field left out
 * keeps its stored value.
 *
 * @server
 */
export function upsertAccount(account: NewBankAccount): BankAccount {
  if (account.openingBalanceCents !== undefined && !Number.isInteger(account.openingBalanceCents)) {
    throw new ValidationError("An opening balance must be a whole number of cents.");
  }

  return db.tx(() => {
    const id = existingAccountId(account);

    if (!id) {
      const added = db.query<{ id: string }>`
        insert into bankFeeds.accounts (
          name,
          institution,
          mask,
          kind,
          currency,
          ledgerAccountId,
          vendor,
          vendorId,
          openingBalanceCents,
          openingBalanceOn
        ) values (
          ${account.name},
          ${account.institution ?? null}::text,
          ${account.mask ?? null}::text,
          ${account.kind},
          ${account.currency ?? "USD"},
          ${account.ledgerAccountId ?? null}::uuid,
          ${account.vendor ?? null}::text,
          ${account.vendorId ?? null}::text,
          ${account.openingBalanceCents ?? 0},
          ${account.openingBalanceOn ?? null}::date
        )
        returning id
      `.firstOrThrow();

      return findAccount(added.id);
    }

    const stored = findAccount(id);

    db.query`
      update bankFeeds.accounts
      set
        name = ${account.name},
        kind = ${account.kind},
        institution = ${keep(account.institution, stored.institution)}::text,
        mask = ${keep(account.mask, stored.mask)}::text,
        currency = ${keep(account.currency, stored.currency)},
        ledgerAccountId = ${keep(account.ledgerAccountId, stored.ledgerAccountId)}::uuid,
        vendor = ${keep(account.vendor, stored.vendor)}::text,
        vendorId = ${keep(account.vendorId, stored.vendorId)}::text,
        openingBalanceCents = ${keep(account.openingBalanceCents, stored.openingBalanceCents)},
        openingBalanceOn = ${keep(account.openingBalanceOn, stored.openingBalanceOn)}::date
      where id = ${id}
    `;

    return findAccount(id);
  });
}

/**
 * Stored transactions, newest first.
 *
 * @server
 */
export function listTransactions(filter: TransactionFilter = {}): BankTransaction[] {
  const accountId = filter.accountId ?? null;
  const from = filter.from ?? null;
  const to = filter.to ?? null;
  const anyVendor = filter.vendor === undefined;
  const vendor = filter.vendor ?? null;
  const pending = filter.pending ?? null;
  const limit = filter.limit ?? null;

  return db.query<BankTransaction>`
    select ${TRANSACTION_COLUMNS}
    from bankFeeds.transactions
    where (${accountId}::uuid is null or accountId = ${accountId}::uuid)
      and (${from}::date is null or postedOn >= ${from}::date)
      and (${to}::date is null or postedOn <= ${to}::date)
      and (${anyVendor}::boolean or vendor is not distinct from ${vendor}::text)
      and (${pending}::boolean is null or pending = ${pending}::boolean)
    order by
      postedOn desc,
      createdAt desc,
      id desc
    limit ${limit}::int
  `.all();
}

/* Text for a like pattern, with the characters a pattern reads as
   wildcards written as themselves. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * One page of an account's transactions whose description contains the
 * text, newest first, with the count of every transaction that matches.
 * Transactions of one day are in the order they were stored, then of their
 * id, so a transaction is on one page only. With no text, every transaction
 * of the account matches. With a period, only the posted transactions from
 * its first day through its last day match, which is what a statement's
 * page lists.
 *
 * @server
 */
export function pageTransactions(
  accountId: string,
  text: string = "",
  page: number = 1,
  period: TransactionPeriod | null = null,
): TransactionPage {
  const pattern = `%${escapeLike(text.trim())}%`;

  const within = period
    ? sql`and not pending and postedOn >= ${period.from}::date and postedOn <= ${period.to}::date`
    : sql``;

  const counted = db.query<{ count: number }>`
    select count(*)::int as count
    from bankFeeds.transactions
    where accountId = ${accountId}::uuid
      and description ilike ${pattern}
      ${within}
  `.first();

  const total = counted?.count ?? 0;
  const shown = shownPage(page, total);

  const transactions = db.query<BankTransaction>`
    select ${TRANSACTION_COLUMNS}
    from bankFeeds.transactions
    where accountId = ${accountId}::uuid
      and description ilike ${pattern}
      ${within}
    order by
      postedOn desc,
      createdAt desc,
      id desc
    limit ${PAGE_SIZE}
    offset ${(shown - 1) * PAGE_SIZE}
  `.all();

  return {
    transactions,
    total,
    page: shown,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    pageSize: PAGE_SIZE,
  };
}

function findTransaction(id: string): BankTransaction {
  return db.query<BankTransaction>`
    select ${TRANSACTION_COLUMNS}
    from bankFeeds.transactions
    where id = ${id}
  `.firstOrThrow("No transaction has that id.");
}

function checkRow(row: NewBankTransaction): void {
  if (!Number.isInteger(row.amountCents)) {
    throw new ValidationError("An amount must be a whole number of cents.");
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.postedOn)) {
    throw new ValidationError(`"${row.postedOn}" is not a day written as 2026-12-14.`);
  }

  const fromVendor = row.vendor !== undefined || row.vendorId !== undefined;
  const complete = fromVendor
    ? Boolean(row.vendor) && Boolean(row.vendorId) && row.fingerprint === undefined
    : Boolean(row.fingerprint);

  if (!complete) {
    throw new ValidationError("A transaction needs a vendor and a vendorId, or a fingerprint.");
  }
}

/*
 * What a row is found by on its account: a vendor and the vendor's id, or a
 * file row's fingerprint. The fields a row does not have are null.
 */
interface RowKey {
  vendor: string | null;
  vendorId: string | null;
  fingerprint: string | null;
}

function keyOf(row: NewBankTransaction): RowKey {
  return {
    vendor: row.vendor ?? null,
    vendorId: row.vendorId ?? null,
    fingerprint: row.fingerprint ?? null,
  };
}

/*
 * Calls onTransaction for a posted transaction and marks it reported, in
 * the transaction of the caller, so a throw from the hook rolls back the
 * row too.
 */
function report(transaction: BankTransaction, account: BankAccount, result: RecordResult): void {
  reportTransaction(transaction, account);

  db.query`
    update bankFeeds.transactions
    set reportedAt = now()
    where id = ${transaction.id}
  `;

  result.reported++;
}

/*
 * The id of a posted transaction from another source on the same account,
 * day and amount, that no held row has matched yet. Two equal charges on
 * one day from each source match one to one.
 */
function matchFromOtherSource(account: BankAccount, row: NewBankTransaction, key: RowKey): string | null {
  const match = db.query<{ id: string }>`
    select t.id
    from bankFeeds.transactions t
    where t.accountId = ${account.id}
      and t.vendor is distinct from ${key.vendor}::text
      and t.postedOn = ${row.postedOn}::date
      and t.amountCents = ${row.amountCents}
      and not t.pending
      and not exists (
        select 1
        from bankFeeds.possibleDuplicates d
        where d.transactionId = t.id
          and d.status in (${DuplicateStatus.Open}, ${DuplicateStatus.Confirmed})
      )
    order by t.createdAt, t.id
    limit 1
  `.first();

  return match ? match.id : null;
}

/*
 * Stores one row. `decided` is true when a person has said the row is not a
 * duplicate, and the row is then stored without being compared again.
 */
function recordOne(account: BankAccount, row: NewBankTransaction, result: RecordResult, decided: boolean): void {
  checkRow(row);

  const key = keyOf(row);
  const pending = row.pending ?? false;
  const raw = JSON.stringify(row.raw ?? {});

  const previous = db.query<BankTransaction>`
    select ${TRANSACTION_COLUMNS}
    from bankFeeds.transactions
    where accountId = ${account.id}
      and (
        (vendor = ${key.vendor}::text and vendorId = ${key.vendorId}::text)
        or fingerprint = ${key.fingerprint}::text
      )
    for update
  `.first();

  if (!previous) {
    if (!decided) {
      const held = db.query<{ id: string }>`
        select id
        from bankFeeds.possibleDuplicates
        where accountId = ${account.id}
          and (
            (vendor = ${key.vendor}::text and vendorId = ${key.vendorId}::text)
            or fingerprint = ${key.fingerprint}::text
          )
      `.first();

      if (held) {
        result.unchanged++;

        return;
      }

      const matchId = pending ? null : matchFromOtherSource(account, row, key);

      if (matchId) {
        db.query`
          insert into bankFeeds.possibleDuplicates (
            accountId,
            transactionId,
            postedOn,
            description,
            amountCents,
            vendor,
            vendorId,
            fingerprint,
            raw
          ) values (
            ${account.id},
            ${matchId},
            ${row.postedOn}::date,
            ${row.description},
            ${row.amountCents},
            ${key.vendor}::text,
            ${key.vendorId}::text,
            ${key.fingerprint}::text,
            ${raw}::jsonb
          )
        `;

        result.duplicates++;

        return;
      }
    }

    const added = db.query<{ id: string }>`
      insert into bankFeeds.transactions (
        accountId,
        postedOn,
        description,
        amountCents,
        pending,
        vendor,
        vendorId,
        fingerprint,
        raw
      ) values (
        ${account.id},
        ${row.postedOn}::date,
        ${row.description},
        ${row.amountCents},
        ${pending},
        ${key.vendor}::text,
        ${key.vendorId}::text,
        ${key.fingerprint}::text,
        ${raw}::jsonb
      )
      returning id
    `.firstOrThrow();

    result.added++;

    if (!pending) {
      report(findTransaction(added.id), account, result);
    }

    return;
  }

  const same = previous.postedOn === row.postedOn
    && previous.description === row.description
    && previous.amountCents === row.amountCents
    && previous.pending === pending;

  if (same) {
    result.unchanged++;

    return;
  }

  db.query`
    update bankFeeds.transactions
    set
      postedOn = ${row.postedOn}::date,
      description = ${row.description},
      amountCents = ${row.amountCents},
      pending = ${pending},
      raw = ${raw}::jsonb
    where id = ${previous.id}
  `;

  result.changed++;

  const changed = findTransaction(previous.id);

  if (previous.reportedAt) {
    reportTransactionChanged(changed, previous, account);
  }
  else if (!pending) {
    /* A pending transaction that has now posted is reported for the first time. */
    report(changed, account, result);
  }
}

/**
 * Stores transactions for an account. This is the one function CSV import
 * and vendor packages call. A row is found by its account and its vendor
 * and vendorId, or by its account and its fingerprint:
 *
 * - A new posted row is stored and reported to onTransaction, once ever.
 * - A new pending row is stored and not reported. It is reported when a
 *   later call gives the same vendorId as posted.
 * - A stored row whose date, description, amount or pending state differs
 *   is changed. If it was already reported, onTransactionChanged is called.
 * - A new posted row that matches a stored transaction from another source
 *   on account, date and amount is held as a possible duplicate and is not
 *   stored as a transaction.
 *
 * The rows, the hooks' writes and the reportedAt marks are one database
 * transaction. A throw from a hook rolls all of it back.
 *
 * @server
 */
export function recordTransactions(accountId: string, rows: NewBankTransaction[]): RecordResult {
  const result: RecordResult = { added: 0, changed: 0, unchanged: 0, duplicates: 0, reported: 0 };

  db.tx(() => {
    const account = lockAccount(accountId);

    for (const row of rows) {
      recordOne(account, row, result, false);
    }
  });

  return result;
}

/**
 * Removes the transaction a vendor took back, such as a pending transaction
 * that never posted, and returns how many rows were removed. A removed
 * transaction that was already reported is passed to onTransactionRemoved
 * in the same database transaction.
 *
 * @server
 */
export function removeTransaction(vendor: string, vendorId: string): number {
  return db.tx(() => {
    const removed = db.query<BankTransaction>`
      delete from bankFeeds.transactions
      where vendor = ${vendor}
        and vendorId = ${vendorId}
      returning ${TRANSACTION_COLUMNS}
    `.all();

    db.query`
      delete from bankFeeds.possibleDuplicates
      where vendor = ${vendor}
        and vendorId = ${vendorId}
        and status <> ${DuplicateStatus.Rejected}
    `;

    for (const transaction of removed) {
      if (transaction.reportedAt) {
        reportTransactionRemoved(transaction, findAccount(transaction.accountId));
      }
    }

    return removed.length;
  });
}

/**
 * The rows held as possible duplicates for an account, waiting for a person.
 *
 * @server
 */
export function listPossibleDuplicates(accountId: string): PossibleDuplicate[] {
  return db.query<PossibleDuplicate>`
    select
      d.id,
      d.accountId,
      d.transactionId,
      to_char(d.postedOn, 'YYYY-MM-DD') as postedOn,
      d.description,
      d.amountCents::float8 as amountCents,
      d.vendor,
      d.vendorId,
      d.fingerprint,
      d.status,
      t.description as matchedDescription,
      t.vendor as matchedVendor
    from bankFeeds.possibleDuplicates d
    join bankFeeds.transactions t on t.id = d.transactionId
    where d.accountId = ${accountId}
      and d.status = ${DuplicateStatus.Open}
    order by
      d.postedOn desc,
      d.createdAt,
      d.id
  `.all();
}

interface HeldRow {
  id: string;
  accountId: string;
  postedOn: string;
  description: string;
  amountCents: number;
  vendor: string | null;
  vendorId: string | null;
  fingerprint: string | null;
  raw: unknown;
  status: DuplicateStatus;
}

function findHeld(id: string): HeldRow {
  return db.query<HeldRow>`
    select
      id,
      accountId,
      to_char(postedOn, 'YYYY-MM-DD') as postedOn,
      description,
      amountCents::float8 as amountCents,
      vendor,
      vendorId,
      fingerprint,
      raw,
      status
    from bankFeeds.possibleDuplicates
    where id = ${id}
    for update
  `.firstOrThrow("No possible duplicate has that id.");
}

/**
 * Whether the possible duplicate with the id was held for the account. The
 * `decideDuplicate` rpc function asks it, so a decision on one account's
 * page never lands on a row held for another account.
 *
 * @server
 */
export function isHeldForAccount(duplicateId: string, accountId: string): boolean {
  const row = db.query<{ id: string }>`
    select id
    from bankFeeds.possibleDuplicates
    where id = ${duplicateId}
      and accountId = ${accountId}
  `.first();

  return !!row;
}

/**
 * A person says the held row is the same transaction as the one it matched.
 * The row stays out of the transactions, and importing it again adds
 * nothing.
 *
 * @server
 */
export function confirmDuplicate(id: string, decidedByUserId: string | null = null): void {
  db.tx(() => {
    const held = findHeld(id);

    if (held.status !== DuplicateStatus.Open) {
      throw new ValidationError("That possible duplicate was already decided.");
    }

    db.query`
      update bankFeeds.possibleDuplicates
      set
        status = ${DuplicateStatus.Confirmed},
        decidedAt = now(),
        decidedByUserId = ${decidedByUserId}::uuid
      where id = ${id}
    `;
  });
}

/**
 * A person says the held row is a different transaction from the one it
 * matched. The row is stored as a transaction and reported to
 * onTransaction, in one database transaction.
 *
 * @server
 */
export function rejectDuplicate(id: string, decidedByUserId: string | null = null): void {
  db.tx(() => {
    const held = findHeld(id);

    if (held.status !== DuplicateStatus.Open) {
      throw new ValidationError("That possible duplicate was already decided.");
    }

    db.query`
      update bankFeeds.possibleDuplicates
      set
        status = ${DuplicateStatus.Rejected},
        decidedAt = now(),
        decidedByUserId = ${decidedByUserId}::uuid
      where id = ${id}
    `;

    const result: RecordResult = { added: 0, changed: 0, unchanged: 0, duplicates: 0, reported: 0 };

    recordOne(
      lockAccount(held.accountId),
      {
        postedOn: held.postedOn,
        description: held.description,
        amountCents: held.amountCents,
        vendor: held.vendor ?? undefined,
        vendorId: held.vendorId ?? undefined,
        fingerprint: held.fingerprint ?? undefined,
        raw: held.raw,
      },
      result,
      true,
    );
  });
}

/*
 * A CSV row has no id. Its fingerprint is the day, the amount, the
 * description and the row's place among the rows of the file that share all
 * three. Two equal charges on one day are two rows, and the same file read
 * again gives the same fingerprints.
 */
function fingerprints(rows: { postedOn: string; amountCents: number; description: string }[]): string[] {
  const seen = new Map<string, number>();

  return rows.map((row) => {
    const description = row.description.replace(/\s+/g, " ").trim().toUpperCase();
    const key = `${row.postedOn}|${row.amountCents}|${description}`;
    const ordinal = (seen.get(key) ?? 0) + 1;

    seen.set(key, ordinal);

    return `${key}|${ordinal}`;
  });
}

/** The most characters of a dropped file's name that are shown in the import's results: 255. */
export const MAX_FILE_NAME_LENGTH = 255;

/**
 * A dropped file's name as it is shown. The name comes from the browser
 * and is only ever text: the package stores no file name, and no file is
 * opened or written under one. Control characters and the path separators
 * "/" and "\" are left out, and the name ends at MAX_FILE_NAME_LENGTH
 * characters. Each character of the name is read once, and the walk stops
 * when 255 are kept. A value that is not text is the empty name.
 *
 * @server
 */
export function fileNameOf(name: string): string {
  let kept = "";

  if (typeof name !== "string") {
    return kept;
  }

  for (let at = 0; at < name.length && kept.length < MAX_FILE_NAME_LENGTH; at++) {
    const code = name.charCodeAt(at);

    /* The control characters are below the space, and from DEL through the end of the second control block. */
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || name[at] === "/" || name[at] === "\\") {
      continue;
    }

    kept += name[at];
  }

  return kept;
}

/** The most bytes one imported CSV file has: 5 MB. `importCsv` refuses a longer file before it reads it. */
export const MAX_CSV_BYTES = 5_000_000;

/**
 * Imports a bank's CSV download into an account. The layout is found from
 * the file. A row already imported is skipped, so the same file, or two
 * files that overlap, can be imported again. A row that matches a
 * transaction from another source is held as a possible duplicate. Rows the
 * file marks as pending are not imported. A file that cannot be read is
 * refused with a ValidationError and nothing is stored.
 *
 * @server
 */
export function importCsv(accountId: string, file: Uint8Array | string): CsvImportResult {
  /* The length is checked before a byte of the file is read. A string has at least one byte for each character. */
  if (file.length > MAX_CSV_BYTES) {
    throw new ValidationError("The file is larger than 5 MB.");
  }

  const text = typeof file === "string" ? file : new TextDecoder().decode(file);
  const csv = readBankCsv(text);
  const posted = csv.rows.filter((row) => !row.pending);
  const ids = fingerprints(posted);

  const recorded = recordTransactions(accountId, posted.map((row, index) => {
    return {
      postedOn: row.postedOn,
      description: row.description,
      amountCents: row.amountCents,
      fingerprint: ids[index],
      raw: row.raw,
    };
  }));

  return {
    layout: csv.layout,
    rows: csv.rows.length,
    added: recorded.added,
    skipped: recorded.unchanged,
    duplicates: recorded.duplicates,
    pending: csv.rows.length - posted.length,
  };
}

/**
 * The balance of an account at the end of a day: its opening balance plus
 * its posted transactions from the opening date through `asOf`. With no
 * `asOf`, every posted transaction counts.
 *
 * @server
 */
export function accountBalance(accountId: string, asOf: string | null = null): number {
  const row = db.query<{ cents: number }>`
    select ${balanceCents(asOf)} as cents
    from bankFeeds.accounts a
    where a.id = ${accountId}
  `.firstOrThrow("No bank account has that id.");

  return row.cents;
}

interface SummaryRow extends BankAccount {
  balanceCents: number;
  transactions: number;
  lastImportAt: Date | null;
}

/*
 * The accounts that match `where`, each with its balance today, the number
 * of its transactions and when a transaction was last stored for it, in the
 * order of the accounts page. `page` is the limit and offset, or nothing
 * for every account.
 */
function summaries(where: Sql, page: Sql): AccountSummary[] {
  const rows = db.query<SummaryRow>`
    select
      ${ACCOUNT_COLUMNS},
      ${balanceCents(null)} as balanceCents,
      s.transactions,
      s.lastImportAt
    from bankFeeds.accounts a
    cross join lateral (
      select
        count(*)::int as transactions,
        max(t.createdAt) as lastImportAt
      from bankFeeds.transactions t
      where t.accountId = a.id
    ) s
    ${where}
    order by
      a.name,
      a.mask,
      a.id
    ${page}
  `.all();

  return rows.map((row) => {
    const { balanceCents, transactions, lastImportAt, ...account } = row;

    return { account, balanceCents, transactions, lastImportAt };
  });
}

/**
 * Every account with its balance, the number of its transactions and when
 * a transaction was last stored for it.
 *
 * @server
 */
export function accountSummaries(): AccountSummary[] {
  return summaries(sql``, sql``);
}

/**
 * One account with its balance, the number of its transactions and when a
 * transaction was last stored for it. Throws a NotFoundError when no
 * account has the id.
 *
 * @server
 */
export function accountSummary(accountId: string): AccountSummary {
  const found = summaries(sql`where a.id = ${accountId}`, sql``);

  if (found.length === 0) {
    throw new NotFoundError("No bank account has that id.");
  }

  return found[0];
}

/**
 * One page of the accounts with their balances, in the order of their
 * names, with the count of every account.
 *
 * @server
 */
export function pageAccountSummaries(page: number = 1): AccountPage {
  const counted = db.query<{ count: number }>`
    select count(*)::int as count
    from bankFeeds.accounts
  `.first();

  const total = counted?.count ?? 0;
  const shown = shownPage(page, total);

  return {
    accounts: summaries(sql``, sql`limit ${PAGE_SIZE} offset ${(shown - 1) * PAGE_SIZE}`),
    total,
    page: shown,
    pageSize: PAGE_SIZE,
  };
}

/* The columns of a Statement, read from bankFeeds.statements. */
const STATEMENT_COLUMNS = sql`
  id,
  accountId,
  to_char(periodStartsOn, 'YYYY-MM-DD') as periodStartsOn,
  to_char(periodEndsOn, 'YYYY-MM-DD') as periodEndsOn,
  endingBalanceCents::float8 as endingBalanceCents,
  reconciledAt,
  reconciledByUserId
`;

/** @server */
export function findStatement(id: string): Statement {
  return db.query<Statement>`
    select ${STATEMENT_COLUMNS}
    from bankFeeds.statements
    where id = ${id}
  `.firstOrThrow("No statement has that id.");
}

/* Each statement beside its account, read with one query for the accounts. */
function withAccounts(statements: Statement[]): StatementSummary[] {
  const ids = [...new Set(statements.map((statement) => statement.accountId))];

  const found = db.query<BankAccount>`
    select ${ACCOUNT_COLUMNS}
    from bankFeeds.accounts a
    where a.id = any(${ids}::uuid[])
  `.all();

  const accounts = new Map(found.map((account) => [account.id, account]));

  return statements.map((statement) => {
    return { statement, account: accounts.get(statement.accountId)! };
  });
}

/**
 * Every statement with its account, the latest period first.
 *
 * @server
 */
export function listStatements(): StatementSummary[] {
  const statements = db.query<Statement>`
    select ${STATEMENT_COLUMNS}
    from bankFeeds.statements
    order by
      periodEndsOn desc,
      createdAt desc,
      id desc
  `.all();

  return withAccounts(statements);
}

/**
 * One page of the statements with their accounts, the latest period first,
 * with the count of every statement.
 *
 * @server
 */
export function pageStatements(page: number = 1): StatementPage {
  const counted = db.query<{ count: number }>`
    select count(*)::int as count
    from bankFeeds.statements
  `.first();

  const total = counted?.count ?? 0;
  const shown = shownPage(page, total);

  const statements = db.query<Statement>`
    select ${STATEMENT_COLUMNS}
    from bankFeeds.statements
    order by
      periodEndsOn desc,
      createdAt desc,
      id desc
    limit ${PAGE_SIZE}
    offset ${(shown - 1) * PAGE_SIZE}
  `.all();

  return { statements: withAccounts(statements), total, page: shown, pageSize: PAGE_SIZE };
}

/**
 * Adds the bank's statement for a period: the ending balance printed on it.
 * A statement for the same account and period end is changed, and it stops
 * being reconciled when its ending balance changes.
 *
 * @server
 */
export function addStatement(statement: NewStatement): Statement {
  if (!Number.isInteger(statement.endingBalanceCents)) {
    throw new ValidationError("An ending balance must be a whole number of cents.");
  }

  if (statement.periodStartsOn > statement.periodEndsOn) {
    throw new ValidationError("A statement period must start before it ends.");
  }

  const row = db.query<{ id: string }>`
    insert into bankFeeds.statements (
      accountId,
      periodStartsOn,
      periodEndsOn,
      endingBalanceCents
    ) values (
      ${statement.accountId},
      ${statement.periodStartsOn}::date,
      ${statement.periodEndsOn}::date,
      ${statement.endingBalanceCents}
    )
    on conflict (accountId, periodEndsOn) do update
    set
      periodStartsOn = excluded.periodStartsOn,
      reconciledAt = case
        when bankFeeds.statements.endingBalanceCents = excluded.endingBalanceCents
          then bankFeeds.statements.reconciledAt
        else null
      end,
      reconciledByUserId = case
        when bankFeeds.statements.endingBalanceCents = excluded.endingBalanceCents
          then bankFeeds.statements.reconciledByUserId
        else null
      end,
      endingBalanceCents = excluded.endingBalanceCents
    returning id
  `.firstOrThrow();

  return findStatement(row.id);
}

/*
 * What a page calls a bank account's ledger account: the label the app's
 * ledgerAccounts hook gives it, or the id when there is no hook or the hook
 * does not list it. Null with no ledger account.
 */
function ledgerAccountLabel(ledgerAccountId: string | null): string | null {
  if (ledgerAccountId === null) {
    return null;
  }

  const option = (ledgerAccountOptions() ?? []).find((each) => each.id === ledgerAccountId);

  return option ? option.label : ledgerAccountId;
}

/**
 * Compares a statement with the stored transactions and with the ledger:
 * the bank's ending balance, the bank-feed balance through the period end,
 * the ledger balance from the app's ledgerBalance hook, and each
 * difference. pageTransactions with the statement's period reads the
 * transactions in the period.
 *
 * @server
 */
export function reconcile(statementId: string): Reconciliation {
  const statement = findStatement(statementId);
  const account = findAccount(statement.accountId);
  const bankFeedBalanceCents = accountBalance(account.id, statement.periodEndsOn);
  let ledgerBalanceCents: number | null = null;

  if (account.ledgerAccountId !== null) {
    ledgerBalanceCents = ledgerBalance(account.ledgerAccountId, statement.periodEndsOn);
  }

  return {
    statement,
    account,
    bankFeedBalanceCents,
    feedDifferenceCents: statement.endingBalanceCents - bankFeedBalanceCents,
    ledgerAccountLabel: ledgerAccountLabel(account.ledgerAccountId),
    ledgerBalanceCents,
    ledgerDifferenceCents: ledgerBalanceCents === null ? null : statement.endingBalanceCents - ledgerBalanceCents,
  };
}

/**
 * Marks a statement reconciled and records who did it and when. Refused
 * while the statement's ending balance differs from the bank-feed balance
 * or from the ledger balance. The statement's row is locked while the
 * balances are compared, so a changed ending balance waits for the mark or
 * the mark sees the new balance.
 *
 * @server
 */
export function markReconciled(statementId: string, reconciledByUserId: string | null = null): Statement {
  return db.tx(() => {
    db.query`
      select id
      from bankFeeds.statements
      where id = ${statementId}
      for update
    `.firstOrThrow("No statement has that id.");

    const reconciliation = reconcile(statementId);

    if (reconciliation.feedDifferenceCents !== 0) {
      throw new ValidationError("The statement's ending balance differs from the stored transactions.");
    }

    if (reconciliation.ledgerDifferenceCents !== null && reconciliation.ledgerDifferenceCents !== 0) {
      throw new ValidationError("The statement's ending balance differs from the ledger.");
    }

    db.query`
      update bankFeeds.statements
      set
        reconciledAt = now(),
        reconciledByUserId = ${reconciledByUserId}::uuid
      where id = ${statementId}
    `;

    return findStatement(statementId);
  });
}
