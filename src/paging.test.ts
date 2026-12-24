import { Request, Response, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { BankAccountKind } from "./models";
import loadAccount from "./pages/account";
import { Account } from "./pages/account/template";
import { PAGE_SIZE, listTransactions, pageTransactions, recordTransactions, upsertAccount } from "./services";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

const response = {} as Response;

/* A request for an account's page with a query. */
function request(id: string, query: Record<string, string> = {}): Request {
  return { params: { id }, query } as unknown as Request;
}

/**
 * An account with 120 posted transactions. Eighty are on one day, so their
 * order is decided by when they were stored and by their id. Every fourth
 * is a coffee, and the others are rent.
 */
function accountWithTransactions(): string {
  const account = upsertAccount({ name: "Checking", kind: BankAccountKind.Checking, institution: "Test Bank", mask: "0001" });
  const rows = [];

  for (let n = 0; n < 120; n += 1) {
    rows.push({
      postedOn: n < 80 ? "2026-12-01" : `2026-12-${String(2 + (n % 20)).padStart(2, "0")}`,
      description: n % 4 === 0 ? `COFFEE CART ${n}` : `RENT ${n}`,
      amountCents: -500 - n,
      vendor: "testbank",
      vendorId: `t_${n}`,
    });
  }

  recordTransactions(account.id, rows);

  return account.id;
}

test("bank feeds paging", () => {
  test("the pages of an account's transactions hold every transaction once, in the order of the whole list", () => {
    session.login(SIGNED_IN);

    configure();

    const accountId = accountWithTransactions();
    const first = pageTransactions(accountId);

    equal(first.total, 120);
    equal(first.pages, 3);
    equal(first.page, 1);
    equal(first.transactions.length, PAGE_SIZE);

    const paged: string[] = [];

    for (let page = 1; page <= first.pages; page += 1) {
      paged.push(...pageTransactions(accountId, "", page).transactions.map((each) => each.id));
    }

    equal(new Set(paged).size, 120);
    equal(paged, listTransactions({ accountId }).map((each) => each.id));
    equal(pageTransactions(accountId, "", 2).transactions.map((each) => each.id), paged.slice(50, 100));
  });

  test("a page after the last page is the last page, and another account's transactions are not counted", () => {
    session.login(SIGNED_IN);

    configure();

    const accountId = accountWithTransactions();
    const other = upsertAccount({ name: "Savings", kind: BankAccountKind.Savings, institution: "Test Bank", mask: "0002" });

    recordTransactions(other.id, [{ postedOn: "2026-12-01", description: "COFFEE CART", amountCents: -500, vendor: "testbank", vendorId: "o_1" }]);

    const beyond = pageTransactions(accountId, "", 99);

    equal(beyond.page, 3);
    equal(beyond.transactions.length, 20);
    equal(pageTransactions(accountId, "coffee").total, 30);
    equal(pageTransactions(other.id).total, 1);
  });

  test("the search keeps the transactions whose description contains the text, in any case, and reads % as itself", () => {
    session.login(SIGNED_IN);

    configure();

    const accountId = accountWithTransactions();

    equal(pageTransactions(accountId, "coffee cart").total, 30);
    equal(pageTransactions(accountId, " RENT ").total, 90);
    equal(pageTransactions(accountId, "rent 119").total, 1);
    equal(pageTransactions(accountId, "%").total, 0);
    equal(pageTransactions(accountId, "rent", 2).transactions.every((each) => each.description.startsWith("RENT")), true);
  });

  test("the account page reads the search and the page from the query and links each page", () => {
    session.login(SIGNED_IN);

    configure({}, { authorize: () => true });

    const accountId = accountWithTransactions();
    const data = loadAccount(request(accountId, { q: "rent", page: "2" }), response);

    equal(data.text, "rent");
    equal(data.total, 90);
    equal(data.page, 2);
    equal(data.pages, 2);
    equal(data.transactions.length, 40);

    const html = new Account({ data, links: { accounts: "/t-accounts", reconcile: "/t-reconcile" } }).toHtml();

    /* A page link is a query on the page the browser is on, with the search. */
    equal(html.includes("href='?q=rent&amp;page=1#transactions'"), true);
    equal(html.includes("90 transactions"), true);

    const plain = loadAccount(request(accountId), response);

    equal(plain.total, 120);
    equal(plain.page, 1);
    equal(plain.transactions.length, PAGE_SIZE);
  });
});
