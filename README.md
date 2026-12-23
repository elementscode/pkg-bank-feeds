# @elements/bank-feeds

Bank accounts, their transactions, CSV import and reconcile for an Elements
app. A vendor package such as `@elements/bank-feeds-plaid` writes transactions
through the functions this package exports. The package does not import a
ledger. The app passes hooks that post each transaction to its ledger.

## Tables

All in the Postgres schema `bankFeeds`, made by one migration. Every table
has `id`, `createdAt` and `updatedAt`. Money is an integer number of cents in
`bigint`. A column that ends in `On` is a calendar day, and a column that ends
in `At` is an instant. A column that can be empty is null when it is empty,
never `''`. No balance is stored.

| Table | Columns |
|---|---|
| `accounts` | `name`, `institution` (null when not given), `mask` (the last four digits, null when not given), `kind` (`bankFeeds.accountKind`), `currency` (three capitals), `ledgerAccountId` (uuid, null), `vendor` and `vendorId` (both null for an account that only takes CSV files), `openingBalanceCents`, `openingBalanceOn` (null). |
| `transactions` | `accountId`, `postedOn`, `description`, `amountCents`, `pending`, `vendor` and `vendorId` (a vendor's transaction), `fingerprint` (a CSV row), `raw` (jsonb), `reportedAt` (null until `onTransaction` ran). |
| `possibleDuplicates` | `accountId`, `transactionId` (the stored transaction it matched), `postedOn`, `description`, `amountCents`, `vendor`, `vendorId`, `fingerprint`, `raw`, `status` (`bankFeeds.duplicateStatus`), `decidedAt` (null while open), `decidedByUserId` (uuid, null). |
| `statements` | `accountId`, `periodStartsOn`, `periodEndsOn`, `endingBalanceCents` (the figure printed on the bank's statement), `reconciledAt` (null while open), `reconciledByUserId` (uuid, null). |

`amountCents` is signed. A negative amount is money leaving the account. A
purchase on a card account is negative, and a balance owed on a card is
negative.

`raw` is the CSV row or the vendor's object exactly as received. It is an
archive: no query reads a field of it.

Enum types, each with a TypeScript `enum` of the same labels exported from
`@elements/bank-feeds` and `@elements/bank-feeds/models`:

| Postgres type | Labels | TypeScript |
|---|---|---|
| `bankFeeds.accountKind` | `checking`, `savings`, `card` | `BankAccountKind.Checking`, `.Savings`, `.Card` |
| `bankFeeds.duplicateStatus` | `open`, `confirmed`, `rejected` | `DuplicateStatus.Open`, `.Confirmed`, `.Rejected` |

References to another package's rows are plain `uuid` columns with no
foreign key, which the app fills:

| Column | Points at |
|---|---|
| `accounts.ledgerAccountId` | The app's ledger account, such as a row of `ledger.accounts`. |
| `statements.reconciledByUserId`, `possibleDuplicates.decidedByUserId` | The app's user, such as a row of `identity.users`. |

What the database refuses:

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
  statements. Deleting a transaction deletes the possible duplicates that
  matched it.
- An empty `name`, and `''` in a column that is null when empty.

## Configure

```ts
configure(opts?: BankFeedsOptions, hooks?: BankFeedsHooks): void
```

Options, from the app's `config.jsoc`:

| Option | Type | Default | Meaning |
|---|---|---|---|
| `path` | `string` | `"/bank"` | The path the app routes the accounts page at. Links in the pages start with it. |

Hooks. A hook whose name starts with `on` is called inside the same
`db.tx()` as the write it reports, so a throw from the hook rolls back the
transaction row too.

| Hook | Type | Called |
|---|---|---|
| `onTransaction` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | Once for each posted transaction, when it is first stored as posted. A pending transaction is reported when it posts. |
| `onTransactionChanged` | `(transaction: BankTransaction, previous: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a transaction that was already reported changes its date, description or amount. |
| `onTransactionRemoved` | `(transaction: BankTransaction, account: BankAccount) => void \| Promise<void>` | When a vendor removes a transaction that was already reported. |
| `ledgerBalance` | `(ledgerAccountId: string, asOf: string) => number \| Promise<number>` | By reconcile, with the account's `ledgerAccountId`. Returns the ledger account's balance in cents after the last transaction dated `asOf`, in the bank's sign: a balance owed on a card is negative. |
| `ledgerAccounts` | `() => { id: string; label: string }[]`, or a promise of it | By the account page and by reconcile. With it, the account page's settings form shows a select of the labels, and the statement page names the ledger account by its label. Without it, both show the ledger account's id. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | When a person marks a statement reconciled or decides a possible duplicate. The id is stored as `reconciledByUserId` or `decidedByUserId`. |
| `userName` | `(userId: string) => string \| Promise<string>` | By the statement page, with `reconciledByUserId`, to show who reconciled the statement. |
| `authorize` | `(action: BankFeedsAction) => boolean \| Promise<boolean>` | First, by every page's `load` function and every `@rpc` function, with the action that function performs. It returns `true` to allow. A hook that returns `false`, returns nothing or throws refuses. With no `authorize` hook every `load` function and every `@rpc` function throws `ForbiddenError`. |

The package waits for every hook, so a hook can be `async` and read the app's
database. `authorize` in `src/configure.ts` carries the build tag
`@redirect to=authorizeAsync`, and the build awaits `authorizeAsync` at each
call. `authorizeAsync` throws `ForbiddenError` unless the hook's answer is
`true`. Each other hook is called the same way, through a function in
`src/configure.ts` with a `@redirect` build tag.

## Actions

`BankFeedsAction` is an enum exported from `@elements/bank-feeds` and
`@elements/bank-feeds/models`. Each page's `load` function and each `@rpc`
function passes one member to the `authorize` hook before it reads or writes.

| Member | Allows | Functions that pass it |
|---|---|---|
| `BankFeedsAction.Read` | Seeing the accounts, their transactions, the statements and a reconciliation. | The `load` function of the `accounts`, `account`, `reconcile` and `statement` pages |
| `BankFeedsAction.Import` | Importing CSV files into an account and deciding a possible duplicate. | `importCsvFiles`, `decideDuplicate` |
| `BankFeedsAction.ManageAccounts` | Adding an account and changing an account's opening balance and ledger account. | `addAccount`, `saveAccountSettings` |
| `BankFeedsAction.Reconcile` | Adding or changing a statement and marking a statement reconciled. | `saveStatement`, `markStatementReconciled` |

The `@rpc` functions are in `src/rpc.ts` and the pages' templates call them. An `@rpc`
function returns the data of the page the person is on after its write, and
it calls `authorize` once, with its own action.

## Functions

All carry the `@server` build tag and are exported from `@elements/bank-feeds`.

| Function | Does |
|---|---|
| `upsertAccount(account: NewBankAccount): BankAccount` | Adds an account or changes the stored one. An account with a vendor and vendorId takes over a stored account that has the same mask and kind and no vendor, when the two name the same bank or one of them names no bank. The bank's name is compared without case. |
| `listAccounts(): BankAccount[]` | Every account. |
| `findAccount(id: string): BankAccount` | The account with an id. |
| `accountSummaries(): AccountSummary[]` | Every account with its balance, its number of transactions and the time of its last import. |
| `accountSummary(accountId: string): AccountSummary` | One account with the same three values. It throws `NotFoundError` when no account has the id. |
| `pageAccountSummaries(page?: number): AccountPage` | One page of the accounts, `PAGE_SIZE` (50) at most, in the order of their names, with `total`, `page` and `pageSize`. |
| `accountBalance(accountId: string, asOf?: string): number` | The opening balance plus the posted transactions from `openingBalanceOn` through `asOf`. |
| `recordTransactions(accountId: string, rows: NewBankTransaction[]): RecordResult` | Stores rows by `(accountId, vendor, vendorId)` or `(accountId, fingerprint)`, calls the hooks, and holds a new posted row as a possible duplicate when it matches a transaction from another source. CSV import and vendor packages call this function. |
| `removeTransaction(vendor: string, vendorId: string): number` | Deletes the transaction a vendor removed and returns the number of rows deleted. |
| `listTransactions(filter?: TransactionFilter): BankTransaction[]` | Transactions by account, date range, vendor and pending state, newest first. `vendor: null` gives the rows read from CSV files. |
| `pageTransactions(accountId: string, text?: string, page?: number, period?: TransactionPeriod \| null): TransactionPage` | One page of an account's transactions, `PAGE_SIZE` (50) at most, newest first, in the order of `listTransactions`. `text` keeps the transactions whose description contains the text. `period` (`{ from, to }`) keeps the posted transactions from the day `from` through the day `to`. The result has the transactions, `total` (the count of every transaction that matches), `page`, `pages` and `pageSize`. The account page reads `q` and `page` from its query, and the statement page passes the statement's period. |
| `importCsv(accountId: string, file: Uint8Array \| string): CsvImportResult` | Imports a bank's CSV download. Returns the rows added, the rows skipped as already imported, and the possible duplicates. |
| `listPossibleDuplicates(accountId: string): PossibleDuplicate[]` | The held rows that wait for a person. |
| `confirmDuplicate(id: string, decidedByUserId?: string \| null): void` | The held row is the same transaction as the one it matched. The row is not stored as a transaction. |
| `rejectDuplicate(id: string, decidedByUserId?: string \| null): void` | The held row is a different transaction. The row is stored and reported to `onTransaction`. |
| `addStatement(statement: NewStatement): Statement` | Adds or changes the statement for an account and period end. |
| `listStatements(): StatementSummary[]` | Every statement with its account, the latest period first. |
| `pageStatements(page?: number): StatementPage` | One page of the statements with their accounts, `PAGE_SIZE` (50) at most, the latest period first, with `total`, `page` and `pageSize`. |
| `findStatement(id: string): Statement` | The statement with an id. |
| `reconcile(statementId: string): Reconciliation` | The statement's ending balance, the bank-feed balance, the ledger balance from the hook and each difference. `pageTransactions` with the statement's period reads the transactions in the period. |
| `markReconciled(statementId: string, reconciledByUserId?: string \| null): Statement` | Records the id of the user who reconciled the statement and when. It throws while a difference is not zero. It locks the statement's row in one `db.tx()` while it compares the balances. |

`formatMoney(cents, currency?)` in `@elements/bank-feeds/models` writes an
amount in accounting notation in the currency with that ISO 4217 code, and in
US dollars when no code is passed. Every page passes the account's `currency`.

## CSV import

`importCsv` reads the column layout from the file:

- The Wells Fargo download with no header row: date, amount, `*`, check
  number, description.
- A file with a header row that names a date, a description and an amount,
  or a debit column and a credit column. A `Status` column that says
  `Pending` marks a row that is not imported.
- A file with no header row whose first row has a date, an amount with a
  decimal point and a text cell.

A CSV row has no id. Its `fingerprint` is made from the date, the
amount, the description and the row's number among the rows of the file with
the same date, amount and description. Two equal charges on one day are two
transactions, and importing the same file twice adds no rows.

## Pages

The package has no `<html>` page and no router. Each page is a folder under
`src/pages` with two files. `index.ts` exports the page's data type and a
default `load(req, res)` function, which returns that data. `template.ehtml`
exports one template that takes the data in its `data` attribute and draws
the content of the page. The app routes each page in its own `index.ts` and
draws the template inside its own layout.

| Page folder | Tag | Data type | Path an app routes it at | `load` checks |
|---|---|---|---|---|
| `accounts` | `<Accounts>` | `AccountsData` | `/bank` | `authorize(BankFeedsAction.Read)` |
| `account` | `<Account>` | `AccountData` | `/bank/accounts/:id` | `authorize(BankFeedsAction.Read)`, and that an account has the id in `req.params.id` |
| `reconcile` | `<Reconcile>` | `ReconcileData` | `/bank/reconcile` | `authorize(BankFeedsAction.Read)` |
| `statement` | `<Statement>` | `StatementData` | `/bank/reconcile/:statementId` | `authorize(BankFeedsAction.Read)`, and that a statement has the id in `req.params.statementId` |

The links in the pages are `path`, `path` + `/accounts/:id`, `path` +
`/reconcile` and `path` + `/reconcile/:statementId`, so the app routes the
four pages at those paths. Every data type has a `title` and the `path`
option. The `accounts` and `reconcile` pages draw `title` as their `<h1>`, so
an app that names a page in its menu sets `title` to that name before it
passes the data to the template. The `account` page's `<h1>` is the account's
name and the `statement` page's `<h1>` is the statement's period.

Each list is read one page at a time, with the page number in the query:
`?page=2` on the `accounts` and `reconcile` pages, `?q=rent&page=2` for the
transactions of the `account` page, and `?page=2` for the transactions in the
period on the `statement` page. An account id that no account has is a
`NotFoundError`, which the app answers with a 404.

The pages are drawn with the page templates of `@elements/ui`: `PageHeader`,
`TableFrame`, `ToolbarForm`, `FormSection` and `DetailList`. The package has
no stylesheet.

The app imports `load` and the data type from
`@elements/bank-feeds/pages/<folder>` and the template from
`@elements/bank-feeds/pages/<folder>/template`:

```ts
// app/pages/bank/account/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/bank-feeds/pages/account";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    data: load(req, res),
  });
}
```

```ehtml
// app/pages/bank/account/template.ehtml
import type { AccountData } from "@elements/bank-feeds/pages/account";
import { Account } from "@elements/bank-feeds/pages/account/template";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" (
  data: AccountData,
)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <SiteLayout>
      <Account {data} />
    </SiteLayout>
  </body>
