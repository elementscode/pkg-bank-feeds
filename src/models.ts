/** What a person can do in the bank feeds. The app's `authorize` hook is given one. */
export enum BankFeedsAction {
  /** See the accounts, their transactions, the statements and a reconciliation. */
  Read,

  /** Import CSV files into an account and decide a possible duplicate. */
  Import,

  /** Add an account and change an account's opening balance and ledger account. */
  ManageAccounts,

  /** Add or change a statement and mark a statement reconciled. */
  Reconcile,
}

/**
 * What a bank account is. The values are the ones the check constraint
 * accountsKindCheck allows in bankFeeds.accounts.kind, and a test compares
 * the two lists.
 */
export enum BankAccountKind {
  Checking = "checking",
  Savings = "savings",
  Card = "card",
}

/**
 * A bank account the feeds keep transactions for. institution is the bank's
 * name and mask is the last four digits of the account number, and each is
 * null when it was not given. ledgerAccountId is the id of the app's own
 * ledger account, which the app fills, or null. vendor and vendorId are the
 * vendor that linked the account and the account's id there, and both are
 * null for an account that only takes CSV files. openingBalanceCents is the
 * balance at the start of the day openingBalanceOn, before that day's
 * transactions. For a card account a balance owed is negative.
 */
export interface BankAccount {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
  kind: BankAccountKind;
  currency: string;
  ledgerAccountId: string | null;
  vendor: string | null;
  vendorId: string | null;
  openingBalanceCents: number;
  openingBalanceOn: string | null;
}

/**
 * An account to add or change. With an id, that account is changed. With a
 * vendor and vendorId, the account the vendor already linked is changed, or
 * an account with the same mask and kind at the same bank that no vendor
 * has linked is taken over, so a CSV account and its vendor link are one
 * account. An account stored with no bank matches any bank. A field left
 * out keeps its stored value, and null empties a field that can be empty.
 */
export interface NewBankAccount {
  id?: string;
  name: string;
  kind: BankAccountKind;
  institution?: string | null;
  mask?: string | null;
  currency?: string;
  ledgerAccountId?: string | null;
  vendor?: string;
  vendorId?: string;
  openingBalanceCents?: number;
  openingBalanceOn?: string | null;
}

/**
 * One transaction on a bank account. postedOn is a calendar day,
 * "2026-12-14". amountCents is signed: negative is money leaving the
 * account, and a purchase on a card account is negative. vendor and
 * vendorId are the name of the vendor the transaction came from and the
 * vendor's stable id for it. Both are null for a row read from a CSV
 * file, which has a fingerprint in their place. raw is the row or the
 * vendor's object as received, kept as an archive. reportedAt is when
 * onTransaction ran for it, and null while it is pending.
 */
export interface BankTransaction {
  id: string;
  accountId: string;
  postedOn: string;
  description: string;
  amountCents: number;
  pending: boolean;
  vendor: string | null;
  vendorId: string | null;
  fingerprint: string | null;
  raw: unknown;
  reportedAt: Date | null;
}

/**
 * A transaction to record with recordTransactions. A vendor's transaction
 * names its vendor and vendorId. A row read from a file gives a fingerprint
 * that is the same each time the file is read. A row has one or the other.
 */
export interface NewBankTransaction {
  postedOn: string;
  description: string;
  amountCents: number;
  vendor?: string;
  vendorId?: string;
  fingerprint?: string;
  pending?: boolean;
  raw?: unknown;
}

/** What recordTransactions did with the rows it was given. */
export interface RecordResult {
  /** Rows stored as new transactions. */
  added: number;

  /** Stored transactions whose date, description, amount or pending state changed. */
  changed: number;

  /** Rows already stored with the same values. */
  unchanged: number;

  /** Rows held as possible duplicates of a transaction from another source. */
  duplicates: number;

  /** Transactions reported to onTransaction by this call. */
  reported: number;
}

/**
 * One page of an account's transactions. total is the count of every
 * transaction that matches the search, page is the page that was read (the
 * last page when a later one was asked for), pages is how many pages there
 * are, never less than 1, and pageSize is the most rows a page holds.
 */
export interface TransactionPage {
  transactions: BankTransaction[];
  total: number;
  page: number;
  pages: number;
  pageSize: number;
}

/** The first and last day of a period, each written as "2026-12-01". */
export interface TransactionPeriod {
  from: string;
  to: string;
}

