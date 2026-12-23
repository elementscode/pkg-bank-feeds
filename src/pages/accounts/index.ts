import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { AccountSummary, BankFeedsAction } from "../../models";
import { pageAccountSummaries } from "../../services";

/** The links of the accounts page, which the app passes to its template. */
export interface AccountsLinks {
  /** The page of the account with the id. */
  account: (id: string) => string;

  /** The reconcile page. Null when the app has no reconcile page: the Reconcile button is not drawn. */
  reconcile: string | null;
}

/** What the accounts page draws. */
export interface AccountsData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** One page of the accounts, in the order of their names. */
  accounts: AccountSummary[];

  /** The count of every account. */
  total: number;
  page: number;

  /** The most accounts a page holds. */
  pageSize: number;
}

/**
 * The data of the accounts page: one page of the accounts, each with its
 * balance and last import. The page's rpc functions return it after a
 * write, with the first page.
 *
 * @server
 */
export function accountsData(page: number = 1): AccountsData {
  return {
    title: "Bank accounts",
    ...pageAccountSummaries(page),
  };
}

/**
 * Loads the accounts page. The query's `page` is the page of the accounts.
 * It has a route's signature, so it can call redirect(), throw a not-found
 * error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountsData {
  authorize(BankFeedsAction.Read);

  return accountsData(Number((req.query ?? {}).page) || 1);
}
