# @elements/bank-feeds

Bank accounts, their transactions, CSV import and reconcile for an Elements
app. A vendor package such as `@elements/bank-feeds-plaid` writes transactions
through the functions this package exports. The package does not import a
ledger. The app passes hooks that post each transaction to its ledger.

## Tables

All in the Postgres schema `bankFeeds`. Money is an integer number of cents in `bigint`.

| Table | Holds |
|---|---|
| `accounts` | One row per bank account: name, institution, mask (the last four digits), kind (`checking`, `savings`, `card`), currency, `ledgerAccountCode` (text the app fills), vendor, vendorId, `openingBalanceCents`, `openingBalanceOn`. |
| `transactions` | One row per transaction: accountId, postedOn, description, `amountCents`, pending, source (`csv`, `plaid`), sourceId, raw (the CSV row or the vendor object as received), reportedAt. |
| `possibleDuplicates` | A row that matched a stored transaction from another source on account, date and amount, with a status of `open`, `confirmed` or `rejected`. |
| `statements` | The bank's ending balance for an account and period, with reconciledAt and reconciledBy. |

`amountCents` is signed. A negative amount is money leaving the account. A
purchase on a card account is negative, and a balance owed on a card is
negative.

## Configure

```ts
configure(opts?: BankFeedsOptions, hooks?: BankFeedsHooks): void
```

Options, from the app's `config.jsoc`:

| Option | Type | Default | Meaning |
|---|---|---|---|
| `path` | `string` | `"/bank"` | The path the app mounts the router at. Links in the pages start with it. |

Hooks. A hook whose name starts with `on` is called inside the same
`db.tx()` as the write it reports, so a throw from the hook rolls back the
transaction row too.

