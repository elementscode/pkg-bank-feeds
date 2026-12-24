# @elements/bank-feeds

Bank accounts, their transactions, CSV import and reconcile for an Elements
app. A vendor package such as `@elements/bank-feeds-plaid` writes transactions
through the functions this package exports. The package does not import a
ledger. The app passes hooks that post each transaction to its ledger.

## Integration

### Install

```bash Terminal
elements install @elements/bank-feeds
```

### Config Keys

The package has no config key, so the app's `config.jsoc` has no `bankFeeds`
section.

### Setup

```ts setup/packages.ts
import * as bankFeeds from "@elements/bank-feeds";

bankFeeds.configure({}, {
  authorize: () => true,
});
```

This `authorize` lets every visitor open the pages and import a file. An app
with `@elements/auth` returns `true` only for a signed-in user:
`authorize: () => auth.currentUser() !== null`.

### Routes

These two pages work by themselves: the accounts page, which lists the bank
accounts and adds one, and the account page, which imports a bank's CSV
download and lists the account's transactions. The id in the account page's
route is a UUID.

```ts index.ts
import bankAccounts from "#app/pages/bank/accounts";
import bankAccount from "#app/pages/bank/account";

app.route("/bank", bankAccounts);
app.route("/bank/accounts/:id", bankAccount);
```

```ts app/pages/bank/accounts/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/bank-feeds/pages/accounts";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/bank/accounts/template.ehtml
import "#app/shared/styles/page.css";
import type { AccountsData } from "@elements/bank-feeds/pages/accounts";
import { Accounts } from "@elements/bank-feeds/pages/accounts/template";

<html lang="en" (data: AccountsData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Accounts
      {data}
      links={{
        account: (id: string) => `/bank/accounts/${id}`,
        reconcile: null,
      }}
    />
  </body>
</html>
```

`app/pages/bank/account/index.ts` is the same file with `load` imported from
`@elements/bank-feeds/pages/account`.

```ehtml app/pages/bank/account/template.ehtml
import "#app/shared/styles/page.css";
import type { AccountData } from "@elements/bank-feeds/pages/account";
import { Account } from "@elements/bank-feeds/pages/account/template";

<html lang="en" (data: AccountData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Account {data} links={{ accounts: "/bank", reconcile: null }} />
  </body>
</html>
```

`reconcile: null` leaves the Reconcile button out of both pages. The other
two pages are written the same way and route together:

- `app.route("/bank/reconcile", bankReconcile)`: `pages/reconcile`,
  `ReconcileData`, `<Reconcile>` with
  ``links={{ accounts: "/bank", statement: (id: string) => `/bank/reconcile/${id}` }}``.
  Its path replaces both `reconcile: null` values above.
- `app.route("/bank/reconcile/:statementId", bankStatement)`:
  `pages/statement`, `StatementData`, `<Statement>` with
  ``links={{ reconcile: "/bank/reconcile", account: (id: string) => `/bank/accounts/${id}` }}``.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/bank` | Bank Accounts | `folder` |

The account page has no menu entry, because the accounts page links to it.

### Hooks

`authorize` is the one hook an app must pass. The package connects to no
bank and posts to no ledger: a transaction comes from a CSV file a person
imports or from a vendor package, and reaches a ledger only through
`onTransaction`. With
`@elements/accounting-ledger` installed, `onTransaction` stores each posted
bank transaction in the ledger as an import. The package calls
`onTransaction` inside the database transaction that writes the bank
transaction, so the ledger's rows commit with the bank transaction.

```ts app/shared/bank.ts
import * as ledger from "@elements/accounting-ledger";
import type { BankAccount, BankTransaction } from "@elements/bank-feeds";

