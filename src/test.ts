import { File, ForbiddenError, NotFoundError, Request, Response, test, equal, throws, db, session } from "@elements/app";
import { configure } from "./configure";
import { parseCsv, readBankCsv } from "./csv";
import {
  BankAccount,
  BankAccountKind,
  BankFeedsAction,
  BankTransaction,
  DuplicateStatus,
  formatMoney,
  parseCents,
} from "./models";
import {
  addAccount,
  decideDuplicate,
  importCsvFiles,
  markStatementReconciled,
  saveAccountSettings,
  saveStatement,
} from "./rpc";
import loadAccount from "./pages/account";
import { Account } from "./pages/account/template";
import loadAccounts from "./pages/accounts";
import { Accounts } from "./pages/accounts/template";
import loadReconcile from "./pages/reconcile";
import { Reconcile } from "./pages/reconcile/template";
import loadStatement from "./pages/statement";
import { Statement } from "./pages/statement/template";
import {
  PAGE_SIZE,
  accountBalance,
  addStatement,
  confirmDuplicate,
  importCsv,
  listAccounts,
  listPossibleDuplicates,
  listTransactions,
  markReconciled,
  pageStatements,
  pageTransactions,
  reconcile,
  recordTransactions,
  rejectDuplicate,
  removeTransaction,
  upsertAccount,
} from "./services";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

/* The Wells Fargo download: no header row, every cell quoted. Invented rows. */
const WELLS_FARGO = [
  '"12/03/2026","-5.00","*","","COFFEE CART 114"',
  '"12/03/2026","-5.00","*","","COFFEE CART 114"',
  '"12/02/2026","1200.00","*","","CUSTOMER DEPOSIT, INVOICE 7"',
  '"12/01/2026","-250.25","*","1042","CHECK"',
].join("\n");

/* A download with a header row, as a bank's activity page writes it. */
const WITH_HEADER = [
  '"DATE","DESCRIPTION","AMOUNT","CHECK #","STATUS"',
  '"12/05/2026","HOSTING INVOICE 88","-40.00",,"Posted"',
  '"12/04/2026","PAPER SUPPLY","-12.50",,"Pending"',
].join("\r\n");

const DEBIT_CREDIT = [
  "Posting Date,Memo,Debit,Credit",
  "2026-12-06,Office rent,900.00,",
  "2026-12-07,Refund from vendor,,35.10",
].join("\n");

function checking(): BankAccount {
  return upsertAccount({ name: "Checking", kind: BankAccountKind.Checking, institution: "Test Bank", mask: "0001" });
}

/* Ids as an app's other packages would give them: a ledger account and two users. */
const LEDGER_CASH = "0193e3a0-0000-7000-8000-000000001010";
const LEDGER_CARD = "0193e3a0-0000-7000-8000-000000002010";
const ADA = "0193e3a0-0000-7000-8000-00000000ada0";

/* Checks that Postgres refuses the statement, and returns its message. */
function refusedByDatabase(run: () => unknown): string {
  return throws(() => {
    db.tx(run);
  }).message;
}

/* A request with path parameters, which is all a page's load reads. */
function request(params: Record<string, string>): Request {
  return { params } as unknown as Request;
}

/* No page's load writes to the response. */
const response = {} as Response;

/* The links a test passes to each page, as an app's wrapper template does.
   No route of any app starts with "/t-", so a link that starts with it came
   from here. */
const ACCOUNTS_LINKS = { account: (id: string) => `/t-account/${id}`, reconcile: "/t-reconcile" };
const ACCOUNT_LINKS = { accounts: "/t-accounts", reconcile: "/t-reconcile" };
const RECONCILE_LINKS = { accounts: "/t-accounts", statement: (id: string) => `/t-statement/${id}` };
const STATEMENT_LINKS = { reconcile: "/t-reconcile", account: (id: string) => `/t-account/${id}` };

/* Every address a page's HTML links or posts to: the value of each href and
   each action attribute. */
