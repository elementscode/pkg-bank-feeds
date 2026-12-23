import { ForbiddenError } from "@elements/app";
import { BankAccount, BankFeedsAction, BankTransaction, LedgerAccountOption } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.bankFeeds`.
 */
export interface BankFeedsOptions {
  /** The path the app routes the accounts page at. Links in the pages start with it. */
  path?: string;
}

/**
 * Functions the app passes to the bank feeds. A name starting with `on` is
 * an event the package reports, called inside the package's own `db.tx()`,
 * so the hook's writes commit with the transaction row and a throw rolls
 * back both. A plain verb is a function the app supplies.
 */
export interface BankFeedsHooks {
  /**
   * A posted transaction was stored. Called once per transaction, ever. A
   * pending transaction is not reported until it posts.
   */
  onTransaction?: (transaction: BankTransaction, account: BankAccount) => void | Promise<void>;

  /**
   * A transaction that was already reported changed its date, description
   * or amount. `previous` is the row as it was reported.
   */
  onTransactionChanged?: (
    transaction: BankTransaction,
    previous: BankTransaction,
    account: BankAccount,
  ) => void | Promise<void>;

  /**
   * A transaction that was already reported was removed by its vendor.
   */
  onTransactionRemoved?: (transaction: BankTransaction, account: BankAccount) => void | Promise<void>;

  /**
   * The balance in whole cents of the app's ledger account with the id, at
   * the end of the day `asOf` ("2026-11-30"). The sign is the bank's: money
   * in the account is positive, and a balance owed on a card is negative.
   */
  ledgerBalance?: (ledgerAccountId: string, asOf: string) => number | Promise<number>;

  /**
   * The app's ledger accounts a bank account can be set to. With it, the
   * account page's settings form shows a select of the labels. Without it,
   * the form shows the ledger account's id as text. It may return a
   * promise, as a function that reads the app's database does.
   */
  ledgerAccounts?: () => LedgerAccountOption[] | Promise<LedgerAccountOption[]>;

  /**
   * The id of the current user, recorded as `reconciledByUserId` when a
   * person marks a statement reconciled and as `decidedByUserId` when a
   * person decides a possible duplicate. Null, or no hook, records no user.
   */
  currentUserId?: () => string | null | Promise<string | null>;

  /** The name of the app's user with the id, which the statement page shows beside "Reconciled". */
  userName?: (userId: string) => string | Promise<string>;

  /**
   * Decides whether the current session may take the action. It returns
   * `true` to allow. Any other answer refuses, and so does a throw. Every page and every `@rpc` function of the package calls it
   * first with the action the function performs. With no `authorize`
   * passed, they refuse.
   */
  authorize?: (action: BankFeedsAction) => boolean | Promise<boolean>;
}

const DEFAULTS: Required<BankFeedsOptions> = {
  path: "/bank",
};

let options: Required<BankFeedsOptions> = DEFAULTS;

let hooks: BankFeedsHooks = {};

/**
 * Sets the options and hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: BankFeedsOptions, fns?: BankFeedsHooks): void {
  options = { ...DEFAULTS, ...opts };
  hooks = { ...fns };
}

/** @server */
export function bankFeedsOptions(): Required<BankFeedsOptions> {
  return options;
}

/** @server */
export function bankFeedsHooks(): BankFeedsHooks {
  return hooks;
}

/**
 * Throws unless the app's `authorize` hook returns `true` for the action.
 * No hook, `false`, no return value and any other value all refuse. The hook's answer is waited for, so a hook that reads
 * the user's roles from the database refuses before anything is loaded or
 * written.
 *
 * @server
 */
export function authorize(action: BankFeedsAction): void {
  if (settle(hooks.authorize?.(action)) !== true) {
    throw new ForbiddenError("@elements/bank-feeds: pass an authorize function to bankFeeds.configure() to allow access.");
  }
}

/**
 * Returns the value of a hook that may be async. The build awaits this
 * call, so the functions that call hooks are written like the rest of the
 * package, without `await`.
 *
 * @redirect to=settleAsync
 */
export function settle<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}