/** One page of the accounts with their balances. total is the count of every account. */
export interface AccountPage {
  accounts: AccountSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** One page of the statements with their accounts. total is the count of every statement. */
export interface StatementPage {
  statements: StatementSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TransactionFilter {
  accountId?: string;

  /** First day, "2026-12-01". */
  from?: string;

  /** Last day, "2026-12-31". */
  to?: string;

  /** A vendor's name for its transactions, or null for the rows read from CSV files. Left out, both. */
  vendor?: string | null;
  pending?: boolean;

  /** The most rows to return, newest first. Left out, every row is returned. */
  limit?: number;
}

/**
 * Where a possible duplicate stands. The values are the ones the check
 * constraint possibleDuplicatesStatusCheck allows in
 * bankFeeds.possibleDuplicates.status, and a test compares the two lists.
 */
export enum DuplicateStatus {
  /** Waiting for a person. */
  Open = "open",

  /** It is the same transaction, and the row stays out. */
  Confirmed = "confirmed",

  /** It is a different transaction, and the row was stored as a transaction. */
  Rejected = "rejected",
}

/**
 * A row that matched a stored transaction from another source on account,
 * date and amount. It is not a transaction until a person rejects the match.
 * transactionId is the stored transaction it matched, and matchedVendor is
 * that transaction's vendor, or null when it was read from a CSV file.
 */
export interface PossibleDuplicate {
  id: string;
  accountId: string;
  transactionId: string;
  postedOn: string;
  description: string;
  amountCents: number;
  vendor: string | null;
  vendorId: string | null;
  fingerprint: string | null;
  status: DuplicateStatus;
  matchedDescription: string;
  matchedVendor: string | null;
}

/** What importCsv did with one file. */
export interface CsvImportResult {
  /** The layout the importer found, such as "wells-fargo" or "header". */
  layout: string;

  /** Transaction rows read from the file. */
  rows: number;

  added: number;

  /** Rows skipped because they were already imported. */
  skipped: number;

  /** Rows held as possible duplicates. */
  duplicates: number;