/** @server */
export function importBankTransaction(transaction: BankTransaction, account: BankAccount): void {
  if (account.ledgerAccountId === null) {
    return;
  }

  ledger.importTransactions(
    [
      {
        source: "bank",
        sourceId: transaction.id,
        postedOn: transaction.postedOn,
        description: transaction.description,
        amountCents: transaction.amountCents,
        cashAccountId: account.ledgerAccountId,
      },
    ],
    { classify: false },
  );
}
```

The app adds `onTransaction: importBankTransaction` to the `configure` call.
A person chooses the ledger account of a bank account on the account page,
and the `ledgerAccounts` hook gives that form its select: it returns
`{ id, label }` for each account of `ledger.listAccounts()`. With
`@elements/auth`, the app adds
`currentUserId: () => auth.currentUser()?.id ?? null`, which records who
reconciled a statement.

`elements scaffold show services` describes the services scaffold, which uses
this package in `setup/packages.ts` and
`app/pages/bank/account/template.ehtml`.

## Exports

All carry the `@server` build tag and are exported from
`@elements/bank-feeds`. None calls `authorize`: the `@rpc` functions under
"Permissions" do. A day is text such as `"2026-12-14"`, and a member marked
`?` can be left out. A `BankAccount`, a `BankTransaction` and a `Statement`
have `id` and the columns of their table under "Tables".

| Function | Does |
|---|---|
| `upsertAccount(account: NewBankAccount): BankAccount` | Adds an account or changes the stored one. A `NewBankAccount` is `{ name, kind, institution?, mask?, currency?, ledgerAccountId?, openingBalanceCents?, openingBalanceOn?, id?, vendor?, vendorId? }`, with `kind` a `BankAccountKind`. An account with a vendor and vendorId takes over a stored account that has the same mask and kind and no vendor, when the two name the same bank or one of them names no bank. |
| `listAccounts(): BankAccount[]` | Every account. |
| `findAccount(id: string): BankAccount` | The account with an id. |
| `accountSummaries(): AccountSummary[]` | Every account with its balance, its number of transactions and the time of its last import: `{ account, balanceCents, transactions, lastImportAt }`. |
| `accountSummary(accountId: string): AccountSummary` | One account with the same three values. It throws `NotFoundError` when no account has the id. |
| `pageAccountSummaries(page?: number): AccountPage` | One page of the accounts, `PAGE_SIZE` (50) at most, in the order of their names. |
| `accountBalance(accountId: string, asOf?: string): number` | The opening balance plus the posted transactions from `openingBalanceOn` through `asOf`. |
| `recordTransactions(accountId: string, rows: NewBankTransaction[]): RecordResult` | Stores rows by `(accountId, vendor, vendorId)` or `(accountId, fingerprint)`, calls the hooks, and holds a new posted row as a possible duplicate when it matches a transaction from another source. CSV import and vendor packages call this function. A `NewBankTransaction` is `{ postedOn, description, amountCents, pending?, raw? }` with either `vendor` and `vendorId` or a `fingerprint`. `amountCents` is below zero for money that left the account. A `RecordResult` is the counts `{ added, changed, unchanged, duplicates, reported }`. |
| `removeTransaction(vendor: string, vendorId: string): number` | Deletes the transaction a vendor removed and returns the number of rows deleted. |
| `listTransactions(filter?: TransactionFilter): BankTransaction[]` | Transactions by account, date range, vendor and pending state, newest first. `vendor: null` gives the rows read from CSV files. |
| `pageTransactions(accountId: string, text?: string, page?: number, period?: TransactionPeriod \| null): TransactionPage` | One page of an account's transactions, newest first. `text` keeps the transactions whose description contains the text. `period` (`{ from, to }`) keeps the posted transactions from the day `from` through the day `to`. |
| `importCsv(accountId: string, file: Uint8Array \| string): CsvImportResult` | Imports a bank's CSV download. Returns `{ layout, rows, added, skipped, duplicates, pending }`: the layout it read, then counts of the file's rows, the rows added, the rows skipped as already imported, the possible duplicates and the pending rows left out. |
| `listPossibleDuplicates(accountId: string): PossibleDuplicate[]` | The held rows that wait for a person. |
| `confirmDuplicate(id: string, decidedByUserId?: string \| null): void` | The held row is the same transaction as the one it matched. The row is not stored as a transaction. |
| `rejectDuplicate(id: string, decidedByUserId?: string \| null): void` | The held row is a different transaction. The row is stored and reported to `onTransaction`. |
| `addStatement(statement: NewStatement): Statement` | Adds or changes the statement for an account and period end. A `NewStatement` is `{ accountId, periodStartsOn, periodEndsOn, endingBalanceCents }`. |
| `listStatements(): StatementSummary[]` | Every statement with its account, the latest period first. |
| `pageStatements(page?: number): StatementPage` | One page of the statements with their accounts, the latest period first. |
| `findStatement(id: string): Statement` | The statement with an id. |
| `reconcile(statementId: string): Reconciliation` | `{ statement, account, bankFeedBalanceCents, feedDifferenceCents, ledgerAccountLabel, ledgerBalanceCents, ledgerDifferenceCents }`: the statement with its ending balance, the bank-feed balance, the ledger balance from the hook and each difference. `ledgerBalanceCents` and `ledgerDifferenceCents` are null for an account with no `ledgerAccountId`. It changes no row. |
| `markReconciled(statementId: string, reconciledByUserId?: string \| null): Statement` | Records the id of the user who reconciled the statement and when. It throws while a difference is not zero. |

`formatMoney(cents, currency?)` in `@elements/bank-feeds/models` writes an
amount in accounting notation in the currency with that ISO 4217 code, and in
US dollars when no code is passed.

`importCsv` reads the column layout from the file:

- The Wells Fargo download with no header row: date, amount, `*`, check
  number, description.
- A file with a header row that names a date, a description and an amount,
  or a debit column and a credit column. A `Status` column that says
  `Pending` marks a row that is not imported.
- A file with no header row whose first row has a date, an amount with a
  decimal point and a text cell.

A CSV row has no id. Its `fingerprint` is made from the date, the amount, the
description and the row's number among the rows of the file with the same
date, amount and description. Two equal charges on one day are two
transactions, and importing the same file twice adds no rows.

## Hooks

The package awaits every hook. A hook whose name starts with `on` is called
inside the same `db.tx()` as the write it reports, so a throw from the hook
rolls back the transaction row too.

| Hook | Type | Called |
|---|---|---|
| `authorize` | `(action: BankFeedsAction) => boolean \| Promise<boolean>` | First, by every page's `load` function and every `@rpc` function. Only `true` allows the action. With no hook every one of them throws `ForbiddenError`. |
| `onTransaction` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | Once for each posted transaction, when it is first stored as posted. A pending transaction is reported when it posts. |
| `onTransactionChanged` | `(transaction: BankTransaction, previous: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a transaction that was already reported changes its date, description or amount. |
| `onTransactionRemoved` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a vendor removes a transaction that was already reported. |
| `ledgerBalance` | `(ledgerAccountId: string, asOf: string) => number \| Promise<number>` | By reconcile, with the account's `ledgerAccountId`. Returns the ledger account's balance in cents after the last transaction dated `asOf`, in the bank's sign: a balance owed on a card is negative. |
| `ledgerAccounts` | `() => { id: string; label: string }[]`, or a promise of it | By the account page and by reconcile. Without it, the account page's settings form and the statement page show the ledger account's id. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | When a person marks a statement reconciled or decides a possible duplicate. The id is stored as `reconciledByUserId` or `decidedByUserId`. |
| `userName` | `(userId: string) => string \| Promise<string>` | By the statement page, with `reconciledByUserId`, to show who reconciled the statement. |

## Pages

| Page folder | Tag | Data type | Route parameter | Links type and members |
|---|---|---|---|---|
| `accounts` | `<Accounts>` | `AccountsData` | none | `AccountsLinks`: `account: (id: string) => string`, `reconcile: string \| null` |
| `account` | `<Account>` | `AccountData` | `:id` | `AccountLinks`: `accounts: string`, `reconcile: string \| null` |
| `reconcile` | `<Reconcile>` | `ReconcileData` | none | `ReconcileLinks`: `accounts: string`, `statement: (id: string) => string` |
| `statement` | `<Statement>` | `StatementData` | `:statementId` | `StatementLinks`: `reconcile: string`, `account: (id: string) => string` |

- The menu entry of the reconcile page in the services scaffold is
  "Reconcile" with the icon `check-circle`. The statement page has no entry.
- The `accounts` and `reconcile` pages draw `data.title` as their `<h1>`, so
  an app that names a page in its menu sets `title` to that name before it
  passes the data to the template.
- Each list is read one page at a time, with the page number in the query:
  `?page=2`, and `?q=rent&page=2` for the transactions of the `account` page.
- An id that no account or statement has is a `NotFoundError`.
- An app can import the templates the pages are built from, from
  `@elements/bank-feeds/templates/<name>`: `account-list`,
  `transaction-list`, `csv-drop`, `duplicate-list`, `statement-list` and
  `reconcile-summary`. `account-list` takes a required `account` attribute
  and `statement-list` a required `statement` attribute, each a function
  `(id: string) => string` that returns the link to the page of the row with
  the id.

## Configuration

`configure(opts?: BankFeedsOptions, hooks?: BankFeedsHooks): void`.
`BankFeedsOptions` has no member, so an app passes `{}`.

## Permissions

| `BankFeedsAction` | Allows | Functions that pass it |
|---|---|---|
| `Read` | Seeing the accounts, their transactions, the statements and a reconciliation. | The `load` function of each of the four pages |
| `Import` | Importing CSV files into an account and deciding a possible duplicate. | `importCsvFiles`, `decideDuplicate` |
| `ManageAccounts` | Adding an account and changing an account's opening balance and ledger account. | `addAccount`, `saveAccountSettings` |
| `Reconcile` | Adding or changing a statement and marking a statement reconciled. | `saveStatement`, `markStatementReconciled` |

The `@rpc` functions are in `src/rpc.ts` and the pages' templates call them.

## Tables

All in the Postgres schema `bankFeeds`. Every table has `id`, `createdAt` and
`updatedAt`. No balance is stored.

| Table | Columns |
|---|---|
| `accounts` | `name`, `institution` (null when not given), `mask` (the last four digits, null when not given), `kind` (`bankFeeds.accountKind`), `currency` (three capitals), `ledgerAccountId` (uuid, null, the app's ledger account, no foreign key), `vendor` and `vendorId` (both null for an account that only takes CSV files), `openingBalanceCents`, `openingBalanceOn` (null). |
| `transactions` | `accountId`, `postedOn`, `description`, `amountCents`, `pending`, `vendor` and `vendorId` (a vendor's transaction), `fingerprint` (a CSV row), `raw` (jsonb, the CSV row or the vendor's object as received), `reportedAt` (null until `onTransaction` ran). |
| `possibleDuplicates` | `accountId`, `transactionId` (the stored transaction it matched), `postedOn`, `description`, `amountCents`, `vendor`, `vendorId`, `fingerprint`, `raw`, `status` (`bankFeeds.duplicateStatus`), `decidedAt` (null while open), `decidedByUserId` (uuid, null, the app's user, no foreign key). |
| `statements` | `accountId`, `periodStartsOn`, `periodEndsOn`, `endingBalanceCents` (the figure printed on the bank's statement), `reconciledAt` (null while open), `reconciledByUserId` (uuid, null, the app's user, no foreign key). |

`amountCents` is signed. A negative amount is money leaving the account, and
a balance owed on a card is negative.

The database refuses:

- A transaction or a possible duplicate with both a `vendorId` and a
  `fingerprint`, or with neither, or with a `vendor` and no `vendorId`.
- A second transaction on one account with the same `vendor` and `vendorId`,
  or the same `fingerprint`. The same holds for possible duplicates, and for
  two accounts with the same `vendor` and `vendorId`.
- A possible duplicate on another account than the transaction it matched.
- A possible duplicate that is `open` with a `decidedAt`, or decided with
  none.
- A statement whose period ends before it starts, and a statement with a
  `reconciledByUserId` and no `reconciledAt`.
- Deleting an account that has transactions, possible duplicates or
  statements.
- An empty `name`, and `''` in a column that is null when empty.

## Enums

Exported from `@elements/bank-feeds` and `@elements/bank-feeds/models`.

| Postgres type | Labels | TypeScript |
|---|---|---|
| `bankFeeds.accountKind` | `checking`, `savings`, `card` | `BankAccountKind.Checking`, `.Savings`, `.Card` |
| `bankFeeds.duplicateStatus` | `open`, `confirmed`, `rejected` | `DuplicateStatus.Open`, `.Confirmed`, `.Rejected` |
