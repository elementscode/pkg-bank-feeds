-- create bank feeds
--
-- Bank accounts and their transactions in their own schema.
-- bankFeeds.accounts is one row per bank account. bankFeeds.transactions
-- holds every transaction as it was received, from a CSV file or a vendor
-- that links the bank. bankFeeds.possibleDuplicates holds rows that matched a
-- transaction from another source, until a person decides.
-- bankFeeds.statements holds the bank's ending balance per period, for
-- reconciling. Money is whole cents. A column that ends in On is a calendar
-- day, and a column that ends in At is an instant. No balance is stored: a
-- balance is the opening balance plus a sum over the transactions.
--
-- Every statement can run twice without error, and names only the
-- bankFeeds schema.

create schema if not exists bankFeeds;

create or replace function bankFeeds.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists bankFeeds.accounts (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  name text not null,

  -- The bank's name. Null when it was not given. It is kept here and nowhere
  -- else, because an account that only takes CSV files has a bank and no
  -- vendor link.
  institution text,

  -- The last four digits of the account number. Null when not given.
  mask text,

  -- What the account is. The list is the values of BankAccountKind in
  -- src/models.ts.
  kind text not null constraint accountsKindCheck check (
    kind in ('checking', 'savings', 'card')
  ),

  -- The ISO 4217 code, in capitals.
  currency text not null default 'USD',

  -- The id of the app's ledger account for this bank account, a row of
  -- ledger.accounts. The ledger is another package, so this is a plain id
  -- the app fills and not a foreign key. Null while no ledger account is set.
  ledgerAccountId uuid,

  -- The name of the vendor that linked the account, and the account's
  -- id there. Both are null for an account that only takes CSV files.
  vendor text,
  vendorId text,

  -- The balance at the start of openingBalanceOn, before that day's
  -- transactions. With no date, every stored transaction counts.
  openingBalanceCents bigint not null default 0,
  openingBalanceOn date,

  constraint accountsNameGiven check (name <> ''),
  constraint accountsInstitutionGiven check (institution <> ''),
  constraint accountsMaskGiven check (mask <> ''),
  constraint accountsCurrencyCode check (currency = upper(currency) and length(currency) = 3),
  constraint accountsVendorPair check ((vendor is null) = (vendorId is null)),
  constraint accountsVendorGiven check (vendor <> '' and vendorId <> '')
);

create unique index if not exists accountsVendor
  on bankFeeds.accounts (vendor, vendorId)
  where vendorId is not null;

create index if not exists accountsName
  on bankFeeds.accounts (name, mask);

create index if not exists accountsMaskKind
  on bankFeeds.accounts (mask, kind)
  where vendorId is null;

create or replace trigger accountsTouchUpdatedAt
  before update on bankFeeds.accounts
  for each row execute function bankFeeds.touchUpdatedAt();

create table if not exists bankFeeds.transactions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- A transaction is a record of the account, so an account with
  -- transactions cannot be deleted.
  accountId uuid not null references bankFeeds.accounts (id) on delete restrict,
  postedOn date not null,
  description text not null,

  -- Signed. Negative is money leaving the account. A purchase on a card
  -- account is negative.
  amountCents bigint not null,
  pending boolean not null default false,

  -- The name of the vendor the transaction came from, and the vendor's
  -- stable id for it. Both are null for a row read from a CSV file.
  vendor text,
  vendorId text,

  -- A CSV row has no id. Its fingerprint is made from its day, amount and
  -- description and its place among the equal rows of the file, so the same
  -- file read again gives the same value. Null for a vendor's transaction.
  fingerprint text,

  -- The CSV row or the vendor's object, exactly as received. It is an
  -- archive: no query reads a field of it, and everything the package uses
  -- is in the columns above.
  raw jsonb not null default '{}'::jsonb,

  -- When onTransaction ran for this row. Null while it is pending.
  reportedAt timestamptz,

  constraint transactionsVendorPair check ((vendor is null) = (vendorId is null)),
  constraint transactionsVendorGiven check (vendor <> '' and vendorId <> ''),
  constraint transactionsFingerprintGiven check (fingerprint <> ''),

  -- A row came from a vendor or from a file, never both and never neither.
  constraint transactionsOneOrigin check ((vendorId is null) <> (fingerprint is null)),

  -- The key a possible duplicate's foreign key names, so the held row and
  -- the transaction it matched are always on the same account.
  constraint transactionsIdAccount unique (id, accountId)
);

create unique index if not exists transactionsVendor
  on bankFeeds.transactions (accountId, vendor, vendorId)
  where vendorId is not null;

