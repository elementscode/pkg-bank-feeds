import { Request, Response } from "@elements/app";
import { authorize, bankFeedsHooks, bankFeedsOptions, settle } from "../../configure";
import { BankFeedsAction, Reconciliation } from "../../models";
import { reconcile } from "../../services";

/** What one statement's page draws. */
export interface StatementData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** Where the app routes the bank pages. Links in the page start with it. */
  path: string;
  reconciliation: Reconciliation;

  /**
   * The name of the user who marked the statement reconciled, from the
   * app's userName hook. "" with no hook or while no user is recorded.
   */
  reconciledByName: string;
}

/**
 * The data of one statement's page: the statement compared with the bank
 * feed and the ledger. The page's rpc functions return it after a write.
 *
 * @server
 */
export function statementData(statementId: string): StatementData {
  const reconciliation = reconcile(statementId);
  const userId = reconciliation.statement.reconciledByUserId;
  const userName = bankFeedsHooks().userName;

  return {
    title: "Reconcile a statement",
    path: bankFeedsOptions().path,
    reconciliation,
    reconciledByName: userName && userId !== null ? settle(userName(userId)) : "",
  };
}

/**
 * Loads the page of the statement whose id is the route's `:statementId`.
 * It has a route's signature, so it can call redirect(), throw a not-found
 * error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): StatementData {
  authorize(BankFeedsAction.Read);

  return statementData(req.params.statementId);
}
