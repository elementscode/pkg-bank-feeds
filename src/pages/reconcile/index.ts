import { Request, Response } from "@elements/app";
import { authorize, bankFeedsOptions } from "../../configure";
import { BankAccount, BankFeedsAction, StatementSummary } from "../../models";
import { listAccounts, listStatements } from "../../services";

/** What the reconcile page draws. */
export interface ReconcileData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** Where the app routes the bank pages. Links in the page start with it. */
  path: string;
  accounts: BankAccount[];
  statements: StatementSummary[];
}

/**
 * The data of the reconcile page: the accounts a statement can be added
 * for, and every statement. The page's rpc functions return it after a
 * write.
 *
 * @server
 */
export function reconcileData(): ReconcileData {
  return {
    title: "Reconcile",
    path: bankFeedsOptions().path,
    accounts: listAccounts(),
    statements: listStatements(),
  };
}

/**
 * Loads the reconcile page. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): ReconcileData {
  authorize(BankFeedsAction.Read);

  return reconcileData();
}
