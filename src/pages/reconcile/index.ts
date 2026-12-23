import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { BankAccount, BankFeedsAction, StatementSummary } from "../../models";
import { listAccounts, pageStatements } from "../../services";

/** The links of the reconcile page, which the app passes to its template. */
export interface ReconcileLinks {
  /** The accounts page. */
  accounts: string;

  /** The page of the statement with the id. */
  statement: (id: string) => string;
}

/** What the reconcile page draws. */
export interface ReconcileData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** The accounts a statement can be added for. */
  accounts: BankAccount[];

  /** One page of the statements, the latest period first. */
  statements: StatementSummary[];

  /** The count of every statement. */
  total: number;
  page: number;

  /** The most statements a page holds. */
  pageSize: number;
}

/**
 * The data of the reconcile page: the accounts a statement can be added
 * for, and one page of the statements. The page's rpc functions return it
 * after a write, with the first page.
 *
 * @server
 */
export function reconcileData(page: number = 1): ReconcileData {
  return {
    title: "Reconcile",
    accounts: listAccounts(),
    ...pageStatements(page),
  };
}

/**
 * Loads the reconcile page. The query's `page` is the page of the
 * statements. It has a route's signature, so it can call redirect(), throw
 * a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): ReconcileData {
  authorize(BankFeedsAction.Read);

  return reconcileData(Number((req.query ?? {}).page) || 1);
}
