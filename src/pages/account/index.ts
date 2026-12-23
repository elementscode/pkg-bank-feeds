import { Request, Response } from "@elements/app";
import { authorize, ledgerAccountOptions } from "../../configure";
import {
  AccountSummary,
  BankFeedsAction,
  BankTransaction,
  CsvFileResult,
  LedgerAccountOption,
  PossibleDuplicate,
} from "../../models";
import { accountSummary, listPossibleDuplicates, pageTransactions } from "../../services";

/** The links of one account's page, which the app passes to its template. */
export interface AccountLinks {
  /** The accounts page. */
  accounts: string;

  /** The reconcile page. Null when the app has no reconcile page: the Reconcile button is not drawn. */
  reconcile: string | null;
}

/** What one account's page draws. */
export interface AccountData {
  /** The page's title, for the app's <title>: the account's name. */
  title: string;
  summary: AccountSummary;

  /** The search that was asked for: transactions whose description contains it. "" for every transaction. */
  text: string;

  /** One page of the transactions that match, newest first. */
  transactions: BankTransaction[];

  /** The count of every transaction that matches. */
  total: number;
  page: number;
  pages: number;

  /** The most transactions a page holds. */
  pageSize: number;
  duplicates: PossibleDuplicate[];

  /**
   * The ledger accounts the settings form offers, from the app's
   * ledgerAccounts hook. Null with no hook, and the form then shows the
   * ledger account's id as text.
   */
  ledgerAccounts: LedgerAccountOption[] | null;

  /** What the last CSV drop did, per file. Empty when the page is first opened. */
  results: CsvFileResult[];
}

/**
 * The data of one account's page. `results` is what the last CSV drop did,
 * and is empty when the page is first opened. The page's rpc functions
 * return it after a write, with the first page of every transaction. `text`
 * is the search and `page` is the page of the transactions. Throws a
 * NotFoundError when no account has the id.
 *
 * @server
 */
export function accountData(
  accountId: string,
  results: CsvFileResult[] = [],
  text: string = "",
  page: number = 1,
): AccountData {
  const summary = accountSummary(accountId);

  return {
    title: summary.account.name,
    summary,
    text,
    ...pageTransactions(accountId, text, page),
    duplicates: listPossibleDuplicates(accountId),
    ledgerAccounts: ledgerAccountOptions(),
    results,
  };
}

/* One value of a query parameter that may be given more than once. */
function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Loads the page of the account whose id is the route's `:id`. The query's
 * `q` keeps the transactions whose description contains the text, and
 * `page` is the page of the transactions. It has a route's signature, so it
 * can call redirect(), throw a not-found error, or set a status, cookie or
 * header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountData {
  authorize(BankFeedsAction.Read);

  const query = req.query ?? {};

  return accountData(req.params.id, [], one(query.q).trim(), Number(one(query.page)) || 1);
}
