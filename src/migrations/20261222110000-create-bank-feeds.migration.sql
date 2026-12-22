-- create bank feeds
--
-- Bank accounts and their transactions in their own schema.
-- bankFeeds.accounts is one row per bank account. bankFeeds.transactions
-- holds every transaction as it was received, from a CSV file or a vendor
-- such as Plaid. bankFeeds.possibleDuplicates holds rows that matched a
-- transaction from another source, until a person decides.
-- bankFeeds.statements holds the bank's ending balance per period, for
-- reconciling. Money is whole cents.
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
  institution text not null default '',

  -- The last four digits of the account number.
  mask text not null default '',
  kind text not null check (kind in ('checking', 'savings', 'card')),
  currency text not null default 'USD',

  -- The code of the app's ledger account for this bank account. Plain text
  -- the app fills. It is not a foreign key.
  ledgerAccountCode text not null default '',

  -- The vendor that linked the account, such as 'plaid', and the account's
  -- id there. Both are empty for an account that only takes CSV files.
  vendor text not null default '',
  vendorId text not null default '',

  -- The balance at the start of openingBalanceOn, before that day's
  -- transactions. With no date, every stored transaction counts.
  openingBalanceCents bigint not null default 0,
  openingBalanceOn date
);

create unique index if not exists accountsVendor
  on bankFeeds.accounts (vendor, vendorId)
  where vendorId <> '';

create or replace trigger accountsTouchUpdatedAt
  before update on bankFeeds.accounts
  for each row execute function bankFeeds.touchUpdatedAt();

create table if not exists bankFeeds.transactions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  accountId uuid not null references bankFeeds.accounts (id) on delete cascade,
  postedOn date not null,
  description text not null default '',

  -- Signed. Negative is money leaving the account. A purchase on a card
  -- account is negative.
  amountCents bigint not null,
  pending boolean not null default false,

  -- 'csv', 'plaid' or another vendor, and the vendor's stable id for the
  -- transaction. A CSV row has no id, so its sourceId is a fingerprint.
  source text not null,
  sourceId text not null,

  -- The CSV row or the vendor's object, exactly as received.
  raw jsonb not null default '{}'::jsonb,

  -- When onTransaction ran for this row. Null while it is pending.
  reportedAt timestamptz,

  constraint transactionsSource unique (accountId, source, sourceId)
);

create index if not exists transactionsAccountPostedOn
  on bankFeeds.transactions (accountId, postedOn);

create index if not exists transactionsSourceId
  on bankFeeds.transactions (source, sourceId);

create or replace trigger transactionsTouchUpdatedAt
  before update on bankFeeds.transactions
  for each row execute function bankFeeds.touchUpdatedAt();

create table if not exists bankFeeds.possibleDuplicates (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  accountId uuid not null references bankFeeds.accounts (id) on delete cascade,

  -- The stored transaction this row matched on account, date and amount.
  transactionId uuid not null references bankFeeds.transactions (id) on delete cascade,
  postedOn date not null,
  description text not null default '',
  amountCents bigint not null,
  source text not null,
  sourceId text not null,
  raw jsonb not null default '{}'::jsonb,

  -- open: waiting for a person. confirmed: it is the same transaction, and
  -- the row stays out. rejected: it is a different transaction, and the row
  -- was stored in bankFeeds.transactions.
  status text not null default 'open' check (status in ('open', 'confirmed', 'rejected')),
  decidedAt timestamptz,
  decidedBy text not null default '',

  constraint possibleDuplicatesSource unique (accountId, source, sourceId)
);

create index if not exists possibleDuplicatesTransactionId
  on bankFeeds.possibleDuplicates (transactionId);

create or replace trigger possibleDuplicatesTouchUpdatedAt
  before update on bankFeeds.possibleDuplicates
  for each row execute function bankFeeds.touchUpdatedAt();

create table if not exists bankFeeds.statements (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  accountId uuid not null references bankFeeds.accounts (id) on delete cascade,
  periodStart date not null,
  periodEnd date not null,

  -- The ending balance printed on the bank's statement.
  endingBalanceCents bigint not null,
  reconciledAt timestamptz,
  reconciledBy text not null default '',

  constraint statementsPeriod unique (accountId, periodEnd)
);

create or replace trigger statementsTouchUpdatedAt
  before update on bankFeeds.statements
  for each row execute function bankFeeds.touchUpdatedAt();