function targets(html: string): string[] {
  return [...html.matchAll(/\s(?:href|action)=(['"])(.*?)\1/g)].map((each) => each[2]);
}

/* Checks that every address in the HTML came from the page's links, or is a
   query or a fragment of the page the browser is on. */
function onlyGivenLinks(html: string): void {
  const others = targets(html).filter((each) => {
    return !each.startsWith("/t-") && !each.startsWith("?") && !each.startsWith("#");
  });

  equal(others, []);
}

/* The message of the error the hook of refuse() throws. */
const REFUSED = "refused by the test's authorize hook";

/* Configures the package with an authorize hook that throws for one action and allows the others. */
function refuse(action: BankFeedsAction): void {
  configure({}, {
    authorize: (asked: BankFeedsAction) => {
      if (asked === action) {
        throw new Error(REFUSED);
      }

      return true;
    },
  });
}

/* Checks that the call throws the error of the hook of refuse(). */
function refused(call: () => unknown): void {
  const err = throws(call);

  equal(err.message, REFUSED);
}

interface Reported {
  added: BankTransaction[];
  changed: BankTransaction[];
  removed: BankTransaction[];
}

/* Configures the package with hooks that collect what they are given. */
function collect(): Reported {
  const reported: Reported = { added: [], changed: [], removed: [] };

  configure({}, {
    onTransaction: (t) => {
      reported.added.push(t);
    },
    onTransactionChanged: (t) => {
      reported.changed.push(t);
    },
    onTransactionRemoved: (t) => {
      reported.removed.push(t);
    },
  });

  return reported;
}

test("bank feeds", () => {
  test("parseCents reads amounts as banks write them", () => {
    session.login(SIGNED_IN);

    equal(parseCents("-4,330.64"), -433064);
    equal(parseCents("$12"), 1200);
    equal(parseCents("(8.40)"), -840);
    equal(parseCents("0.07"), 7);
    equal(parseCents("n/a"), null);
  });

  test("an amount is read one way, and text written any other way is refused, never read as another amount", async () => {
    session.login(SIGNED_IN);

    equal(parseCents("1,234.56"), 123456);
    equal(parseCents("(1,234.56)"), -123456);
    equal(parseCents("-1234.5"), -123450);
    equal(parseCents("+12.00"), 1200);
    equal(parseCents("-$5"), -500);
    equal(parseCents("$-5.25"), -525);
    equal(parseCents(".5"), 50);
    equal(parseCents("(0.00)"), 0);

    /* The cents after a comma, as in Germany and France: 1.234,56 is not 1 dollar and 23 cents. */
    for (const written of ["1.234,56", "1 234,56", "1234,56", "12,34.56", "1.234", "1 234.56", "(-5)", "--5", "1e3", "", " ", "1".repeat(200_000)]) {
      equal([written.slice(0, 20), parseCents(written)], [written.slice(0, 20), null]);
    }

    /* A file with such an amount is refused with the row named, and nothing of it is stored. */
    const account = checking();
    let message = "";

    try {
      await importCsv(account.id, 'Date,Description,Amount\n12/01/2026,Coffee,-4.50\n12/02/2026,Rent,"1.234,56"\n');
    }
    catch (error) {
      message = (error as Error).message;
    }

    equal(message, "Row 3: the amount is not a number.");
    equal(listTransactions({ accountId: account.id }).length, 0);

    /* An empty amount cell is refused too: a bank row always states its amount. */
    equal(throws(() => readBankCsv("Date,Description,Amount\n12/01/2026,Coffee,\n")).message, "Row 2: the amount is not a number.");
    equal(readBankCsv('Date,Description,Amount\n12/01/2026,Rent,"1,234.56"\n').rows[0].amountCents, 123456);
  });

  test("parseCsv keeps commas, quotes and line breaks inside a quoted cell", () => {
    session.login(SIGNED_IN);

    equal(parseCsv('a,"b, ""c""\nd",e\r\n\r\nf,g\n'), [["a", 'b, "c"\nd', "e"], ["f", "g"]]);
  });

  test("the Wells Fargo download is read without a header", () => {
    session.login(SIGNED_IN);

    const file = readBankCsv(WELLS_FARGO);

    equal(file.layout, "wells-fargo");
    equal(file.rows.length, 4);
    equal(file.rows[2].postedOn, "2026-12-02");
    equal(file.rows[2].amountCents, 120000);
    equal(file.rows[2].description, "CUSTOMER DEPOSIT, INVOICE 7");
    equal(file.rows[3].raw.checkNumber, "1042");
  });

  test("a header row names the columns, and a pending row is marked", () => {
    session.login(SIGNED_IN);

    const file = readBankCsv(WITH_HEADER);

    equal(file.layout, "header");
    equal(file.rows.map((row) => row.amountCents), [-4000, -1250]);
    equal(file.rows.map((row) => row.pending), [false, true]);
    equal(file.rows[0].raw["CHECK #"], "");
  });

  test("debit and credit columns become one signed amount", () => {
    session.login(SIGNED_IN);

    const file = readBankCsv(DEBIT_CREDIT);

    equal(file.rows.map((row) => row.amountCents), [-90000, 3510]);
    equal(file.rows[0].description, "Office rent");
  });

  test("a file with no date column is refused", () => {
    session.login(SIGNED_IN);

    throws(() => {
      readBankCsv("Name,Amount\nRent,900.00\n");
    });
  });

  test("importing a file twice adds nothing, and equal rows on one day are two rows", () => {
    session.login(SIGNED_IN);

    collect();

    const account = checking();
    const first = importCsv(account.id, WELLS_FARGO);
    const second = importCsv(account.id, new TextEncoder().encode(WELLS_FARGO));

    equal(first, { layout: "wells-fargo", rows: 4, added: 4, skipped: 0, duplicates: 0, pending: 0 });
    equal(second, { layout: "wells-fargo", rows: 4, added: 0, skipped: 4, duplicates: 0, pending: 0 });
    equal(listTransactions({ accountId: account.id }).length, 4);
    equal(accountBalance(account.id), -500 - 500 + 120000 - 25025);
  });

  test("a pending row in a file is not imported", () => {
    session.login(SIGNED_IN);

    collect();

    const account = checking();
    const result = importCsv(account.id, WITH_HEADER);

    equal(result.added, 1);
    equal(result.pending, 1);
  });

  test("a posted transaction is reported once, with its account", () => {
    session.login(SIGNED_IN);

    const reported = collect();
    const account = checking();
    const row = { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, vendor: "plaid", vendorId: "tx1" };

    const first = recordTransactions(account.id, [row]);
    const second = recordTransactions(account.id, [row]);

    equal(first.added, 1);
    equal(first.reported, 1);
    equal(second.unchanged, 1);
    equal(reported.added.length, 1);
    equal(reported.added[0].amountCents, -4000);
    equal(reported.added[0].postedOn, "2026-12-01");
    equal(listTransactions({ accountId: account.id })[0].reportedAt !== null, true);
  });

  test("a pending transaction is stored and reported only when it posts", () => {
    session.login(SIGNED_IN);

    const reported = collect();
    const account = checking();
    const row = { postedOn: "2026-12-01", description: "Lunch", amountCents: -1500, vendor: "plaid", vendorId: "tx2" };

    recordTransactions(account.id, [{ ...row, pending: true }]);

    equal(reported.added.length, 0);
    equal(listTransactions({ accountId: account.id, pending: true }).length, 1);
    equal(accountBalance(account.id), 0);

    const posted = recordTransactions(account.id, [{ ...row, amountCents: -1725 }]);

    equal(posted.changed, 1);
    equal(posted.reported, 1);
    equal(reported.added.map((t) => t.amountCents), [-1725]);
    equal(reported.changed.length, 0);
  });

  test("a reported transaction that changes is passed to onTransactionChanged with the previous row", () => {
    session.login(SIGNED_IN);

    const account = checking();
    const previous: BankTransaction[] = [];
    const changed: BankTransaction[] = [];

    configure({}, {
      onTransactionChanged: (t, before) => {
        changed.push(t);
        previous.push(before);
      },
    });

    const row = { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, vendor: "plaid", vendorId: "tx3" };

    recordTransactions(account.id, [row]);
    recordTransactions(account.id, [{ ...row, amountCents: -4100 }]);

    equal(changed.map((t) => t.amountCents), [-4100]);
    equal(previous.map((t) => t.amountCents), [-4000]);
  });

  test("a throw from onTransaction rolls back the row", () => {
    session.login(SIGNED_IN);

    const account = checking();

    configure({}, {
      onTransaction: () => {
        throw new Error("the ledger refused it");
      },
    });

    throws(() => {
      recordTransactions(account.id, [
        { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, vendor: "plaid", vendorId: "tx4" },
      ]);
    });

    equal(listTransactions({ accountId: account.id }).length, 0);
  });

  test("an async onTransaction hook can write in the same transaction", () => {
    session.login(SIGNED_IN);

    const account = checking();

    configure({}, {
      onTransaction: (t) => {
        db.query`
          update bankFeeds.accounts
          set name = ${t.vendorId}
          where id = ${t.accountId}
        `;
      },
    });

    recordTransactions(account.id, [
      { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, vendor: "plaid", vendorId: "tx5" },
    ]);

    equal(listAccounts().map((each) => each.name), ["tx5"]);
  });

  test("removeTransaction removes a pending row, and reports a removed posted row", () => {
    session.login(SIGNED_IN);

    const reported = collect();
    const account = checking();

    recordTransactions(account.id, [
      { postedOn: "2026-12-01", description: "Hold", amountCents: -100, vendor: "plaid", vendorId: "p1", pending: true },
      { postedOn: "2026-12-01", description: "Fee", amountCents: -200, vendor: "plaid", vendorId: "p2" },
    ]);

    equal(removeTransaction("plaid", "p1"), 1);
    equal(reported.removed.length, 0);
    equal(removeTransaction("plaid", "p2"), 1);
    equal(reported.removed.map((t) => t.vendorId), ["p2"]);
    equal(removeTransaction("plaid", "p2"), 0);
    equal(listTransactions({ accountId: account.id }).length, 0);
  });

  test("a CSV row that matches a transaction from another source is held, then confirmed or rejected", () => {
    session.login(SIGNED_IN);

    const reported = collect();
    const account = checking();

    recordTransactions(account.id, [
      { postedOn: "2026-12-03", description: "Coffee Cart", amountCents: -500, vendor: "plaid", vendorId: "c1" },
      { postedOn: "2026-12-02", description: "Deposit", amountCents: 120000, vendor: "plaid", vendorId: "c2" },
    ]);

    const result = importCsv(account.id, WELLS_FARGO);

    /* One of the two equal coffee rows matches the one Plaid row. The other is new. */
    equal(result.added, 2);
    equal(result.duplicates, 2);
    equal(listTransactions({ accountId: account.id }).length, 4);

    const held = listPossibleDuplicates(account.id);

    equal(held.length, 2);
    equal(held.map((each) => each.matchedVendor), ["plaid", "plaid"]);
    equal(held.map((each) => [each.vendor, each.vendorId, each.status]), [
      [null, null, DuplicateStatus.Open],
      [null, null, DuplicateStatus.Open],
    ]);
    equal(held.every((each) => each.fingerprint !== null), true);

    const coffee = held.find((each) => each.amountCents === -500)!;
    const deposit = held.find((each) => each.amountCents === 120000)!;

    confirmDuplicate(coffee.id, ADA);

    equal(listTransactions({ accountId: account.id }).length, 4);

    rejectDuplicate(deposit.id, ADA);

    equal(listTransactions({ accountId: account.id }).length, 5);
    equal(reported.added.length, 5);
    equal(listPossibleDuplicates(account.id).length, 0);

    const decided = db.query<{ status: DuplicateStatus; decidedByUserId: string; decided: boolean }>`
      select
        status,
        decidedByUserId,
        decidedAt is not null as decided
      from bankFeeds.possibleDuplicates
      where accountId = ${account.id}
      order by amountCents
    `.all();

    equal(decided, [
      { status: DuplicateStatus.Confirmed, decidedByUserId: ADA, decided: true },
      { status: DuplicateStatus.Rejected, decidedByUserId: ADA, decided: true },
    ]);

    /* A decided row is not decided twice. */
    throws(() => {
      confirmDuplicate(deposit.id, ADA);
    });

    /* The same file again adds nothing: decided rows stay decided. */
    equal(importCsv(account.id, WELLS_FARGO), {
      layout: "wells-fargo",
      rows: 4,
      added: 0,
      skipped: 4,
      duplicates: 0,
      pending: 0,
    });
  });

  test("a vendor account takes over the CSV account with the same mask and kind", () => {
    session.login(SIGNED_IN);

    const account = checking();

    const linked = upsertAccount({
      name: "Plaid Checking",
      kind: BankAccountKind.Checking,
      mask: "0001",
      vendor: "plaid",
      vendorId: "acc_1",
    });

    equal(linked.id, account.id);
    equal(linked.vendorId, "acc_1");
    equal(linked.institution, "Test Bank");

    const again = upsertAccount({
      name: "Plaid Checking",
      kind: BankAccountKind.Checking,
      vendor: "plaid",
      vendorId: "acc_1",
    });

    equal(again.id, account.id);
  });

  test("a vendor account at another bank does not take over a CSV account with the same mask and kind", () => {
    session.login(SIGNED_IN);

    const account = checking();

    const other = upsertAccount({
      name: "Checking at another bank",
      kind: BankAccountKind.Checking,
      institution: "Other Bank",
      mask: "0001",
      vendor: "testvendor",
      vendorId: "acc_other",
    });

    equal(other.id === account.id, false);

    /* The bank's name is compared without case. */
    const same = upsertAccount({
      name: "Checking",
      kind: BankAccountKind.Checking,
      institution: "TEST BANK",
      mask: "0001",
      vendor: "testvendor",
      vendorId: "acc_same",
    });

    equal(same.id, account.id);
  });

  test("an amount is written in its account's currency", () => {
    session.login(SIGNED_IN);

    equal(formatMoney(-25025), "($250.25)");
    equal(formatMoney(120000, "EUR"), "€1,200.00");
  });

  test("the account page of an id no account has is not found", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const err = throws(() => {
      loadAccount(request({ id: "0193e3a0-0000-7000-8000-00000000ffff" }), response);
    });

    equal(err instanceof NotFoundError, true);
  });

  test("the reconcile page reads one page of the statements, the latest period first", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const account = checking();

    for (let month = 1; month <= 12; month += 1) {
      for (let year = 2022; year <= 2026; year += 1) {
        const mm = String(month).padStart(2, "0");

        addStatement({
          accountId: account.id,
          periodStartsOn: `${year}-${mm}-01`,
          periodEndsOn: `${year}-${mm}-28`,
          endingBalanceCents: 0,
        });
      }
    }

    const first = pageStatements();

    equal(first.total, 60);
    equal(first.statements.length, PAGE_SIZE);
    equal(first.statements[0].statement.periodEndsOn, "2026-12-28");
    equal(first.statements[0].account.id, account.id);

    const second = loadReconcile({ params: {}, query: { page: "2" } } as unknown as Request, response);

    equal(second.page, 2);
    equal(second.statements.length, 10);
    equal(second.statements[9].statement.periodEndsOn, "2022-01-28");

    const ids = [...first.statements, ...second.statements].map((each) => each.statement.id);

    equal(new Set(ids).size, 60);
  });

  test("reconcile compares the statement with the feed and the ledger", () => {
    session.login(SIGNED_IN);

    const account = upsertAccount({
      name: "Checking",
      kind: BankAccountKind.Checking,
      ledgerAccountId: LEDGER_CASH,
      openingBalanceCents: 100000,
      openingBalanceOn: "2026-12-01",
    });

    configure({}, {
      ledgerBalance: (ledgerAccountId, asOf) => {
        return ledgerAccountId === LEDGER_CASH && asOf === "2026-12-31" ? 194475 : 0;
      },
      ledgerAccounts: () => [{ id: LEDGER_CASH, label: "1010 Operating cash" }],
    });

    recordTransactions(account.id, [
      { postedOn: "2026-11-30", description: "Before opening", amountCents: -999, vendor: "plaid", vendorId: "r0" },
      { postedOn: "2026-12-02", description: "Deposit", amountCents: 120000, vendor: "plaid", vendorId: "r1" },
      { postedOn: "2026-12-03", description: "Check", amountCents: -25025, vendor: "plaid", vendorId: "r2" },
      { postedOn: "2027-01-02", description: "Next month", amountCents: -100, vendor: "plaid", vendorId: "r3" },
    ]);

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 194975,
    });

    const first = reconcile(statement.id);

    equal(first.bankFeedBalanceCents, 194975);
    equal(first.feedDifferenceCents, 0);
    equal(first.ledgerBalanceCents, 194475);
    equal(first.ledgerDifferenceCents, 500);
    equal(first.ledgerAccountLabel, "1010 Operating cash");

    const inPeriod = pageTransactions(account.id, "", 1, { from: "2026-12-01", to: "2026-12-31" });

    equal(inPeriod.transactions.map((t) => t.vendorId), ["r2", "r1"]);
    equal(inPeriod.total, 2);
    equal([first.statement.periodStartsOn, first.statement.periodEndsOn], ["2026-12-01", "2026-12-31"]);

    throws(() => {
      markReconciled(statement.id, ADA);
    });

    configure({}, { ledgerBalance: () => 194975 });

    /* With no ledgerAccounts hook the ledger account is called by its id. */
    equal(reconcile(statement.id).ledgerAccountLabel, LEDGER_CASH);

    const done = markReconciled(statement.id, ADA);

    equal(done.reconciledByUserId, ADA);
    equal(done.reconciledAt !== null, true);

    /* A changed ending balance puts the statement back to not reconciled. */
    const changed = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 194900,
    });

    equal(changed.id, statement.id);
    equal(changed.reconciledAt, null);
    equal(changed.reconciledByUserId, null);
  });

  test("each account kind is stored and read back as its enum value", () => {
    session.login(SIGNED_IN);

    for (const kind of Object.values(BankAccountKind)) {
      const account = upsertAccount({ name: `One ${kind}`, kind });

      equal(account.kind, kind);
      equal(listAccounts().filter((each) => each.kind === kind).length, 1);
    }

    equal(
      refusedByDatabase(() => {
        upsertAccount({ name: "Loan", kind: "loan" as BankAccountKind });
      }).includes("accounts_kind_check"),
      true,
    );
  });

  test("an account with nothing optional given reads back nulls, and null empties a field", () => {
    session.login(SIGNED_IN);

    const bare = upsertAccount({ name: "Bare", kind: BankAccountKind.Savings });

    equal(
      [bare.institution, bare.mask, bare.ledgerAccountId, bare.vendor, bare.vendorId, bare.openingBalanceOn],
      [null, null, null, null, null, null],
    );

    const set = upsertAccount({ id: bare.id, name: "Bare", kind: BankAccountKind.Savings, ledgerAccountId: LEDGER_CARD, mask: "4242" });

    equal([set.ledgerAccountId, set.mask], [LEDGER_CARD, "4242"]);

    /* A field left out keeps its value, and null empties it. */
    const kept = upsertAccount({ id: bare.id, name: "Bare", kind: BankAccountKind.Savings });
    const emptied = upsertAccount({ id: bare.id, name: "Bare", kind: BankAccountKind.Savings, ledgerAccountId: null });

    equal(kept.ledgerAccountId, LEDGER_CARD);
    equal([emptied.ledgerAccountId, emptied.mask], [null, "4242"]);
  });

  test("the database refuses an account with an empty text, half a vendor link or a currency that is not a code", () => {
    session.login(SIGNED_IN);

    const base = { name: "Checking", kind: BankAccountKind.Checking };

    refusedByDatabase(() => upsertAccount({ ...base, name: "" }));
    refusedByDatabase(() => upsertAccount({ ...base, institution: "" }));
    refusedByDatabase(() => upsertAccount({ ...base, mask: "" }));
    refusedByDatabase(() => upsertAccount({ ...base, vendor: "plaid" }));
    refusedByDatabase(() => upsertAccount({ ...base, vendor: "", vendorId: "" }));
    refusedByDatabase(() => upsertAccount({ ...base, currency: "usd" }));
    refusedByDatabase(() => upsertAccount({ ...base, currency: "DOLLARS" }));
    equal(listAccounts().length, 0);

    /* Two accounts may have no vendor link, and two may not share one. */
    upsertAccount(base);
    upsertAccount(base);
    equal(listAccounts().length, 2);

    refusedByDatabase(() => {
      db.query`
        update bankFeeds.accounts
        set
          vendor = 'plaid',
          vendorId = 'acc_same'
      `;
    });
  });

  test("a transaction names a vendor and its id or a fingerprint, never both and never neither", () => {
    session.login(SIGNED_IN);

    collect();

    const account = checking();
    const row = { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000 };

    throws(() => recordTransactions(account.id, [row]));
    throws(() => recordTransactions(account.id, [{ ...row, vendor: "plaid" }]));
    throws(() => recordTransactions(account.id, [{ ...row, vendorId: "tx1" }]));
    throws(() => recordTransactions(account.id, [{ ...row, vendor: "plaid", vendorId: "tx1", fingerprint: "f1" }]));
    throws(() => recordTransactions(account.id, [{ ...row, fingerprint: "" }]));

    /* The table refuses the same rows when they are written past recordTransactions. */
    function insert(vendor: string | null, vendorId: string | null, fingerprint: string | null): string {
      return refusedByDatabase(() => {
        db.query`
          insert into bankFeeds.transactions (
            accountId,
            postedOn,
            description,
            amountCents,
            vendor,
            vendorId,
            fingerprint
          ) values (
            ${account.id},
            '2026-12-01',
            'Hosting',
            -4000,
            ${vendor}::text,
            ${vendorId}::text,
            ${fingerprint}::text
          )
        `;
      });
    }

    equal(insert(null, null, null).includes("transactions_one_origin"), true);
    equal(insert("plaid", "tx1", "f1").includes("transactions_one_origin"), true);
    equal(insert("plaid", null, "f1").includes("transactions_vendor_pair"), true);
    equal(insert("", "", null).includes("transactions_vendor_given"), true);
    equal(insert(null, null, "").includes("transactions_fingerprint_given"), true);
    equal(listTransactions({ accountId: account.id }).length, 0);

    recordTransactions(account.id, [
      { ...row, vendor: "plaid", vendorId: "tx1" },
      { ...row, postedOn: "2026-12-02", fingerprint: "f1" },
    ]);

    /* The same vendor id, or the same fingerprint, is one row per account. */
    equal(insert("plaid", "tx1", null).includes("transactions_vendor"), true);
    equal(insert(null, null, "f1").includes("transactions_fingerprint"), true);

    const stored = listTransactions({ accountId: account.id });

    equal(stored.map((t) => [t.vendor, t.vendorId, t.fingerprint]), [[null, null, "f1"], ["plaid", "tx1", null]]);
    equal(listTransactions({ vendor: "plaid" }).map((t) => t.vendorId), ["tx1"]);
    equal(listTransactions({ vendor: null }).map((t) => t.fingerprint), ["f1"]);
  });

  test("the database keeps a possible duplicate on its transaction's account and its status in step with its decision", () => {
    session.login(SIGNED_IN);

    collect();

    const account = checking();
    const other = upsertAccount({ name: "Savings", kind: BankAccountKind.Savings });

    recordTransactions(account.id, [
      { postedOn: "2026-12-03", description: "Coffee Cart", amountCents: -500, vendor: "plaid", vendorId: "c1" },
    ]);

    recordTransactions(account.id, [
      { postedOn: "2026-12-03", description: "COFFEE CART 114", amountCents: -500, fingerprint: "f1" },
    ]);

    const held = listPossibleDuplicates(account.id)[0];

    equal(held.status, DuplicateStatus.Open);

    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeeds.possibleDuplicates
          set accountId = ${other.id}
          where id = ${held.id}
        `;
      }).includes("possible_duplicates_transaction_account"),
      true,
    );

    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeeds.possibleDuplicates
          set status = ${DuplicateStatus.Confirmed}
          where id = ${held.id}
        `;
      }).includes("possible_duplicates_decided"),
      true,
    );

    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeeds.possibleDuplicates
          set decidedByUserId = ${ADA}::uuid
          where id = ${held.id}
        `;
      }).includes("possible_duplicates_decided_by"),
      true,
    );

    /* A status outside the list, with the time a decided row has, so the
       list is the one rule the row breaks. */
    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeeds.possibleDuplicates
          set
            status = 'maybe',
            decidedAt = now()
          where id = ${held.id}
        `;
      }).includes("possible_duplicates_status_check"),
      true,
    );

    /* A decision recorded with no user is allowed. */
    confirmDuplicate(held.id);
    equal(listPossibleDuplicates(account.id).length, 0);

    /* An account with transactions is not deleted. */
    refusedByDatabase(() => {
      db.query`
        delete from bankFeeds.accounts
        where id = ${account.id}
      `;
    });
  });

  test("the database refuses a statement whose period ends before it starts or that names who reconciled it while open", () => {
    session.login(SIGNED_IN);

    const account = checking();

    throws(() => {
      addStatement({ accountId: account.id, periodStartsOn: "2026-12-31", periodEndsOn: "2026-12-01", endingBalanceCents: 0 });
    });

    equal(
      refusedByDatabase(() => {
        db.query`
          insert into bankFeeds.statements (
            accountId,
            periodStartsOn,
            periodEndsOn,
            endingBalanceCents
          ) values (
            ${account.id},
            '2026-12-31',
            '2026-12-01',
            0
          )
        `;
      }).includes("statements_period_order"),
      true,
    );

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 0,
    });

    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeeds.statements
          set reconciledByUserId = ${ADA}::uuid
          where id = ${statement.id}
        `;
      }).includes("statements_reconciled_by"),
      true,
    );

    /* Marked with no user, the statement is reconciled by nobody the app knows. */
    const done = markReconciled(statement.id);

    equal(done.reconciledAt !== null, true);
    equal(done.reconciledByUserId, null);
  });

  test("the account page offers the app's ledger accounts, and the settings form sets and empties the ledger account", () => {
    session.login(SIGNED_IN);

    configure({}, {
      authorize: () => true,
      ledgerAccounts: () => [
        { id: LEDGER_CASH, label: "1010 Operating cash" },
        { id: LEDGER_CARD, label: "2010 Company card" },
      ],
    });

    const account = checking();
    const data = loadAccount(request({ id: account.id }), response);

    equal(data.ledgerAccounts!.map((each) => each.label), ["1010 Operating cash", "2010 Company card"]);
    equal(data.summary.account.ledgerAccountId, null);

    const html = new Account({ data, links: ACCOUNT_LINKS }).toHtml();

    equal(html.includes("1010 Operating cash"), true);
    equal(html.includes(`value='${LEDGER_CARD}'`), true);

    const saved = saveAccountSettings(account.id, { openingBalance: "", openingBalanceOn: "", ledgerAccountId: LEDGER_CARD });

    equal(saved.summary.account.ledgerAccountId, LEDGER_CARD);

    /* An id the hook does not list did not come from the form's select. It is refused and nothing is written. */
    const other = "00000000-0000-4000-8000-00000000beef";

    const refusedSave = throws(() => {
      return saveAccountSettings(account.id, { openingBalance: "55.00", openingBalanceOn: "", ledgerAccountId: other });
    });

    equal(refusedSave instanceof ForbiddenError, true);

    const kept = loadAccount(request({ id: account.id }), response).summary.account;

    equal([kept.ledgerAccountId, kept.openingBalanceCents], [LEDGER_CARD, 0]);

    const emptied = saveAccountSettings(account.id, { openingBalance: "", openingBalanceOn: "", ledgerAccountId: "" });

    equal(emptied.summary.account.ledgerAccountId, null);

    /* A hook that reads a database returns a promise, and the page and reconcile wait for it. */
    configure({}, {
      authorize: () => true,
      ledgerAccounts: async () => [{ id: LEDGER_CARD, label: "2010 Company card" }],
    });

    const awaited = loadAccount(request({ id: account.id }), response);

    equal(awaited.ledgerAccounts!.map((each) => each.label), ["2010 Company card"]);

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-11-01",
      periodEndsOn: "2026-11-30",
      endingBalanceCents: 0,
    });

    saveAccountSettings(account.id, { openingBalance: "", openingBalanceOn: "", ledgerAccountId: LEDGER_CARD });
    equal(reconcile(statement.id).ledgerAccountLabel, "2010 Company card");

    /* With no hook the page has no list, and the form shows the id the account has as text. */
    configure({}, { authorize: () => true });

    const plain = loadAccount(request({ id: account.id }), response);

    equal(plain.ledgerAccounts, null);
    equal(new Account({ data: plain, links: ACCOUNT_LINKS }).toHtml().includes(`value='${LEDGER_CARD}'`), true);
  });

  test("with no ledgerAccounts hook the settings form sets no ledger account: every id is refused and nothing is written", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const account = checking();

    /* There is no list to find the id in, so the id is refused whatever it is. */
    for (const id of [LEDGER_CASH, LEDGER_CARD, "anything"]) {
      const refusedSave = throws(() => {
        return saveAccountSettings(account.id, { openingBalance: "55.00", openingBalanceOn: "", ledgerAccountId: id });
      });

      equal([id, refusedSave instanceof ForbiddenError], [id, true]);
    }

    const kept = loadAccount(request({ id: account.id }), response).summary.account;

    equal([kept.ledgerAccountId, kept.openingBalanceCents], [null, 0]);

    /* Not linked is still saved, with the rest of the form. */
    const saved = saveAccountSettings(account.id, { openingBalance: "55.00", openingBalanceOn: "", ledgerAccountId: "" });

    equal([saved.summary.account.ledgerAccountId, saved.summary.account.openingBalanceCents], [null, 5500]);

    /* An account the app's own code linked sends its id back as text. That id changes nothing and is taken, and no other is. */
    upsertAccount({ id: account.id, name: account.name, kind: account.kind, ledgerAccountId: LEDGER_CASH });

    const again = saveAccountSettings(account.id, { openingBalance: "60.00", openingBalanceOn: "", ledgerAccountId: LEDGER_CASH });

    equal([again.summary.account.ledgerAccountId, again.summary.account.openingBalanceCents], [LEDGER_CASH, 6000]);

    equal(throws(() => {
      return saveAccountSettings(account.id, { openingBalance: "", openingBalanceOn: "", ledgerAccountId: LEDGER_CARD });
    }) instanceof ForbiddenError, true);
  });

  test("the rpc functions record the current user's id, and the statement page shows the name the app gives it", () => {
    session.login(SIGNED_IN);

    configure({}, {
      authorize: () => true,
      currentUserId: () => ADA,
      userName: (userId) => (userId === ADA ? "Ada Okafor" : ""),
    });

    const account = checking();

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 0,
    });

    const data = markStatementReconciled(statement.id);

    equal(data.reconciliation.statement.reconciledByUserId, ADA);
    equal(data.reconciledByName, "Ada Okafor");
    equal(new Statement({ data, links: STATEMENT_LINKS }).toHtml().includes("Ada Okafor"), true);

    /* With no userName hook the page names nobody. */
    configure({}, { authorize: () => true });
    equal(loadStatement(request({ statementId: statement.id }), response).reconciledByName, "");
  });

  test("a page refuses when the app passed no authorize hook", () => {
    session.login(SIGNED_IN);

    configure({}, {});

    const err = throws(() => {
      loadAccounts(request({}), response);
    });

    equal(err instanceof ForbiddenError, true);
  });

  test("a hook that takes no argument is accepted and allows every action", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    equal(loadAccounts(request({}), response).accounts.length, 0);
    equal(addAccount({ name: "Savings", institution: "", mask: "", kind: BankAccountKind.Savings }).accounts.length, 1);
  });

  test("a hook that refuses Read refuses every rpc function too, because each returns its page's data, and nothing is written", () => {
    session.login(SIGNED_IN);

    const account = checking();

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 0,
    });

    refuse(BankFeedsAction.Read);

    const csv = { name: "bank.csv", data: new TextEncoder().encode("Date,Description,Amount\n12/01/2026,Coffee,-4.50\n") } as File;

    /* With no file the function used to return the account's balance and transactions to a person who may only import. */
    refused(() => importCsvFiles(account.id, []));
    refused(() => importCsvFiles(account.id, [csv]));
    refused(() => decideDuplicate(account.id, "none", true));
    refused(() => addAccount({ name: "Savings", institution: "", mask: "", kind: BankAccountKind.Savings }));
    refused(() => saveAccountSettings(account.id, { openingBalance: "10.00", openingBalanceOn: "", ledgerAccountId: "" }));
    refused(() => saveStatement({ accountId: account.id, periodStartsOn: "2026-11-01", periodEndsOn: "2026-11-30", endingBalance: "0.00" }));
    refused(() => markStatementReconciled(statement.id));

    equal(listAccounts().map((each) => [each.name, each.openingBalanceCents]), [[account.name, 0]]);
    equal(listTransactions({ accountId: account.id }).length, 0);
    equal(pageStatements().statements.map((each) => each.statement.reconciledAt), [null]);
  });

  test("a hook that refuses Read refuses the four pages", () => {
    session.login(SIGNED_IN);

    const account = checking();

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 0,
    });

    refuse(BankFeedsAction.Read);

    refused(() => loadAccounts(request({}), response));
    refused(() => loadAccount(request({ id: account.id }), response));
    refused(() => loadReconcile(request({}), response));
    refused(() => loadStatement(request({ statementId: statement.id }), response));
  });

  test("a hook that refuses Import refuses the CSV drop and the duplicate decision and no other action", () => {
    session.login(SIGNED_IN);

    const account = checking();

    refuse(BankFeedsAction.Import);

    refused(() => importCsvFiles(account.id, []));
    refused(() => decideDuplicate(account.id, "none", true));
    
    /* An action the hook allows is not refused. */
    loadAccount(request({ id: account.id }), response);
  });

  test("a hook that refuses ManageAccounts refuses adding an account and saving its settings and no other action", () => {
    session.login(SIGNED_IN);

    const account = checking();

    refuse(BankFeedsAction.ManageAccounts);

    refused(() => addAccount({ name: "Savings", institution: "", mask: "", kind: BankAccountKind.Savings }));
    refused(() => saveAccountSettings(account.id, { openingBalance: "10.00", openingBalanceOn: "", ledgerAccountId: "" }));
    equal(listAccounts().length, 1);
    
    /* An action the hook allows is not refused. */
    importCsvFiles(account.id, []);
  });

  test("a hook that refuses Reconcile refuses saving a statement and marking it reconciled and no other action", () => {
    session.login(SIGNED_IN);

    const account = checking();

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 0,
    });

    refuse(BankFeedsAction.Reconcile);

    const form = { accountId: account.id, periodStartsOn: "2026-11-01", periodEndsOn: "2026-11-30", endingBalance: "0.00" };

    refused(() => saveStatement(form));
    refused(() => markStatementReconciled(statement.id));
    
    /* An action the hook allows is not refused. */
    loadReconcile(request({}), response);
  });

  test("dropped files are imported one by one, and a file that cannot be read is refused with its reason", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const account = checking();
    const encoder = new TextEncoder();

    const data = importCsvFiles(account.id, [
      { name: "december.csv", data: encoder.encode(WELLS_FARGO) } as File,
      { name: "notes.csv", data: encoder.encode("Name,Amount\nRent,900.00\n") } as File,
    ]);

    equal(data.results.map((each) => each.name), ["december.csv", "notes.csv"]);
    equal(data.results[0].result!.added, 4);
    equal(data.results[1].result, null);
    equal(data.results[1].error, "The file has no date column.");
    equal(data.transactions.length, 4);
    equal(data.summary.balanceCents, 93975);
  });

  test("every link a page renders comes from its links, or is a query on the same page", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const account = checking();

    importCsv(account.id, WELLS_FARGO);

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 93975,
    });

    const accounts = new Accounts({
      data: loadAccounts(request({}), response),
      links: ACCOUNTS_LINKS,
    }).toHtml();

    equal(targets(accounts).includes(`/t-account/${account.id}`), true);
    equal(targets(accounts).includes("/t-reconcile"), true);
    equal(accounts.includes("$939.75"), true);
    onlyGivenLinks(accounts);

    const one = new Account({
      data: loadAccount(request({ id: account.id }), response),
      links: ACCOUNT_LINKS,
    }).toHtml();

    equal(one.includes("CUSTOMER DEPOSIT, INVOICE 7"), true);
    equal(one.includes("($250.25)"), true);
    equal(targets(one).includes("/t-accounts"), true);
    equal(targets(one).includes("/t-reconcile"), true);
    equal(targets(one).includes("#transactions"), true);
    onlyGivenLinks(one);

    const page = new Statement({
      data: loadStatement(request({ statementId: statement.id }), response),
      links: STATEMENT_LINKS,
    }).toHtml();

    equal(page.includes("Mark reconciled"), true);
    equal(targets(page).includes("/t-reconcile"), true);
    equal(targets(page).includes(`/t-account/${account.id}`), true);
    equal(page.includes("Showing 1 to 4 of 4"), true);
    onlyGivenLinks(page);

    /* A reconciled statement has no button to mark it. */
    const done = new Statement({ data: markStatementReconciled(statement.id), links: STATEMENT_LINKS }).toHtml();

    equal(done.includes("Mark reconciled"), false);
    equal(done.includes("Reconciled"), true);

    const list = new Reconcile({ data: loadReconcile(request({}), response), links: RECONCILE_LINKS }).toHtml();

    equal(targets(list).includes(`/t-statement/${statement.id}`), true);
    equal(targets(list).includes("/t-accounts"), true);
    equal(list.includes("No statement yet"), false);
    onlyGivenLinks(list);
  });

  test("an app with no reconcile page passes null, and neither page draws the Reconcile button", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const account = checking();

    const accounts = new Accounts({
      data: loadAccounts(request({}), response),
      links: { ...ACCOUNTS_LINKS, reconcile: null },
    }).toHtml();

    equal(targets(accounts).includes(`/t-account/${account.id}`), true);
    equal(accounts.includes("Reconcile"), false);
    onlyGivenLinks(accounts);

    const one = new Account({
      data: loadAccount(request({ id: account.id }), response),
      links: { ...ACCOUNT_LINKS, reconcile: null },
    }).toHtml();

    equal(targets(one).includes("/t-accounts"), true);
    equal(one.includes(">Reconcile<"), false);
    onlyGivenLinks(one);

    /* With the link, both pages draw the button. */
    const linked = new Accounts({ data: loadAccounts(request({}), response), links: ACCOUNTS_LINKS }).toHtml();

    equal(linked.includes("Reconcile"), true);
    equal(targets(linked).includes("/t-reconcile"), true);

    const linkedOne = new Account({
      data: loadAccount(request({ id: account.id }), response),
      links: ACCOUNT_LINKS,
    }).toHtml();

    equal(targets(linkedOne).includes("/t-reconcile"), true);
  });
});
