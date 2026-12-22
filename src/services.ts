import { ValidationError, db } from "@elements/app";
import { bankFeedsHooks, settle } from "./configure";
import { readBankCsv, writeCsv } from "./csv";
import {
  AccountSummary,
  BankAccount,
  BankTransaction,
  CsvImportResult,
  NewBankAccount,
  NewBankTransaction,
  NewStatement,
  PossibleDuplicate,
  Reconciliation,
  RecordResult,
  Statement,
  StatementSummary,
  TransactionFilter,
  toDollars,
} from "./models";

/** @server */
export function listAccounts(): BankAccount[] {
  return db.query<BankAccount>`
    select
      id,
      name,
      institution,
      mask,
      kind,
      currency,
      ledgerAccountCode,
      vendor,
      vendorId,
      openingBalanceCents::float8 as openingBalanceCents,
      to_char(openingBalanceOn, 'YYYY-MM-DD') as openingBalanceOn
    from bankFeeds.accounts
    order by name, mask
  `.all();
}

/**
 * The account with an id.
 *
 * @server
 */
export function findAccount(id: string): BankAccount {
  return db.query<BankAccount>`
    select
      id,
      name,
      institution,
      mask,
      kind,
      currency,
      ledgerAccountCode,
      vendor,
      vendorId,
      openingBalanceCents::float8 as openingBalanceCents,
      to_char(openingBalanceOn, 'YYYY-MM-DD') as openingBalanceOn
    from bankFeeds.accounts
    where id = ${id}
  `.firstOrThrow("No bank account has that id.");
}

/* The id of the stored account a NewBankAccount names, or null for a new one. */
function existingAccountId(account: NewBankAccount): string | null {
  if (account.id) {
    return findAccount(account.id).id;
  }

  const vendor = account.vendor ?? "";
  const vendorId = account.vendorId ?? "";

  if (vendorId === "") {
    return null;
  }

  const linked = db.query<{ id: string }>`
    select id
    from bankFeeds.accounts
    where vendor = ${vendor}
      and vendorId = ${vendorId}
  `.first();

  if (linked) {
    return linked.id;
  }

  /* An account made for CSV files, with the same last four digits and kind,
     is the same bank account. The vendor takes it over, so its CSV rows
     and the vendor's transactions are compared for duplicates. */
  if ((account.mask ?? "") === "") {
    return null;
  }

  const unlinked = db.query<{ id: string }>`
    select id
    from bankFeeds.accounts
    where vendorId = ''
      and mask = ${account.mask}
      and kind = ${account.kind}
    order by createdAt
    limit 1
  `.first();

  return unlinked ? unlinked.id : null;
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
          ledgerAccountCode,
          vendor,
          vendorId,
          openingBalanceCents,
          openingBalanceOn
        ) values (
          ${account.name},
          ${account.institution ?? ""},
          ${account.mask ?? ""},
          ${account.kind},
          ${account.currency ?? "USD"},
          ${account.ledgerAccountCode ?? ""},
          ${account.vendor ?? ""},
          ${account.vendorId ?? ""},
          ${account.openingBalanceCents ?? 0},
          ${account.openingBalanceOn ?? null}::date
        )
        returning id
      `.firstOrThrow();

      return findAccount(added.id);
    }

    const stored = findAccount(id);
    const openingBalanceOn = account.openingBalanceOn === undefined
      ? stored.openingBalanceOn
      : account.openingBalanceOn;

    db.query`
      update bankFeeds.accounts
      set
        name = ${account.name},
        kind = ${account.kind},
        institution = ${account.institution ?? stored.institution},
        mask = ${account.mask ?? stored.mask},
        currency = ${account.currency ?? stored.currency},
        ledgerAccountCode = ${account.ledgerAccountCode ?? stored.ledgerAccountCode},
        vendor = ${account.vendor ?? stored.vendor},
        vendorId = ${account.vendorId ?? stored.vendorId},
        openingBalanceCents = ${account.openingBalanceCents ?? stored.openingBalanceCents},
        openingBalanceOn = ${openingBalanceOn}::date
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
  const source = filter.source ?? null;
  const pending = filter.pending ?? null;
  const limit = filter.limit ?? null;

  return db.query<BankTransaction>`
    select
      id,
      accountId,
      to_char(postedOn, 'YYYY-MM-DD') as postedOn,
      description,
      amountCents::float8 as amountCents,
      pending,
      source,
      sourceId,
      raw,
      reportedAt
    from bankFeeds.transactions
    where (${accountId}::uuid is null or accountId = ${accountId}::uuid)
      and (${from}::date is null or postedOn >= ${from}::date)
      and (${to}::date is null or postedOn <= ${to}::date)
      and (${source}::text is null or source = ${source}::text)
      and (${pending}::boolean is null or pending = ${pending}::boolean)
    order by postedOn desc, createdAt desc, id desc
    limit ${limit}::int
  `.all();
}