create unique index if not exists transactionsFingerprint
  on bankFeeds.transactions (accountId, fingerprint)
  where fingerprint is not null;

create index if not exists transactionsAccountPostedOn
  on bankFeeds.transactions (accountId, postedOn);

create index if not exists transactionsPostedOn
  on bankFeeds.transactions (postedOn);

create index if not exists transactionsVendorId
  on bankFeeds.transactions (vendor, vendorId)
  where vendorId is not null;

create or replace trigger transactionsTouchUpdatedAt
  before update on bankFeeds.transactions
  for each row execute function bankFeeds.touchUpdatedAt();

create table if not exists bankFeeds.possibleDuplicates (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  accountId uuid not null references bankFeeds.accounts (id) on delete restrict,

  -- The stored transaction this row matched on account, date and amount.
  -- A held row exists only beside its match, so it goes when the match goes.
  transactionId uuid not null,

  -- The incoming row that was not stored. These are its own values, not
  -- copies of the matched transaction's.
  postedOn date not null,
  description text not null,
  amountCents bigint not null,
  vendor text,
  vendorId text,
  fingerprint text,

  -- The CSV row or the vendor's object, exactly as received. An archive.
  raw jsonb not null default '{}'::jsonb,

  -- open: waiting for a person. confirmed: it is the same transaction, and
  -- the row stays out. rejected: it is a different transaction, and the row
  -- was stored in bankFeeds.transactions. The list is the values of
  -- DuplicateStatus in src/models.ts.
  status text not null default 'open' constraint possibleDuplicatesStatusCheck check (
    status in ('open', 'confirmed', 'rejected')
  ),
  decidedAt timestamptz,

  -- The id of the app's user who decided. A plain id the app fills, not a
  -- foreign key, because the users are in another package. Null when the
  -- decision was recorded with no user.
  decidedByUserId uuid,

  constraint possibleDuplicatesTransactionAccount
    foreign key (transactionId, accountId)
    references bankFeeds.transactions (id, accountId)
    on delete cascade,
  constraint possibleDuplicatesVendorPair check ((vendor is null) = (vendorId is null)),
  constraint possibleDuplicatesVendorGiven check (vendor <> '' and vendorId <> ''),
  constraint possibleDuplicatesFingerprintGiven check (fingerprint <> ''),
  constraint possibleDuplicatesOneOrigin check ((vendorId is null) <> (fingerprint is null)),

  -- An open row has no decision, and a decided row has its time.
  constraint possibleDuplicatesDecided check ((status = 'open') = (decidedAt is null)),
  constraint possibleDuplicatesDecidedBy check (decidedByUserId is null or decidedAt is not null)
);

create unique index if not exists possibleDuplicatesVendor
  on bankFeeds.possibleDuplicates (accountId, vendor, vendorId)
  where vendorId is not null;

create unique index if not exists possibleDuplicatesFingerprint
  on bankFeeds.possibleDuplicates (accountId, fingerprint)
  where fingerprint is not null;

create index if not exists possibleDuplicatesTransaction
  on bankFeeds.possibleDuplicates (transactionId, accountId);

create index if not exists possibleDuplicatesAccountStatus
  on bankFeeds.possibleDuplicates (accountId, status);

create index if not exists possibleDuplicatesVendorId
  on bankFeeds.possibleDuplicates (vendor, vendorId)
  where vendorId is not null;

create or replace trigger possibleDuplicatesTouchUpdatedAt
  before update on bankFeeds.possibleDuplicates
  for each row execute function bankFeeds.touchUpdatedAt();

create table if not exists bankFeeds.statements (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  accountId uuid not null references bankFeeds.accounts (id) on delete restrict,
  periodStartsOn date not null,
  periodEndsOn date not null,

  -- The ending balance printed on the bank's statement. It is a fact of
  -- the document, not a sum the package computes.
  endingBalanceCents bigint not null,

  -- When a person marked the statement reconciled. Null while it is open.
  reconciledAt timestamptz,

  -- The id of the app's user who marked it. A plain id the app fills, not
  -- a foreign key, because the users are in another package.
  reconciledByUserId uuid,

  constraint statementsPeriod unique (accountId, periodEndsOn),
  constraint statementsPeriodOrder check (periodStartsOn <= periodEndsOn),
  constraint statementsReconciledBy check (reconciledByUserId is null or reconciledAt is not null)
);

create index if not exists statementsPeriodEndsOn
  on bankFeeds.statements (periodEndsOn);

create or replace trigger statementsTouchUpdatedAt
  before update on bankFeeds.statements
  for each row execute function bankFeeds.touchUpdatedAt();