  /** Rows the file marks as pending. They are not imported. */
  pending: number;
}

/** The result for one dropped file, with the reason when it was refused. */
export interface CsvFileResult {
  name: string;
  result: CsvImportResult | null;
  error: string;
}

/**
 * A bank's statement for a period: its first and last day and the ending
 * balance printed on it. reconciledAt is when a person marked it
 * reconciled, and null while it is open. reconciledByUserId is the id of
 * the app's user who marked it, or null.
 */
export interface Statement {
  id: string;
  accountId: string;
  periodStartsOn: string;
  periodEndsOn: string;
  endingBalanceCents: number;
  reconciledAt: Date | null;
  reconciledByUserId: string | null;
}

export interface NewStatement {
  accountId: string;
  periodStartsOn: string;
  periodEndsOn: string;
  endingBalanceCents: number;
}

/** A ledger account the app offers for a bank account, from the ledgerAccounts hook. */
export interface LedgerAccountOption {
  id: string;
  label: string;
}

/**
 * A statement compared with the stored transactions and with the ledger.
 * bankFeedBalanceCents is the account's opening balance plus its posted
 * transactions through periodEndsOn. ledgerBalanceCents is what the app's
 * ledgerBalance hook returned, or null when there is no hook or the account
 * has no ledgerAccountId. ledgerAccountLabel is the label the app's
 * ledgerAccounts hook gives the account's ledger account, or its id with no
 * hook, or null with no ledger account. Each difference is the statement's
 * ending balance minus the other balance.
 */
export interface Reconciliation {
  statement: Statement;
  account: BankAccount;
  bankFeedBalanceCents: number;
  feedDifferenceCents: number;
  ledgerAccountLabel: string | null;
  ledgerBalanceCents: number | null;
  ledgerDifferenceCents: number | null;
}

/** An account with its balance today and its last import. */
export interface AccountSummary {
  account: BankAccount;
  balanceCents: number;
  transactions: number;
  lastImportAt: Date | null;
}

export interface StatementSummary {
  statement: Statement;
  account: BankAccount;
}

/** The fields of the form that adds a bank account. */
export interface AccountForm {
  name: string;
  institution: string;
  mask: string;
  kind: BankAccountKind;
}

/**
 * The fields of the form that sets an account's opening balance and ledger
 * account. ledgerAccountId is "" for no ledger account.
 */
export interface AccountSettingsForm {
  openingBalance: string;
  openingBalanceOn: string;
  ledgerAccountId: string;
}

/** The fields of the form that adds a statement. Amounts are typed in dollars. */
export interface StatementForm {
  accountId: string;
  periodStartsOn: string;
  periodEndsOn: string;
  endingBalance: string;
}

/* The account page's data, which the CsvDrop template hands to onImported. */
export type { AccountData } from "./pages/account";

/**
 * Money is whole cents, as an integer, wherever it is stored, sent or added
 * up. Dollars exist only where an amount is drawn on screen or typed in.
 */
export function toDollars(cents: number): number {
  return cents / 100;
}

/*
 * The digits of an amount, with no sign and no "$": whole dollars written
 * plainly ("1250") or with a comma before each group of three digits
 * ("1,250"), then at most two decimals after a point ("1,250.5", "12."), or
 * a point and one or two decimals alone (".5"). Each character is read
 * once: the expression is anchored and no two parts of it can match the same
 * character.
 */
const AMOUNT_DIGITS = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{0,2})?$|^\.\d{1,2}$/;

/* The longest text read as an amount. A longer text is not an amount, and no expression runs on it. */
const MAX_AMOUNT_LENGTH = 40;

/**
 * Reads an amount as written in a bank file or typed in a form: "1,234.56",
 * "$12.00", "-8.40", "+8.40" or "(8.40)". Returns whole cents, or null when
 * the text is not an amount written that one way: a point before the cents
 * and commas between groups of three digits. A sign comes before or after
 * the "$". Any other text is null and never read as some other amount:
 * "1.234,56" and "1 234,56", which write the cents after a comma, a third
 * decimal, a space between digits, and two signs at once.
 */
export function parseCents(text: string): number | null {
  let digits = text.trim();
  let negative = false;
  let signed = false;

  if (digits.length > MAX_AMOUNT_LENGTH) {
    return null;
  }

  if (digits.startsWith("(") && digits.endsWith(")")) {
    digits = digits.slice(1, -1);
    negative = true;
    signed = true;
  }
  else if (digits.startsWith("-") || digits.startsWith("+")) {
    negative = digits.startsWith("-");
    digits = digits.slice(1);
    signed = true;
  }

  if (digits.startsWith("$")) {
    digits = digits.slice(1);

    if (!signed && (digits.startsWith("-") || digits.startsWith("+"))) {
      negative = digits.startsWith("-");
      digits = digits.slice(1);
    }
  }

  if (!AMOUNT_DIGITS.test(digits)) {
    return null;
  }

  const cents = Math.round(Number(digits.replaceAll(",", "")) * 100);

  return negative && cents !== 0 ? -cents : cents;
}

const accounting = new Map<string, Intl.NumberFormat>();

/**
 * Whole cents as an amount of the currency in accounting notation: a
 * negative amount is in parentheses. `currency` is an account's ISO 4217
 * code, such as "USD".
 */
export function formatMoney(cents: number, currency: string = "USD"): string {
  let format = accounting.get(currency);

  if (!format) {
    format = new Intl.NumberFormat("en-US", { style: "currency", currency, currencySign: "accounting" });
    accounting.set(currency, format);
  }

  return format.format(toDollars(cents));
}

const dayWords = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

/** The day of a timestamp, "Dec 14, 2026", in UTC, so the server and the browser print the same text. */
export function formatDay(at: Date | null): string {
  return at ? dayWords.format(new Date(at)) : "";
}

/** A stored day such as "2026-12-14" as "Dec 14, 2026". Anything that is not a day is written as it is. */
export function dayName(day: string): string {
  const time = Date.parse(`${day}T00:00:00Z`);

  return Number.isNaN(time) ? day : dayWords.format(time);
}

/**
 * A stored word such as a kind of account or a source as a page writes it:
 * "checking" is "Checking", and a word of up to three letters is a set of
 * initials, so "csv" is "CSV".
 */
export function wordName(word: string): string {
  return word.length <= 3 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1);
}

/** "Test Bank 0001" for an account, from its institution and the last four digits. */
export function accountLabel(account: BankAccount): string {
  return [account.institution, account.mask].filter((part) => part !== null).join(" ");
}

/** The kind of an account, its bank and the last digits, such as "Checking, Test Bank 0001". */
export function accountAbout(account: BankAccount): string {
  return [wordName(account.kind), accountLabel(account)].filter((part) => part !== "").join(", ");
}