function findTransaction(id: string): BankTransaction {
  return db.query<BankTransaction>`
    select
      id,
      accountId,
      to_char(postedOn, 'YYYY-MM-DD') as postedOn,
      description,
      amountCents::float8 as amountCents,
      pending,
      source,
      sourceId,
      raw,
      reportedAt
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

  if (row.source === "" || row.sourceId === "") {
    throw new ValidationError("A transaction needs a source and a sourceId.");
  }
}

/*
 * Calls onTransaction for a posted transaction and marks it reported, in
 * the transaction of the caller, so a throw from the hook rolls back the
 * row too.
 */
function report(transaction: BankTransaction, account: BankAccount, result: RecordResult): void {
  const onTransaction = bankFeedsHooks().onTransaction;

  if (onTransaction) {
    settle(onTransaction(transaction, account));
  }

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
function matchFromOtherSource(account: BankAccount, row: NewBankTransaction): string | null {
  const match = db.query<{ id: string }>`
    select t.id
    from bankFeeds.transactions t
    where t.accountId = ${account.id}
      and t.source <> ${row.source}
      and t.postedOn = ${row.postedOn}::date
      and t.amountCents = ${row.amountCents}
      and not t.pending
      and not exists (
        select 1
        from bankFeeds.possibleDuplicates d
        where d.transactionId = t.id
          and d.status in ('open', 'confirmed')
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

  const pending = row.pending ?? false;
  const raw = JSON.stringify(row.raw ?? {});

  const previous = db.query<BankTransaction>`
    select
      id,
      accountId,
      to_char(postedOn, 'YYYY-MM-DD') as postedOn,
      description,
      amountCents::float8 as amountCents,
      pending,
      source,
      sourceId,
      raw,
      reportedAt
    from bankFeeds.transactions
    where accountId = ${account.id}
      and source = ${row.source}
      and sourceId = ${row.sourceId}
    for update
  `.first();

  if (!previous) {
    if (!decided) {
      const held = db.query<{ id: string }>`
        select id
        from bankFeeds.possibleDuplicates
        where accountId = ${account.id}
          and source = ${row.source}
          and sourceId = ${row.sourceId}
      `.first();

      if (held) {
        result.unchanged++;

        return;
      }

      const matchId = pending ? null : matchFromOtherSource(account, row);

      if (matchId) {
        db.query`
          insert into bankFeeds.possibleDuplicates (
            accountId,
            transactionId,
            postedOn,
            description,
            amountCents,
            source,
            sourceId,
            raw
          ) values (
            ${account.id},
            ${matchId},
            ${row.postedOn}::date,
            ${row.description},
            ${row.amountCents},
            ${row.source},
            ${row.sourceId},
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
        source,
        sourceId,
        raw
      ) values (
        ${account.id},
        ${row.postedOn}::date,
        ${row.description},
        ${row.amountCents},
        ${pending},
        ${row.source},
        ${row.sourceId},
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
    const onTransactionChanged = bankFeedsHooks().onTransactionChanged;

    if (onTransactionChanged) {
      settle(onTransactionChanged(changed, previous, account));
    }
  }
  else if (!pending) {
    /* A pending transaction that has now posted is reported for the first time. */
    report(changed, account, result);
  }
}

/**
 * Stores transactions for an account. This is the one function CSV import
 * and vendor packages call. A row is found by its account, source and
 * sourceId:
 *
 * - A new posted row is stored and reported to onTransaction, once ever.
 * - A new pending row is stored and not reported. It is reported when a
 *   later call gives the same sourceId as posted.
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
    const account = findAccount(accountId);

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
export function removeTransaction(source: string, sourceId: string): number {
  return db.tx(() => {
    const removed = db.query<BankTransaction>`
      delete from bankFeeds.transactions
      where source = ${source}
        and sourceId = ${sourceId}
      returning
        id,
        accountId,
        to_char(postedOn, 'YYYY-MM-DD') as postedOn,
        description,
        amountCents::float8 as amountCents,
        pending,
        source,
        sourceId,
        raw,
        reportedAt
    `.all();

    db.query`
      delete from bankFeeds.possibleDuplicates
      where source = ${source}
        and sourceId = ${sourceId}
        and status <> 'rejected'
    `;

    const onTransactionRemoved = bankFeedsHooks().onTransactionRemoved;

    for (const transaction of removed) {
      if (transaction.reportedAt && onTransactionRemoved) {
        settle(onTransactionRemoved(transaction, findAccount(transaction.accountId)));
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
      d.source,
      d.sourceId,
      d.status,
      t.description as matchedDescription,
      t.source as matchedSource
    from bankFeeds.possibleDuplicates d
    join bankFeeds.transactions t on t.id = d.transactionId
    where d.accountId = ${accountId}
      and d.status = 'open'
    order by d.postedOn desc, d.createdAt, d.id
  `.all();
}

interface HeldRow {
  id: string;
  accountId: string;
  postedOn: string;
  description: string;
  amountCents: number;
  source: string;
  sourceId: string;
  raw: unknown;
  status: string;
}

function findHeld(id: string): HeldRow {
  return db.query<HeldRow>`
    select
      id,
      accountId,
      to_char(postedOn, 'YYYY-MM-DD') as postedOn,
      description,
      amountCents::float8 as amountCents,
      source,
      sourceId,
      raw,
      status
    from bankFeeds.possibleDuplicates
    where id = ${id}
    for update
  `.firstOrThrow("No possible duplicate has that id.");
}

/**
 * A person says the held row is the same transaction as the one it matched.
 * The row stays out of the transactions, and importing it again adds
 * nothing.
 *
 * @server
 */
export function confirmDuplicate(id: string, decidedBy: string = ""): void {
  db.tx(() => {
    const held = findHeld(id);

    if (held.status !== "open") {
      throw new ValidationError("That possible duplicate was already decided.");
    }

    db.query`
      update bankFeeds.possibleDuplicates
      set
        status = 'confirmed',
        decidedAt = now(),
        decidedBy = ${decidedBy}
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
export function rejectDuplicate(id: string, decidedBy: string = ""): void {
  db.tx(() => {
    const held = findHeld(id);

    if (held.status !== "open") {
      throw new ValidationError("That possible duplicate was already decided.");
    }

    db.query`
      update bankFeeds.possibleDuplicates
      set
        status = 'rejected',
        decidedAt = now(),
        decidedBy = ${decidedBy}
      where id = ${id}
    `;

    const result: RecordResult = { added: 0, changed: 0, unchanged: 0, duplicates: 0, reported: 0 };

    recordOne(
      findAccount(held.accountId),
      {
        postedOn: held.postedOn,
        description: held.description,
        amountCents: held.amountCents,
        source: held.source,
        sourceId: held.sourceId,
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
  const text = typeof file === "string" ? file : new TextDecoder().decode(file);
  const csv = readBankCsv(text);
  const posted = csv.rows.filter((row) => !row.pending);
  const ids = fingerprints(posted);

  const recorded = recordTransactions(accountId, posted.map((row, index) => {
    return {
      postedOn: row.postedOn,
      description: row.description,
      amountCents: row.amountCents,
      source: "csv",
      sourceId: ids[index],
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
    select
      (a.openingBalanceCents + coalesce(sum(t.amountCents), 0))::float8 as cents
    from bankFeeds.accounts a
    left join bankFeeds.transactions t
      on t.accountId = a.id
      and not t.pending
      and (a.openingBalanceOn is null or t.postedOn >= a.openingBalanceOn)
      and (${asOf}::date is null or t.postedOn <= ${asOf}::date)
    where a.id = ${accountId}
    group by a.id
  `.firstOrThrow("No bank account has that id.");

  return row.cents;
}

interface SummaryRow extends BankAccount {
  balanceCents: number;
  transactions: number;
  lastImportAt: Date | null;
}

/**
 * Every account with its balance, the number of its transactions and when
 * a transaction was last stored for it.
 *
 * @server
 */
export function accountSummaries(): AccountSummary[] {
  const rows = db.query<SummaryRow>`
    select
      a.id,
      a.name,
      a.institution,
      a.mask,
      a.kind,
      a.currency,
      a.ledgerAccountCode,
      a.vendor,
      a.vendorId,
      a.openingBalanceCents::float8 as openingBalanceCents,
      to_char(a.openingBalanceOn, 'YYYY-MM-DD') as openingBalanceOn,
      (
        a.openingBalanceCents + coalesce(sum(t.amountCents) filter (
          where not t.pending
            and (a.openingBalanceOn is null or t.postedOn >= a.openingBalanceOn)
        ), 0)
      )::float8 as balanceCents,
      count(t.id)::int as transactions,
      max(t.createdAt) as lastImportAt
    from bankFeeds.accounts a
    left join bankFeeds.transactions t on t.accountId = a.id
    group by a.id
    order by a.name, a.mask
  `.all();

  return rows.map((row) => {
    const { balanceCents, transactions, lastImportAt, ...account } = row;

    return { account, balanceCents, transactions, lastImportAt };
  });
}

/** @server */
export function findStatement(id: string): Statement {
  return db.query<Statement>`
    select
      id,
      accountId,
      to_char(periodStart, 'YYYY-MM-DD') as periodStart,
      to_char(periodEnd, 'YYYY-MM-DD') as periodEnd,
      endingBalanceCents::float8 as endingBalanceCents,
      reconciledAt,
      reconciledBy
    from bankFeeds.statements
    where id = ${id}
  `.firstOrThrow("No statement has that id.");
}

/**
 * Every statement with its account, the latest period first.
 *
 * @server
 */
export function listStatements(): StatementSummary[] {
  const accounts = new Map(listAccounts().map((account) => [account.id, account]));

  const statements = db.query<Statement>`
    select
      id,
      accountId,
      to_char(periodStart, 'YYYY-MM-DD') as periodStart,
      to_char(periodEnd, 'YYYY-MM-DD') as periodEnd,
      endingBalanceCents::float8 as endingBalanceCents,
      reconciledAt,
      reconciledBy
    from bankFeeds.statements
    order by periodEnd desc, createdAt desc
  `.all();

  return statements.map((statement) => {
    return { statement, account: accounts.get(statement.accountId)! };
  });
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

  if (statement.periodStart > statement.periodEnd) {
    throw new ValidationError("A statement period must start before it ends.");
  }

  const row = db.query<{ id: string }>`
    insert into bankFeeds.statements (
      accountId,
      periodStart,
      periodEnd,
      endingBalanceCents
    ) values (
      ${statement.accountId},
      ${statement.periodStart}::date,
      ${statement.periodEnd}::date,
      ${statement.endingBalanceCents}
    )
    on conflict (accountId, periodEnd) do update
    set
      periodStart = excluded.periodStart,
      reconciledAt = case
        when bankFeeds.statements.endingBalanceCents = excluded.endingBalanceCents
          then bankFeeds.statements.reconciledAt
        else null
      end,
      endingBalanceCents = excluded.endingBalanceCents
    returning id
  `.firstOrThrow();

  return findStatement(row.id);
}

/**
 * Compares a statement with the stored transactions and with the ledger:
 * the bank's ending balance, the bank-feed balance through the period end,
 * the ledger balance from the app's ledgerBalance hook, each difference,
 * and the transactions in the period.
 *
 * @server
 */
export function reconcile(statementId: string): Reconciliation {
  const statement = findStatement(statementId);
  const account = findAccount(statement.accountId);
  const bankFeedBalanceCents = accountBalance(account.id, statement.periodEnd);
  const ledgerBalance = bankFeedsHooks().ledgerBalance;
  let ledgerBalanceCents: number | null = null;

  if (ledgerBalance && account.ledgerAccountCode !== "") {
    ledgerBalanceCents = settle(ledgerBalance(account.ledgerAccountCode, statement.periodEnd));
  }

  return {
    statement,
    account,
    bankFeedBalanceCents,
    feedDifferenceCents: statement.endingBalanceCents - bankFeedBalanceCents,
    ledgerBalanceCents,
    ledgerDifferenceCents: ledgerBalanceCents === null ? null : statement.endingBalanceCents - ledgerBalanceCents,
    transactions: listTransactions({
      accountId: account.id,
      from: statement.periodStart,
      to: statement.periodEnd,
      pending: false,
    }),
  };
}

/**
 * Marks a statement reconciled and records who did it and when. Refused
 * while the statement's ending balance differs from the bank-feed balance
 * or from the ledger balance.
 *
 * @server
 */
export function markReconciled(statementId: string, reconciledBy: string = ""): Statement {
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
      reconciledBy = ${reconciledBy}
    where id = ${statementId}
  `;

  return findStatement(statementId);
}

/**
 * The stored transactions of an account for one month ("2026-11") as CSV
 * text, oldest first, with the raw row or vendor object in the last column.
 * An app writes it to a file so its records do not depend on how long the
 * bank or the vendor keeps them.
 *
 * @server
 */
export function exportMonthCsv(accountId: string, month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new ValidationError(`"${month}" is not a month written as 2026-11.`);
  }

  const rows = db.query<BankTransaction>`
    select
      id,
      accountId,
      to_char(postedOn, 'YYYY-MM-DD') as postedOn,
      description,
      amountCents::float8 as amountCents,
      pending,
      source,
      sourceId,
      raw,
      reportedAt
    from bankFeeds.transactions
    where accountId = ${accountId}
      and postedOn >= ${month + "-01"}::date
      and postedOn < ${month + "-01"}::date + interval '1 month'
    order by postedOn, createdAt, id
  `.all();

  const lines = rows.map((row) => {
    return [
      row.postedOn,
      row.description,
      toDollars(row.amountCents).toFixed(2),
      row.pending ? "pending" : "posted",
      row.source,
      row.sourceId,
      JSON.stringify(row.raw),
    ];
  });

  return writeCsv([["postedOn", "description", "amount", "status", "source", "sourceId", "raw"], ...lines]);
}
