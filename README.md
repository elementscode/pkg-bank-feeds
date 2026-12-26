![A bank statement being reconciled: the statement's ending balance against the bank feed and the ledger account, and the transactions in the period.](.github/bank-feeds.png)

# @elements/bank-feeds

Bank accounts, their transactions, CSV import and reconcile. A transaction
comes from a CSV file a person imports or from a vendor package such as
`@elements/bank-feeds-plaid`, and the `onTransaction` hook gives each one to
the app's ledger.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/bank-feeds
```

Or tell your agent to add `@elements/bank-feeds` to your app.

## Integration

### Install

```bash Terminal
elements install @elements/bank-feeds
```

### Config Keys

The package reads no key of `config.jsoc`.

### Setup

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as bankFeeds from "@elements/bank-feeds";
import { BankFeedsAction } from "@elements/bank-feeds/models";

bankFeeds.configure({}, {
  authorize: (action) => {
    switch (action) {
      case BankFeedsAction.Read:
      case BankFeedsAction.Import:
      case BankFeedsAction.ManageAccounts:
      case BankFeedsAction.Reconcile:
        auth.requireRoles(["finance"]);

        return true;

      default:
        return false;
    }
  },
});
```

`authorize` is required. This one needs `@elements/auth`. It allows each
action to a signed-in user who holds the `finance` role, and
`auth.requireRoles` reads the user's roles from the database on every call.

### Routes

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
import "./style.css";
import type { AccountsData } from "@elements/bank-feeds/pages/accounts";
import { Accounts } from "@elements/bank-feeds/pages/accounts/template";

<html lang="en" (data: AccountsData)>
  <head><title>{data.title}</title></head>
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

```css app/pages/bank/accounts/style.css
@import "#app/shared/styles/page.css";
```

The account page is the same three files with `load`, `AccountData` and
`<Account {data} links={{ accounts: "/bank", reconcile: null }} />`.
`reconcile: null` leaves the Reconcile button out. Pages has the reconcile
and statement pages, with the `links` of each.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/bank` | Bank Accounts | `folder` |

An app that routes the reconcile page adds `/bank/reconcile`, Reconcile,
`check-circle`.

### Hooks

With `@elements/accounting-ledger` installed, `onTransaction` stores each
posted bank transaction in the ledger as an import. The app adds
`onTransaction: importBankTransaction` to the `configure` call.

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

A person chooses the ledger account of a bank account on the account page.
The `ledgerAccounts` hook gives that form its select: it returns
`{ id, label }` for each account of `ledger.listAccounts()`. The other
optional hooks are in Hooks. `elements scaffold show services` describes an
app with `@elements/bank-feeds`.

## Exports

Each function has the `@server` build tag and is imported from
`@elements/bank-feeds`. The `@rpc` functions are under Permissions. A day is
text such as `"2026-12-14"`. A `BankAccount`, a `BankTransaction` and a
`Statement` have `id` and the columns of their table.

| Function | Result | Access |
|---|---|---|
| `upsertAccount(account: NewBankAccount): BankAccount` | Adds an account or changes the stored one. A `NewBankAccount` is `{ name, kind, institution?, mask?, currency?, ledgerAccountId?, openingBalanceCents?, openingBalanceOn?, id?, vendor?, vendorId? }`, with `kind` a `BankAccountKind`. An account with a `vendor` and `vendorId` takes over a stored account with the same mask and kind and no vendor, when the two name the same bank or one names no bank. | the caller authorizes |
| `listAccounts(): BankAccount[]` | Every account. | the caller authorizes |
| `findAccount(id): BankAccount` | The account with an id. | the caller authorizes |
| `accountSummaries(): AccountSummary[]` | Every account as `{ account, balanceCents, transactions, lastImportAt }`. | the caller authorizes |
| `accountSummary(accountId): AccountSummary` | One account. Throws `NotFoundError` for an unknown id. | the caller authorizes |
| `pageAccountSummaries(page?): AccountPage` | `PAGE_SIZE` (50) accounts in name order. | the caller authorizes |
| `accountBalance(accountId, asOf?): number` | The opening balance plus the posted transactions from `openingBalanceOn` through `asOf`. No balance is stored. | the caller authorizes |
| `recordTransactions(accountId, rows: NewBankTransaction[]): RecordResult` | Stores rows by `(accountId, vendor, vendorId)` or `(accountId, fingerprint)`, calls the hooks, and holds a new posted row as a possible duplicate when it matches a transaction from another source. A `NewBankTransaction` is `{ postedOn, description, amountCents, pending?, raw? }` with either `vendor` and `vendorId` or a `fingerprint`. Returns the counts `{ added, changed, unchanged, duplicates, reported }`. | the caller authorizes |
| `removeTransaction(vendor, vendorId): number` | Deletes the transaction a vendor removed. Returns the number of rows deleted. | the caller authorizes |
| `listTransactions(filter?: TransactionFilter): BankTransaction[]` | Transactions by account, date range, vendor and pending state, newest first. `vendor: null` keeps the rows read from CSV files. | the caller authorizes |
| `pageTransactions(accountId, text?, page?, period?): TransactionPage` | One page of an account's transactions, newest first. `text` matches the description. `period` is `{ from, to }` or null. | the caller authorizes |
| `importCsv(accountId, file: Uint8Array \| string): CsvImportResult` | Imports a bank's CSV download. Returns the `layout` it read and the counts `{ rows, added, skipped, duplicates, pending }`. Importing the same file twice adds no rows. | the caller authorizes |
| `listPossibleDuplicates(accountId): PossibleDuplicate[]` | The held rows that wait for a person. | the caller authorizes |
| `confirmDuplicate(id, decidedByUserId?): void` | The held row is the transaction it matched, and is not stored. | the caller authorizes |
| `rejectDuplicate(id, decidedByUserId?): void` | The held row is a different transaction. It is stored and reported to `onTransaction`. | the caller authorizes |
| `addStatement(statement: NewStatement): Statement` | Adds or changes the statement of an account and period end. A `NewStatement` is `{ accountId, periodStartsOn, periodEndsOn, endingBalanceCents }`. | the caller authorizes |
| `listStatements(): StatementSummary[]` | Every statement with its account, the latest period first. | the caller authorizes |
| `pageStatements(page?): StatementPage` | One page of the same list. | the caller authorizes |
| `findStatement(id): Statement` | The statement with an id. | the caller authorizes |
| `reconcile(statementId): Reconciliation` | `{ statement, account, bankFeedBalanceCents, feedDifferenceCents, ledgerAccountLabel, ledgerBalanceCents, ledgerDifferenceCents }`. The two ledger values are null for an account with no `ledgerAccountId`. Changes no row. | the caller authorizes |
| `markReconciled(statementId, reconciledByUserId?): Statement` | Records who reconciled the statement and when. Throws while a difference is not zero. | the caller authorizes |

`amountCents` is signed: money that left the account is below zero, and a
balance owed on a card is negative. `formatMoney(cents, currency?)` of
`@elements/bank-feeds/models` writes an amount in accounting notation, in US
dollars when no ISO 4217 code is passed.

A CSV file is at most 5 MB. An amount has a `.` before the cents and may
have a `$`, a comma between groups of three digits, and a `-` or parentheses
for a negative amount: `1,234.56`, `-8.40`, `(8.40)`. A file with any other
text in an amount cell, such as `1.234,56`, is refused with the row.
`importCsv` reads three layouts:

- The Wells Fargo download with no header row: date, amount, `*`, check
  number, description.
- A header row that names a date, a description and an amount, or a debit
  and a credit column. A `Status` column that says `Pending` marks a row
  that is not imported.
- No header row, and a first row with a date, an amount with a decimal point
  and a text cell.

## Hooks

The package awaits every hook. A hook whose name starts with `on` is called
in the same `db.tx()` as the write it reports, so a throw from the hook
rolls back the bank transaction too.

| Hook | Type | Called |
|---|---|---|
| `authorize` | `(action: BankFeedsAction) => boolean \| Promise<boolean>` | By every page's `load` and every `@rpc` function. Only `true` allows the action. With no hook each throws `ForbiddenError`. With nobody signed in each throws `AuthError` (401) and the hook is not called. |
| `onTransaction` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | Once for each transaction, when it is first stored as posted. |
| `onTransactionChanged` | `(transaction: BankTransaction, previous: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a reported transaction changes its date, description or amount. |
| `onTransactionRemoved` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a vendor removes a reported transaction. |
| `ledgerBalance` | `(ledgerAccountId: string, asOf: string) => number \| Promise<number>` | By reconcile. Returns the ledger account's balance in cents after the last transaction dated `asOf`, in the bank's sign. |
| `ledgerAccounts` | `() => { id: string; label: string }[]`, or a promise of it | By the account page and by reconcile. Pass it to let a person link a bank account to a ledger account: the settings form saves only a ledger account the hook lists, and any other id throws `ForbiddenError`. Without it the form shows the ledger account's id and sets none. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | When a person reconciles a statement or decides a possible duplicate. With `@elements/auth`: `() => auth.currentUser()?.id ?? null`. |
| `userName` | `(userId: string) => string \| Promise<string>` | By the statement page, to show who reconciled the statement. |

## Pages

Each page's `index.ts` exports `load` (default), the data type and the
`links` type. Its `/template` exports the tag, which takes `data` and
`links`.

| Import | Tag | Data | Route | `links` |
|---|---|---|---|---|
| `@elements/bank-feeds/pages/accounts` | `<Accounts>` | `AccountsData` | `/bank` | `account: (id: string) => string`, `reconcile: string \| null` |
| `@elements/bank-feeds/pages/account` | `<Account>` | `AccountData` | `/bank/accounts/:id` | `accounts: string`, `reconcile: string \| null` |
| `@elements/bank-feeds/pages/reconcile` | `<Reconcile>` | `ReconcileData` | `/bank/reconcile` | `accounts: string`, `statement: (id: string) => string` |
| `@elements/bank-feeds/pages/statement` | `<Statement>` | `StatementData` | `/bank/reconcile/:statementId` | `reconcile: string`, `account: (id: string) => string` |

- The segment names `:id` and `:statementId` are required, and each id is a
  UUID. An unknown id is a `NotFoundError`.
- A list reads the `page` query, and the account page also reads `q`.
- `@elements/bank-feeds/templates/<name>` exports the parts of the pages:
  `account-list`, `transaction-list`, `csv-drop`, `duplicate-list`,
  `statement-list` and `reconcile-summary`. `account-list` takes a required
  `account` attribute and `statement-list` a required `statement` attribute,
  each a function `(id: string) => string` that returns a link.

## Configuration

`configure(opts?: BankFeedsOptions, hooks?: BankFeedsHooks): void`.
`BankFeedsOptions` has no member, so an app passes `{}`.

## Permissions

| `BankFeedsAction` | Asked by |
|---|---|
| `Read` | The `load` of each page, and each `@rpc` function below with its own action, because each returns its page's data |
| `Import` | `importCsvFiles`, `decideDuplicate` |
| `ManageAccounts` | `addAccount`, `saveAccountSettings` (the opening balance and the ledger account) |
| `Reconcile` | `saveStatement`, `markStatementReconciled` |

## Tables

Schema `bankFeeds`. Every table also has `id`, `createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `accounts` | `name`, `institution`, `mask` (the last four digits), `kind` (`accountKind`), `currency`, `ledgerAccountId` (the app's ledger account, no foreign key), `vendor`, `vendorId`, `openingBalanceCents`, `openingBalanceOn` |
| `transactions` | `accountId`, `postedOn`, `description`, `amountCents`, `pending`, `vendor`, `vendorId`, `fingerprint` (a CSV row), `raw` (jsonb, the row as received), `reportedAt` (null until `onTransaction` ran) |
| `possibleDuplicates` | `accountId`, `transactionId` (the transaction it matched), `postedOn`, `description`, `amountCents`, `vendor`, `vendorId`, `fingerprint`, `raw`, `status` (`duplicateStatus`), `decidedAt`, `decidedByUserId` (no foreign key) |
| `statements` | `accountId`, `periodStartsOn`, `periodEndsOn`, `endingBalanceCents`, `reconciledAt`, `reconciledByUserId` (no foreign key) |

- A transaction has either a `vendor` and `vendorId` or a `fingerprint`, and
  each is unique on its account. A `vendor` and `vendorId` name one account.
- An account with transactions, possible duplicates or statements cannot be
  deleted.
- A column that can be empty holds null, never `''`.

## Values

| Column | TypeScript enum | Values |
|---|---|---|
| `accounts.kind` | `BankAccountKind` | `checking`, `savings`, `card` |
| `possibleDuplicates.status` | `DuplicateStatus` | `open`, `confirmed`, `rejected` |
