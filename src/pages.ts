import { Request } from "@elements/app";
import { authorize, bankFeedsOptions } from "./configure";
import {
  AccountSummary,
  AccountViewData,
  AccountsViewData,
  BankFeedsAction,
  CsvFileResult,
  ReconcileViewData,
  StatementViewData,
} from "./models";
import {
  accountSummaries,
  listAccounts,
  listPossibleDuplicates,
  listStatements,
  listTransactions,
  reconcile,
} from "./services";

/* The most transactions the account page lists, newest first. */
const ACCOUNT_PAGE_ROWS = 500;

/**
 * The data of the accounts page: every account with its balance and last
 * import.
 *
 * @server
 */
export function accountsData(): AccountsViewData {
  return {
    path: bankFeedsOptions().path,
    accounts: accountSummaries(),
  };
}

/**
 * The data of one account's page. `results` is what the last CSV drop did,
 * and is empty when the page is first opened.
 *
 * @server
 */
export function accountData(accountId: string, results: CsvFileResult[] = []): AccountViewData {
  const summary = accountSummaries().find((each: AccountSummary) => each.account.id === accountId);

  if (!summary) {
    throw new Error("No bank account has that id.");
  }

  return {
    path: bankFeedsOptions().path,
    summary,
    transactions: listTransactions({ accountId, limit: ACCOUNT_PAGE_ROWS }),
    duplicates: listPossibleDuplicates(accountId),
    results,
  };
}

/** @server */
export function reconcileData(): ReconcileViewData {
  return {
    path: bankFeedsOptions().path,
    accounts: listAccounts(),
    statements: listStatements(),
  };
}

/** @server */
export function statementData(statementId: string): StatementViewData {
  return {
    path: bankFeedsOptions().path,
    reconciliation: reconcile(statementId),
  };
}

/**
 * The attributes of AccountsView for a request to `/`.
 *
 * @server
 */
export function accountsPage(req: Request): AccountsViewData {
  authorize(BankFeedsAction.Read);

  return accountsData();
}

/**
 * The attributes of AccountView for a request to `/accounts/:id`.
 *
 * @server
 */
export function accountPage(req: Request): AccountViewData {
  authorize(BankFeedsAction.Read);

  return accountData(req.params.id);
}

/**
 * The attributes of ReconcileView for a request to `/reconcile`.
 *
 * @server
 */
export function reconcilePage(req: Request): ReconcileViewData {
  authorize(BankFeedsAction.Read);

  return reconcileData();
}

/**
 * The attributes of StatementView for a request to `/reconcile/:statementId`.
 *
 * @server
 */
export function statementPage(req: Request): StatementViewData {
  authorize(BankFeedsAction.Read);

  return statementData(req.params.statementId);
}
