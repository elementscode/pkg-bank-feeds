/** What a person can do in the bank feeds. The app's `authorize` hook is given one. */
export enum BankFeedsAction {
  /** See the accounts, their transactions, the statements and a reconciliation. */
  Read,

  /** Import CSV files into an account and decide a possible duplicate. */
  Import,

  /** Add an account and change an account's opening balance and ledger account code. */
  ManageAccounts,

  /** Add or change a statement and mark a statement reconciled. */
  Reconcile,
}

export type BankAccountKind = "checking" | "savings" | "card";

/**
 * A bank account the feeds keep transactions for. ledgerAccountCode is text
 * the app fills with the code of its own ledger account. openingBalanceCents
 * is the balance at the start of the day openingBalanceOn, before that day's
 * transactions. For a card account a balance owed is negative.
 */
export interface BankAccount {
  id: string;
  name: string;
  institution: string;
  mask: string;
  kind: BankAccountKind;
  currency: string;
  ledgerAccountCode: string;
  vendor: string;
  vendorId: string;
  openingBalanceCents: number;
  openingBalanceOn: string | null;
}

/**
 * An account to add or change. With an id, that account is changed. With a
 * vendor and vendorId, the account the vendor already linked is changed, or
 * an account with the same mask and kind that no vendor has linked is taken
 * over, so a CSV account and its Plaid link are one account. A field left
 * out keeps its stored value.
 */
export interface NewBankAccount {
  id?: string;
  name: string;
  kind: BankAccountKind;
  institution?: string;
  mask?: string;
  currency?: string;
  ledgerAccountCode?: string;
  vendor?: string;
  vendorId?: string;
  openingBalanceCents?: number;
  openingBalanceOn?: string | null;
}

/**
 * One transaction on a bank account. postedOn is a calendar day,
 * "2026-12-14". amountCents is signed: negative is money leaving the
 * account, and a purchase on a card account is negative. sourceId is the
 * vendor's stable transaction id, or the fingerprint of a CSV row. raw is
 * the row or the vendor's object as received. reportedAt is when
 * onTransaction ran for it, and null while it is pending.
 */
export interface BankTransaction {
  id: string;
  accountId: string;
  postedOn: string;
  description: string;
  amountCents: number;
  pending: boolean;
  source: string;
  sourceId: string;
  raw: unknown;
  reportedAt: Date | null;
}

/** A transaction to record with recordTransactions. */
export interface NewBankTransaction {
  postedOn: string;
  description: string;
  amountCents: number;
  source: string;
  sourceId: string;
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

export interface TransactionFilter {
  accountId?: string;

  /** First day, "2026-12-01". */
  from?: string;

  /** Last day, "2026-12-31". */
  to?: string;

  source?: string;
  pending?: boolean;

  /** The most rows to return, newest first. Left out, every row is returned. */
  limit?: number;
}

export type DuplicateStatus = "open" | "confirmed" | "rejected";

/**
 * A row that matched a stored transaction from another source on account,
 * date and amount. It is not a transaction until a person rejects the match.
 * transactionId is the stored transaction it matched.
 */
export interface PossibleDuplicate {
  id: string;
  accountId: string;
  transactionId: string;
  postedOn: string;
  description: string;
  amountCents: number;
  source: string;
  sourceId: string;
  status: DuplicateStatus;
  matchedDescription: string;
  matchedSource: string;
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

export interface Statement {
  id: string;
  accountId: string;
  periodStart: string;
  periodEnd: string;
  endingBalanceCents: number;
  reconciledAt: Date | null;
  reconciledBy: string;
}

export interface NewStatement {
  accountId: string;
  periodStart: string;
  periodEnd: string;
  endingBalanceCents: number;
}

/**
 * A statement compared with the stored transactions and with the ledger.
 * bankFeedBalanceCents is the account's opening balance plus its posted
 * transactions through periodEnd. ledgerBalanceCents is what the app's
 * ledgerBalance hook returned, or null when there is no hook or the account
 * has no ledgerAccountCode. Each difference is the statement's ending
 * balance minus the other balance.
 */
export interface Reconciliation {
  statement: Statement;
  account: BankAccount;
  bankFeedBalanceCents: number;
  feedDifferenceCents: number;
  ledgerBalanceCents: number | null;
  ledgerDifferenceCents: number | null;
  transactions: BankTransaction[];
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

/** The attributes of AccountsView, returned by accountsPage. */
export interface AccountsViewData {
  path: string;
  accounts: AccountSummary[];
}

/** The fields of the form that adds a bank account. */
export interface AccountForm {
  name: string;
  institution: string;
  mask: string;
  kind: string;
}

/** The fields of the form that sets an account's opening balance and ledger account. */
export interface AccountSettingsForm {
  openingBalance: string;
  openingBalanceOn: string;
  ledgerAccountCode: string;
}

/** The fields of the form that adds a statement. Amounts are typed in dollars. */
export interface StatementForm {
  accountId: string;
  periodStart: string;
  periodEnd: string;
  endingBalance: string;
}

/** The attributes of AccountView, returned by accountPage. */
export interface AccountViewData {
  path: string;
  summary: AccountSummary;
  transactions: BankTransaction[];
  duplicates: PossibleDuplicate[];
  results: CsvFileResult[];
}

/** The attributes of ReconcileView, returned by reconcilePage. */
export interface ReconcileViewData {
  path: string;
  accounts: BankAccount[];
  statements: StatementSummary[];
}

/** The attributes of StatementView, returned by statementPage. */
export interface StatementViewData {
  path: string;
  reconciliation: Reconciliation;
}

/**
 * Money is whole cents, as an integer, wherever it is stored, sent or added
 * up. Dollars exist only where an amount is drawn on screen or typed in.
 */
export function toDollars(cents: number): number {
  return cents / 100;
}

/**
 * Reads an amount as written in a bank file or typed in a form: "1,234.56",
 * "$12.00", "-8.40" or "(8.40)". Returns whole cents, or null when the text
 * is not an amount.
 */
export function parseCents(text: string): number | null {
  let cleaned = text.trim().replace(/[$,\s]/g, "");
  let negative = false;

  if (cleaned.startsWith("(") && cleaned.endsWith(")")) {
    negative = true;
    cleaned = cleaned.slice(1, -1);
  }

  if (cleaned.startsWith("-")) {
    negative = !negative;
    cleaned = cleaned.slice(1);
  }
  else if (cleaned.startsWith("+")) {
    cleaned = cleaned.slice(1);
  }

  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) {
    return null;
  }

  const cents = Math.round(Number(cleaned) * 100);

  return negative ? -cents : cents;
}

const accountingDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
});

/** Whole cents as dollars in accounting notation: a negative amount is in parentheses. */
export function formatMoney(cents: number): string {
  return accountingDollars.format(toDollars(cents));
}

/** The day of a timestamp, "2026-12-14", in UTC, so the server and the browser print the same text. */
export function formatDay(at: Date | null): string {
  return at ? new Date(at).toISOString().slice(0, 10) : "";
}

/** "Test Bank 0001" for an account, from its institution and the last four digits. */
export function accountLabel(account: BankAccount): string {
  return [account.institution, account.mask].filter((part) => part !== "").join(" ");
}
