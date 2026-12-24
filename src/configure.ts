import { AuthError, ForbiddenError, session } from "@elements/app";
import { BankAccount, BankFeedsAction, BankTransaction, LedgerAccountOption } from "./models";

/**
 * Plain values from the app's config.jsoc. The package has no option, so an
 * app passes `{}` and has no `bankFeeds` section in its config.jsoc. The
 * app's index.ts decides every path, and each page takes its links from the
 * app in its `links` attribute.
 */
export interface BankFeedsOptions {}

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
   * account page's settings form shows a select of the labels and saves
   * only an account of the list. Without it, the form shows the ledger
   * account's id as text and sets none: pass the hook to let a person link
   * a bank account to a ledger account. It may return a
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
   * `true` to allow. Any other answer refuses, and so does a throw. Every
   * page and every `@rpc` function of the package calls it first with the
   * action the function performs. With no `authorize` passed, they refuse.
   */
  authorize?: (action: BankFeedsAction) => boolean | Promise<boolean>;
}

let hooks: BankFeedsHooks = {};

/**
 * Sets the hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: BankFeedsOptions, fns?: BankFeedsHooks): void {
  hooks = { ...fns };
}

/**
 * Throws a ForbiddenError unless the app's `authorize` hook returns `true`
 * for the action. No hook, `false`, no return value and any other value all
 * refuse, and an error the hook throws passes through unchanged. The hook's
 * answer is waited for, so a hook that reads the user's roles from the
 * database refuses before anything is loaded or written. The build sends
 * each call to authorizeAsync and awaits it.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: BankFeedsAction): void {
  throw new Error("@elements/bank-feeds: authorize() is called through authorizeAsync().");
}

/*
 * The actions a person who is not signed in may ask the app's hook for. The
 * package has none: every page and every `@rpc` function reads or writes
 * the business's bank accounts, so each one needs a signed-in user.
 */
const PUBLIC_ACTIONS: BankFeedsAction[] = [];

/**
 * With nobody signed in, an action that is not in PUBLIC_ACTIONS is refused
 * here with an AuthError, status 401, before the app's hook is called, so a
 * hook that answers `true` for every caller still allows nothing to a
 * visitor, and an app that sends a 401 to its sign-in page still does.
 *
 * @server
 */
export async function authorizeAsync(action: BankFeedsAction): Promise<void> {
  if (!session.isLoggedIn() && !PUBLIC_ACTIONS.includes(action)) {
    throw new AuthError();
  }

  if (!hooks.authorize) {
    throw new ForbiddenError("@elements/bank-feeds: pass an authorize function to bankFeeds.configure().");
  }

  if ((await hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * Passes a posted transaction to the app's `onTransaction` hook and waits
 * for it. The build sends each call to reportTransactionAsync.
 *
 * @server
 * @redirect to=reportTransactionAsync
 */
export function reportTransaction(transaction: BankTransaction, account: BankAccount): void {
  throw new Error("@elements/bank-feeds: reportTransaction() is called through reportTransactionAsync().");
}

/** @server */
export async function reportTransactionAsync(transaction: BankTransaction, account: BankAccount): Promise<void> {
  if (hooks.onTransaction) {
    await hooks.onTransaction(transaction, account);
  }
}

/**
 * Passes a reported transaction that changed to the app's
 * `onTransactionChanged` hook, with the row as it was reported, and waits
 * for it. The build sends each call to reportTransactionChangedAsync.
 *
 * @server
 * @redirect to=reportTransactionChangedAsync
 */
export function reportTransactionChanged(
  transaction: BankTransaction,
  previous: BankTransaction,
  account: BankAccount,
): void {
  throw new Error(
    "@elements/bank-feeds: reportTransactionChanged() is called through reportTransactionChangedAsync().",
  );
}

/** @server */
export async function reportTransactionChangedAsync(
  transaction: BankTransaction,
  previous: BankTransaction,
  account: BankAccount,
): Promise<void> {
  if (hooks.onTransactionChanged) {
    await hooks.onTransactionChanged(transaction, previous, account);
  }
}

/**
 * Passes a reported transaction its vendor removed to the app's
 * `onTransactionRemoved` hook and waits for it. The build sends each call
 * to reportTransactionRemovedAsync.
 *
 * @server
 * @redirect to=reportTransactionRemovedAsync
 */
export function reportTransactionRemoved(transaction: BankTransaction, account: BankAccount): void {
  throw new Error(
    "@elements/bank-feeds: reportTransactionRemoved() is called through reportTransactionRemovedAsync().",
  );
}

/** @server */
export async function reportTransactionRemovedAsync(
  transaction: BankTransaction,
  account: BankAccount,
): Promise<void> {
  if (hooks.onTransactionRemoved) {
    await hooks.onTransactionRemoved(transaction, account);
  }
}

/**
 * The balance in whole cents the app's `ledgerBalance` hook gives for a
 * ledger account at the end of a day, or null when the app passed no hook.
 * The build sends each call to ledgerBalanceAsync and awaits it.
 *
 * @server
 * @redirect to=ledgerBalanceAsync
 */
export function ledgerBalance(ledgerAccountId: string, asOf: string): number | null {
  throw new Error("@elements/bank-feeds: ledgerBalance() is called through ledgerBalanceAsync().");
}

/** @server */
export async function ledgerBalanceAsync(ledgerAccountId: string, asOf: string): Promise<number | null> {
  if (!hooks.ledgerBalance) {
    return null;
  }

  return await hooks.ledgerBalance(ledgerAccountId, asOf);
}

/**
 * The ledger accounts the app offers for a bank account, from its
 * `ledgerAccounts` hook, or null when the app passed no hook. The build
 * sends each call to ledgerAccountOptionsAsync and awaits it.
 *
 * @server
 * @redirect to=ledgerAccountOptionsAsync
 */
export function ledgerAccountOptions(): LedgerAccountOption[] | null {
  throw new Error("@elements/bank-feeds: ledgerAccountOptions() is called through ledgerAccountOptionsAsync().");
}

/** @server */
export async function ledgerAccountOptionsAsync(): Promise<LedgerAccountOption[] | null> {
  if (!hooks.ledgerAccounts) {
    return null;
  }

  return await hooks.ledgerAccounts();
}

/**
 * The id of the current user from the app's `currentUserId` hook, or null
 * when the app passed no hook. The build sends each call to
 * actingUserIdAsync and awaits it.
 *
 * @server
 * @redirect to=actingUserIdAsync
 */
export function actingUserId(): string | null {
  throw new Error("@elements/bank-feeds: actingUserId() is called through actingUserIdAsync().");
}

/** @server */
export async function actingUserIdAsync(): Promise<string | null> {
  if (!hooks.currentUserId) {
    return null;
  }

  return (await hooks.currentUserId()) ?? null;
}

/**
 * The name the app's `userName` hook gives a user, or "" when the app
 * passed no hook. The build sends each call to userNameAsync and awaits it.
 *
 * @server
 * @redirect to=userNameAsync
 */
export function userName(userId: string): string {
  throw new Error("@elements/bank-feeds: userName() is called through userNameAsync().");
}

/** @server */
export async function userNameAsync(userId: string): Promise<string> {
  if (!hooks.userName) {
    return "";
  }

  return await hooks.userName(userId);
}
