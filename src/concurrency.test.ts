/** @test tx=false */

import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { BankAccountKind, NewBankTransaction, RecordResult } from "./models";
import { recordTransactions, upsertAccount } from "./services";

/*
 * Tests with real commits on separate database connections. This file's
 * tests are not wrapped in a transaction: each `db.tx()` of
 * recordTransactions checks out its own connection and commits, so two
 * imports running at once are two sessions racing, as two requests are.
 *
 * The account's name starts with "race-", which no other test file uses, so
 * cleanUp deletes exactly what this file committed.
 */
const RACERS = 8;

const ROWS: NewBankTransaction[] = Array.from({ length: 6 }, (unused, at) => {
  return {
    postedOn: `2039-01-${String(10 + at)}`,
    description: `RACE ROW ${at}`,
    amountCents: -1000 - at,
    fingerprint: `race|${at}`,
  };
});

function cleanUp(): void {
  db.query`
    delete from bankFeeds.possibleDuplicates
    where accountId in (
      select id
      from bankFeeds.accounts
      where name like 'race-%'
    )
  `;

  db.query`
    delete from bankFeeds.transactions
    where accountId in (
      select id
      from bankFeeds.accounts
      where name like 'race-%'
    )
  `;

  db.query`
    delete from bankFeeds.accounts
    where name like 'race-%'
  `;
}

/* How many transactions this file's accounts hold. */
function storedRows(): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from bankFeeds.transactions t
    join bankFeeds.accounts a on a.id = t.accountId
    where a.name like 'race-%'
  `.firstOrThrow().count;
}

/* What one import did: its result, or the message of what it threw. */
async function outcomeOf(call: () => RecordResult | Promise<RecordResult>): Promise<{ result?: RecordResult; error: string }> {
  try {
    return { result: await call(), error: "" };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

test("bank feeds concurrency", () => {
  test("imports of the same rows in opposite orders, for one account at once, store each row once", async () => {
    cleanUp();
    configure({}, {});

    const account = upsertAccount({ name: "race-checking", kind: BankAccountKind.Checking });
    const backward = [...ROWS].reverse();

    // Each import stores every row in one database transaction. Without a
    // lock on the account, each finds no row stored: in the same order the
    // second is refused by the unique index, and in opposite orders each
    // waits for a row the other holds and Postgres stops one of them.
    const outcomes = await Promise.all(Array.from({ length: RACERS }, (unused, at) => {
      return outcomeOf(() => recordTransactions(account.id, at % 2 === 0 ? ROWS : backward));
    }));

    equal(outcomes.map((outcome) => outcome.error).filter((error) => error !== ""), []);
    equal(outcomes.reduce((sum, outcome) => sum + (outcome.result?.added ?? 0), 0), ROWS.length);
    equal(outcomes.reduce((sum, outcome) => sum + (outcome.result?.unchanged ?? 0), 0), ROWS.length * (RACERS - 1));
    equal(storedRows(), ROWS.length);

    cleanUp();
  });

  test("this file leaves nothing behind", () => {
    cleanUp();

    equal(storedRows(), 0);
  });
});
