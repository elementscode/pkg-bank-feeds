import { File, Request, Response, test, equal, throws, db } from "@elements/app";
import { configure } from "./configure";
import { parseCsv, readBankCsv } from "./csv";
import { BankAccount, BankFeedsAction, BankTransaction, parseCents } from "./models";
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
import loadStatement from "./pages/statement";
import { Statement } from "./pages/statement/template";
import {
  accountBalance,
  addStatement,
  confirmDuplicate,
  exportMonthCsv,
  importCsv,
  listAccounts,
  listPossibleDuplicates,
  listTransactions,
  markReconciled,
  reconcile,
  recordTransactions,
  rejectDuplicate,
  removeTransaction,
  upsertAccount,
} from "./services";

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
  return upsertAccount({ name: "Checking", kind: "checking", institution: "Test Bank", mask: "0001" });
}

/* A request with path parameters, which is all a page's load reads. */
function request(params: Record<string, string>): Request {
  return { params } as unknown as Request;
}

/* No page's load writes to the response. */
const response = {} as Response;

/* The message of the error the hook of refuse() throws. */
const REFUSED = "refused by the test's authorize hook";

/* Configures the package with an authorize hook that throws for one action and allows the others. */
function refuse(action: BankFeedsAction): void {
  configure({}, {
    authorize: (asked: BankFeedsAction) => {
      if (asked === action) {
        throw new Error(REFUSED);
      }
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
    equal(parseCents("-4,330.64"), -433064);
    equal(parseCents("$12"), 1200);
    equal(parseCents("(8.40)"), -840);
    equal(parseCents("0.07"), 7);
    equal(parseCents("n/a"), null);
  });

  test("parseCsv keeps commas, quotes and line breaks inside a quoted cell", () => {
    equal(parseCsv('a,"b, ""c""\nd",e\r\n\r\nf,g\n'), [["a", 'b, "c"\nd', "e"], ["f", "g"]]);
  });

  test("the Wells Fargo download is read without a header", () => {
    const file = readBankCsv(WELLS_FARGO);

    equal(file.layout, "wells-fargo");
    equal(file.rows.length, 4);
    equal(file.rows[2].postedOn, "2026-12-02");
    equal(file.rows[2].amountCents, 120000);
    equal(file.rows[2].description, "CUSTOMER DEPOSIT, INVOICE 7");
    equal(file.rows[3].raw.checkNumber, "1042");
  });

  test("a header row names the columns, and a pending row is marked", () => {
    const file = readBankCsv(WITH_HEADER);

    equal(file.layout, "header");
    equal(file.rows.map((row) => row.amountCents), [-4000, -1250]);
    equal(file.rows.map((row) => row.pending), [false, true]);
    equal(file.rows[0].raw["CHECK #"], "");
  });

  test("debit and credit columns become one signed amount", () => {
    const file = readBankCsv(DEBIT_CREDIT);

    equal(file.rows.map((row) => row.amountCents), [-90000, 3510]);
    equal(file.rows[0].description, "Office rent");
  });

  test("a file with no date column is refused", () => {
    throws(() => {
      readBankCsv("Name,Amount\nRent,900.00\n");
    });
  });

  test("importing a file twice adds nothing, and equal rows on one day are two rows", () => {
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
    collect();

    const account = checking();
    const result = importCsv(account.id, WITH_HEADER);

    equal(result.added, 1);
    equal(result.pending, 1);
  });

  test("a posted transaction is reported once, with its account", () => {
    const reported = collect();
    const account = checking();
    const row = { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, source: "plaid", sourceId: "tx1" };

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
    const reported = collect();
    const account = checking();
    const row = { postedOn: "2026-12-01", description: "Lunch", amountCents: -1500, source: "plaid", sourceId: "tx2" };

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
    const account = checking();
    const previous: BankTransaction[] = [];
    const changed: BankTransaction[] = [];

    configure({}, {
      onTransactionChanged: (t, before) => {
        changed.push(t);
        previous.push(before);
      },
    });

    const row = { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, source: "plaid", sourceId: "tx3" };

    recordTransactions(account.id, [row]);
    recordTransactions(account.id, [{ ...row, amountCents: -4100 }]);

    equal(changed.map((t) => t.amountCents), [-4100]);
    equal(previous.map((t) => t.amountCents), [-4000]);
  });

  test("a throw from onTransaction rolls back the row", () => {
    const account = checking();

    configure({}, {
      onTransaction: () => {
        throw new Error("the ledger refused it");
      },
    });

    throws(() => {
      recordTransactions(account.id, [
        { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, source: "plaid", sourceId: "tx4" },
      ]);
    });

    equal(listTransactions({ accountId: account.id }).length, 0);
  });

  test("an async onTransaction hook can write in the same transaction", () => {
    const account = checking();

    configure({}, {
      onTransaction: (t) => {
        db.query`
          update bankFeeds.accounts
          set ledgerAccountCode = ${t.sourceId}
          where id = ${t.accountId}
        `;
      },
    });

    recordTransactions(account.id, [
      { postedOn: "2026-12-01", description: "Hosting", amountCents: -4000, source: "plaid", sourceId: "tx5" },
    ]);

    equal(upsertAccount({ id: account.id, name: "Checking", kind: "checking" }).ledgerAccountCode, "tx5");
  });

  test("removeTransaction removes a pending row, and reports a removed posted row", () => {
    const reported = collect();
    const account = checking();

    recordTransactions(account.id, [
      { postedOn: "2026-12-01", description: "Hold", amountCents: -100, source: "plaid", sourceId: "p1", pending: true },
      { postedOn: "2026-12-01", description: "Fee", amountCents: -200, source: "plaid", sourceId: "p2" },
    ]);

    equal(removeTransaction("plaid", "p1"), 1);
    equal(reported.removed.length, 0);
    equal(removeTransaction("plaid", "p2"), 1);
    equal(reported.removed.map((t) => t.sourceId), ["p2"]);
    equal(removeTransaction("plaid", "p2"), 0);
    equal(listTransactions({ accountId: account.id }).length, 0);
  });

  test("a CSV row that matches a transaction from another source is held, then confirmed or rejected", () => {
    const reported = collect();
    const account = checking();

    recordTransactions(account.id, [
      { postedOn: "2026-12-03", description: "Coffee Cart", amountCents: -500, source: "plaid", sourceId: "c1" },
      { postedOn: "2026-12-02", description: "Deposit", amountCents: 120000, source: "plaid", sourceId: "c2" },
    ]);

    const result = importCsv(account.id, WELLS_FARGO);

    /* One of the two equal coffee rows matches the one Plaid row. The other is new. */
    equal(result.added, 2);
    equal(result.duplicates, 2);
    equal(listTransactions({ accountId: account.id }).length, 4);

    const held = listPossibleDuplicates(account.id);

    equal(held.length, 2);
    equal(held.map((each) => each.matchedSource), ["plaid", "plaid"]);

    const coffee = held.find((each) => each.amountCents === -500)!;
    const deposit = held.find((each) => each.amountCents === 120000)!;

    confirmDuplicate(coffee.id, "Ada");

    equal(listTransactions({ accountId: account.id }).length, 4);

    rejectDuplicate(deposit.id, "Ada");

    equal(listTransactions({ accountId: account.id }).length, 5);
    equal(reported.added.length, 5);
    equal(listPossibleDuplicates(account.id).length, 0);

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
    const account = checking();

    const linked = upsertAccount({
      name: "Plaid Checking",
      kind: "checking",
      mask: "0001",
      vendor: "plaid",
      vendorId: "acc_1",
    });

    equal(linked.id, account.id);
    equal(linked.vendorId, "acc_1");
    equal(linked.institution, "Test Bank");

    const again = upsertAccount({ name: "Plaid Checking", kind: "checking", vendor: "plaid", vendorId: "acc_1" });

    equal(again.id, account.id);
  });

  test("reconcile compares the statement with the feed and the ledger", () => {
    const account = upsertAccount({
      name: "Checking",
      kind: "checking",
      ledgerAccountCode: "1010",
      openingBalanceCents: 100000,
      openingBalanceOn: "2026-12-01",
    });

    configure({}, {
      ledgerBalance: (code, asOf) => {
        return code === "1010" && asOf === "2026-12-31" ? 194475 : 0;
      },
    });

    recordTransactions(account.id, [
      { postedOn: "2026-11-30", description: "Before opening", amountCents: -999, source: "plaid", sourceId: "r0" },
      { postedOn: "2026-12-02", description: "Deposit", amountCents: 120000, source: "plaid", sourceId: "r1" },
      { postedOn: "2026-12-03", description: "Check", amountCents: -25025, source: "plaid", sourceId: "r2" },
      { postedOn: "2027-01-02", description: "Next month", amountCents: -100, source: "plaid", sourceId: "r3" },
    ]);

    const statement = addStatement({
      accountId: account.id,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      endingBalanceCents: 194975,
    });

    const first = reconcile(statement.id);

    equal(first.bankFeedBalanceCents, 194975);
    equal(first.feedDifferenceCents, 0);
    equal(first.ledgerBalanceCents, 194475);
    equal(first.ledgerDifferenceCents, 500);
    equal(first.transactions.map((t) => t.sourceId), ["r2", "r1"]);

    throws(() => {
      markReconciled(statement.id, "Ada");
    });

    configure({}, { ledgerBalance: () => 194975 });

    const done = markReconciled(statement.id, "Ada");

    equal(done.reconciledBy, "Ada");
    equal(done.reconciledAt !== null, true);

    /* A changed ending balance puts the statement back to not reconciled. */
    const changed = addStatement({
      accountId: account.id,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      endingBalanceCents: 194900,
    });

    equal(changed.id, statement.id);
    equal(changed.reconciledAt, null);
  });

  test("exportMonthCsv writes the month's transactions with the raw row", () => {
    collect();

    const account = checking();

    importCsv(account.id, WELLS_FARGO);
    importCsv(account.id, DEBIT_CREDIT.replace("2026-12-06", "2026-11-30"));

    const rows = parseCsv(exportMonthCsv(account.id, "2026-12"));

    equal(rows[0], ["postedOn", "description", "amount", "status", "source", "sourceId", "raw"]);
    equal(rows.length, 6);
    equal(rows[1].slice(0, 5), ["2026-12-01", "CHECK", "-250.25", "posted", "csv"]);
    equal(JSON.parse(rows[1][6]).checkNumber, "1042");
  });

  test("a page refuses when the app passed no authorize hook", () => {
    configure({}, {});

    throws(() => {
      loadAccounts(request({}), response);
    });
  });

  test("a hook that takes no argument is accepted and allows every action", () => {
    configure({}, { authorize: () => true });

    equal(loadAccounts(request({}), response).accounts.length, 0);
    equal(addAccount({ name: "Savings", institution: "", mask: "", kind: "savings" }).accounts.length, 1);
  });

  test("a hook that refuses Read refuses the four pages and no other action", () => {
    const account = checking();

    const statement = addStatement({
      accountId: account.id,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      endingBalanceCents: 0,
    });

    refuse(BankFeedsAction.Read);

    refused(() => loadAccounts(request({}), response));
    refused(() => loadAccount(request({ id: account.id }), response));
    refused(() => loadReconcile(request({}), response));
    refused(() => loadStatement(request({ statementId: statement.id }), response));
    
    /* An action the hook allows is not refused. */
    saveAccountSettings(account.id, { openingBalance: "10.00", openingBalanceOn: "", ledgerAccountCode: "" });
  });

  test("a hook that refuses Import refuses the CSV drop and the duplicate decision and no other action", () => {
    const account = checking();

    refuse(BankFeedsAction.Import);

    refused(() => importCsvFiles(account.id, []));
    refused(() => decideDuplicate(account.id, "none", true));
    
    /* An action the hook allows is not refused. */
    loadAccount(request({ id: account.id }), response);
  });

  test("a hook that refuses ManageAccounts refuses adding an account and saving its settings and no other action", () => {
    const account = checking();

    refuse(BankFeedsAction.ManageAccounts);

    refused(() => addAccount({ name: "Savings", institution: "", mask: "", kind: "savings" }));
    refused(() => saveAccountSettings(account.id, { openingBalance: "10.00", openingBalanceOn: "", ledgerAccountCode: "" }));
    equal(listAccounts().length, 1);
    
    /* An action the hook allows is not refused. */
    importCsvFiles(account.id, []);
  });

  test("a hook that refuses Reconcile refuses saving a statement and marking it reconciled and no other action", () => {
    const account = checking();

    const statement = addStatement({
      accountId: account.id,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      endingBalanceCents: 0,
    });

    refuse(BankFeedsAction.Reconcile);

    const form = { accountId: account.id, periodStart: "2026-11-01", periodEnd: "2026-11-30", endingBalance: "0.00" };

    refused(() => saveStatement(form));
    refused(() => markStatementReconciled(statement.id));
    
    /* An action the hook allows is not refused. */
    loadReconcile(request({}), response);
  });

  test("dropped files are imported one by one, and a file that cannot be read is refused with its reason", () => {
    configure({}, { authorize: () => {} });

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

  test("the pages render with links under the mount path", () => {
    configure({ path: "/money" }, { authorize: () => {} });

    const account = checking();

    importCsv(account.id, WELLS_FARGO);

    const statement = addStatement({
      accountId: account.id,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      endingBalanceCents: 93975,
    });

    const accounts = new Accounts({ data: loadAccounts(request({}), response) }).toHtml();

    equal(accounts.includes(`href='/money/accounts/${account.id}'`), true);
    equal(accounts.includes("$939.75"), true);

    const one = new Account({ data: loadAccount(request({ id: account.id }), response) }).toHtml();

    equal(one.includes("CUSTOMER DEPOSIT, INVOICE 7"), true);
    equal(one.includes("($250.25)"), true);

    const page = new Statement({ data: loadStatement(request({ statementId: statement.id }), response) }).toHtml();

    equal(page.includes("Mark reconciled"), true);
    equal(page.includes("href='/money/reconcile'"), true);
  });
});
