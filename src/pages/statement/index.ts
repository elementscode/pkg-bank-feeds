import { Request, Response } from "@elements/app";
import { authorize, userName } from "../../configure";
import { BankFeedsAction, BankTransaction, Reconciliation } from "../../models";
import { pageTransactions, reconcile } from "../../services";

/** The links of one statement's page, which the app passes to its template. */
export interface StatementLinks {
  /** The reconcile page, which lists the statements. */
  reconcile: string;

  /** The page of the account with the id. */
  account: (id: string) => string;
}

/** What one statement's page draws. */
export interface StatementData {
  /** The page's title, for the app's <title>. */
  title: string;
  reconciliation: Reconciliation;

  /**
   * The name of the user who marked the statement reconciled, from the
   * app's userName hook. "" with no hook or while no user is recorded.
   */
  reconciledByName: string;

  /** One page of the posted transactions in the statement's period, newest first. */
  transactions: BankTransaction[];

  /** The count of every posted transaction in the period. */
  total: number;
  page: number;

  /** The most transactions a page holds. */
  pageSize: number;
}

/**
 * The data of one statement's page: the statement compared with the bank
 * feed and the ledger, and one page of the transactions in its period. The
 * page's rpc functions return it after a write, with the first page.
 *
 * @server
 */
export function statementData(statementId: string, page: number = 1): StatementData {
  const reconciliation = reconcile(statementId);
  const statement = reconciliation.statement;
  const userId = statement.reconciledByUserId;

  const period = { from: statement.periodStartsOn, to: statement.periodEndsOn };
  const paged = pageTransactions(statement.accountId, "", page, period);

  return {
    title: "Reconcile a statement",
    reconciliation,
    reconciledByName: userId !== null ? userName(userId) : "",
    transactions: paged.transactions,
    total: paged.total,
    page: paged.page,
    pageSize: paged.pageSize,
  };
}

/**
 * Loads the page of the statement whose id is the route's `:statementId`.
 * The query's `page` is the page of the transactions in the period. It has
 * a route's signature, so it can call redirect(), throw a not-found error,
 * or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): StatementData {
  authorize(BankFeedsAction.Read);

  return statementData(req.params.statementId, Number((req.query ?? {}).page) || 1);
}
