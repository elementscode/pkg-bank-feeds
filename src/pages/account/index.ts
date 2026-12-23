import { Request, Response } from "@elements/app";
import { authorize, bankFeedsOptions } from "../../configure";
import {
  AccountSummary,
  BankFeedsAction,
  BankTransaction,
  CsvFileResult,
  LedgerAccountOption,
  PossibleDuplicate,
} from "../../models";
import { accountSummaries, ledgerAccountOptions, listPossibleDuplicates, listTransactions } from "../../services";

/* The most transactions the account page lists, newest first. */
const ACCOUNT_PAGE_ROWS = 500;

/** What one account's page draws. */
export interface AccountData {
  /** The page's title, for the app's <title>: the account's name. */
  title: string;

  /** Where the app routes the bank pages. Links in the page start with it. */
  path: string;
  summary: AccountSummary;
  transactions: BankTransaction[];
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
 * return it after a write.
 *
 * @server
 */
export function accountData(accountId: string, results: CsvFileResult[] = []): AccountData {
  const summary = accountSummaries().find((each: AccountSummary) => each.account.id === accountId);

  if (!summary) {
    throw new Error("No bank account has that id.");
  }

  return {
    title: summary.account.name,
    path: bankFeedsOptions().path,
    summary,
    transactions: listTransactions({ accountId, limit: ACCOUNT_PAGE_ROWS }),
    duplicates: listPossibleDuplicates(accountId),
    ledgerAccounts: ledgerAccountOptions(),
    results,
  };
}

/**
 * Loads the page of the account whose id is the route's `:id`. It has a
 * route's signature, so it can call redirect(), throw a not-found error, or
 * set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): AccountData {
  authorize(BankFeedsAction.Read);

  return accountData(req.params.id);
}