| Hook | Type | Called |
|---|---|---|
| `onTransaction` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | Once for each posted transaction, when it is first stored as posted. A pending transaction is reported when it posts. |
| `onTransactionChanged` | `(transaction: BankTransaction, previous: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a transaction that was already reported changes its date, description or amount. |
| `onTransactionRemoved` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a vendor removes a transaction that was already reported. |
| `ledgerBalance` | `(ledgerAccountCode: string, asOf: string) => number \| Promise<number>` | By reconcile. Returns the ledger account's balance in cents after the last transaction dated `asOf`, in the bank's sign: a balance owed on a card is negative. |
| `currentUserName` | `() => string \| Promise<string>` | When a person marks a statement reconciled or decides a possible duplicate. The name is stored as `reconciledBy` or `decidedBy`. |
| `authorize` | `(action: BankFeedsAction) => unknown` | First, by every page function and every `@rpc` function, with the action that function performs. It throws to refuse. With no `authorize` hook every page function and every `@rpc` function throws `ForbiddenError`. |

## Actions

`BankFeedsAction` is an enum exported from `@elements/bank-feeds` and
`@elements/bank-feeds/models`. Each page function and each `@rpc` function
passes one member to the `authorize` hook before it reads or writes.

| Member | Allows | Functions that pass it |
|---|---|---|
| `BankFeedsAction.Read` | Seeing the accounts, their transactions, the statements and a reconciliation. | `accountsPage`, `accountPage`, `reconcilePage`, `statementPage` |
| `BankFeedsAction.Import` | Importing CSV files into an account and deciding a possible duplicate. | `importCsvFiles`, `decideDuplicate` |
| `BankFeedsAction.ManageAccounts` | Adding an account and changing an account's opening balance and ledger account code. | `addAccount`, `saveAccountSettings` |
| `BankFeedsAction.Reconcile` | Adding or changing a statement and marking a statement reconciled. | `saveStatement`, `markStatementReconciled` |

The `@rpc` functions are in `src/rpc.ts` and the Views call them. An `@rpc`
function returns the data of the page the person is on after its write, and
it calls `authorize` once, with its own action.

## Functions

All carry the `@server` build tag and are exported from `@elements/bank-feeds`.

| Function | Does |
|---|---|
| `upsertAccount(account: NewBankAccount): BankAccount` | Adds an account or changes the stored one. An account with a vendor and vendorId takes over a stored account that has the same mask and kind and no vendor. |
| `listAccounts(): BankAccount[]` | Every account. |
| `findAccount(id: string): BankAccount` | The account with an id. |
| `accountSummaries(): AccountSummary[]` | Every account with its balance, its number of transactions and the time of its last import. |
| `accountBalance(accountId: string, asOf?: string): number` | The opening balance plus the posted transactions from `openingBalanceOn` through `asOf`. |
| `recordTransactions(accountId: string, rows: NewBankTransaction[]): RecordResult` | Stores rows by `(accountId, source, sourceId)`, calls the hooks, and holds a new posted row as a possible duplicate when it matches a transaction from another source. CSV import and vendor packages call this function. |
| `removeTransaction(source: string, sourceId: string): number` | Deletes the transaction a vendor removed and returns the number of rows deleted. |
| `listTransactions(filter?: TransactionFilter): BankTransaction[]` | Transactions by account, date range, source and pending state, newest first. |
| `importCsv(accountId: string, file: Uint8Array \| string): CsvImportResult` | Imports a bank's CSV download. Returns the rows added, the rows skipped as already imported, and the possible duplicates. |
| `listPossibleDuplicates(accountId: string): PossibleDuplicate[]` | The held rows that wait for a person. |
| `confirmDuplicate(id: string, decidedBy?: string): void` | The held row is the same transaction as the one it matched. The row is not stored as a transaction. |
| `rejectDuplicate(id: string, decidedBy?: string): void` | The held row is a different transaction. The row is stored and reported to `onTransaction`. |
| `addStatement(statement: NewStatement): Statement` | Adds or changes the statement for an account and period end. |
| `listStatements(): StatementSummary[]` | Every statement with its account. |
| `findStatement(id: string): Statement` | The statement with an id. |
| `reconcile(statementId: string): Reconciliation` | The statement's ending balance, the bank-feed balance, the ledger balance from the hook, each difference, and the transactions in the period. |
| `markReconciled(statementId: string, reconciledBy?: string): Statement` | Records who reconciled the statement and when. It throws while a difference is not zero. |
| `exportMonthCsv(accountId: string, month: string): string` | The stored transactions of a month (`"2026-11"`) as CSV text, with the raw row in the last column. |

## CSV import

`importCsv` reads the column layout from the file:

- The Wells Fargo download with no header row: date, amount, `*`, check
  number, description.
- A file with a header row that names a date, a description and an amount,
  or a debit column and a credit column. A `Status` column that says
  `Pending` marks a row that is not imported.
- A file with no header row whose first row has a date, an amount with a
  decimal point and a text cell.

A CSV row has no id. Its `sourceId` is a fingerprint made from the date, the
amount, the description and the row's number among the rows of the file with
the same date, amount and description. Two equal charges on one day are two
transactions, and importing the same file twice adds no rows.

## Pages

Each page is one View template and one page function. The page function
calls `authorize(BankFeedsAction.Read)`, reads the request and returns the View's attributes.

| Route | View | Import | Page function |
|---|---|---|---|
| `/` | `AccountsView` | `@elements/bank-feeds/templates/accounts-view` | `accountsPage(req): AccountsViewData` |
| `/accounts/:id` | `AccountView` | `@elements/bank-feeds/templates/account-view` | `accountPage(req): AccountViewData` |
| `/reconcile` | `ReconcileView` | `@elements/bank-feeds/templates/reconcile-view` | `reconcilePage(req): ReconcileViewData` |
| `/reconcile/:statementId` | `StatementView` | `@elements/bank-feeds/templates/statement-view` | `statementPage(req): StatementViewData` |

The Views are built from these templates, which an app can import on their
own from `@elements/bank-feeds/templates/<name>`: `account-list`,
`transaction-list`, `csv-drop` (the drop area for CSV files),
`duplicate-list`, `statement-list` and `reconcile-summary`.

## The app's index.ts

The `configure` call goes in the app's `setup/packages.ts`, which every process runs: the web server, the job
worker and tests. The routes go in `index.ts`.

```ts
import * as bankFeeds from "@elements/bank-feeds";
import { router as bankFeedsRouter } from "@elements/bank-feeds/router";

bankFeeds.configure(config.bankFeeds, {
  authorize: (action) => {
    switch (action) {
      case bankFeeds.BankFeedsAction.Read:
        requireUser();
        break;

      case bankFeeds.BankFeedsAction.Import:
      case bankFeeds.BankFeedsAction.Reconcile:
        requireRole("bookkeeper");
        break;

      case bankFeeds.BankFeedsAction.ManageAccounts:
        requireRole("owner");
        break;
    }
  },
  onTransaction: (transaction, account) => importToLedger(transaction, account),
  onTransactionChanged: (transaction, previous, account) => changeInLedger(transaction, previous, account),
  ledgerBalance: (code, asOf) => ledgerBalanceCents(code, asOf),
  currentUserName: () => currentUser().name,
});

app.route("/bank/*", bankFeedsRouter);
```

`requireUser`, `requireRole`, `importToLedger`, `changeInLedger`, `ledgerBalanceCents` and
`currentUser` are the app's own functions. A hook that takes no argument,
`authorize: () => requireUser()`, decides every action the same way.

To draw a page inside the app's layout, the app's route calls the page
function and its template spreads the result into the View:

```ts
export default function route(req: Request, res: Response) {
  return new html({ view: bankFeeds.accountPage(req) });
}
```

```ehtml
<SiteLayout>
  <AccountView {...view} />
</SiteLayout>
```
