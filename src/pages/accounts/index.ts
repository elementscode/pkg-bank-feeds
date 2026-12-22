import { Request, Response } from "@elements/app";
import { authorize, bankFeedsOptions } from "../../configure";
import { AccountSummary, BankFeedsAction } from "../../models";
import { accountSummaries } from "../../services";

/** What the accounts page draws. */
export interface AccountsData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** Where the app routes the bank pages. Links in the page start with it. */
  path: string;
  accounts: AccountSummary[];
}

/**
 * The data of the accounts page: every account with its balance and last
 * import. The page's rpc functions return it after a write.
 *
 * @server
 */
export function accountsData(): AccountsData {
  return {
    title: "Bank accounts",
    path: bankFeedsOptions().path,
    accounts: accountSummaries(),
  };
}

/**
 * Loads the accounts page. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountsData {
  authorize(BankFeedsAction.Read);

  return accountsData();
}