</html>
```

`SiteLayout` is the app's own layout template.

The pages are built from these templates, which an app can import on their
own from `@elements/bank-feeds/templates/<name>`: `account-list`,
`transaction-list`, `csv-drop` (the drop area for CSV files),
`duplicate-list`, `statement-list` and `reconcile-summary`.

## The app's index.ts

The `configure` call goes in the app's `setup/packages.ts`, which every process runs: the web server, the job
worker and tests. The routes go in `index.ts`.

```ts
import * as bankFeeds from "@elements/bank-feeds";
import bankAccounts from "#app/pages/bank/accounts";
import bankAccount from "#app/pages/bank/account";
import bankReconcile from "#app/pages/bank/reconcile";
import bankStatement from "#app/pages/bank/statement";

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

    return true;
  },
  onTransaction: (transaction, account) => importToLedger(transaction, account),
  onTransactionChanged: (transaction, previous, account) => changeInLedger(transaction, previous, account),
  ledgerBalance: (ledgerAccountId, asOf) => ledgerBalanceCents(ledgerAccountId, asOf),
  ledgerAccounts: () => cashAndCardAccounts(),
  currentUserId: () => currentUser().id,
  userName: (userId) => findUser(userId).name,
});

app.route("/bank", bankAccounts);
app.route("/bank/accounts/:id", bankAccount);
app.route("/bank/reconcile", bankReconcile);
app.route("/bank/reconcile/:statementId", bankStatement);
```

`requireUser`, `requireRole`, `importToLedger`, `changeInLedger`, `ledgerBalanceCents`,
`cashAndCardAccounts`, `currentUser` and `findUser` are the app's own functions, and the four `#app/pages/bank` routes
are the app's files shown under Pages. The hook returns `true` after its role check,
because any other answer refuses. A hook that takes no argument, calls `requireUser()` and returns `true`
decides every action the same way.
