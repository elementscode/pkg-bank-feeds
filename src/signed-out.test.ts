import { AuthError, Request, Response, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { BankAccountKind } from "./models";
import loadAccount from "./pages/account";
import loadAccounts from "./pages/accounts";
import loadReconcile from "./pages/reconcile";
import loadStatement from "./pages/statement";
import * as rpc from "./rpc";
import { addStatement, listAccounts, listStatements, listTransactions, upsertAccount } from "./services";

const NO_ID = "00000000-0000-4000-8000-000000000000";
const RES = {} as Response;

/** Whether the call throws an AuthError, the error a missing sign-in gives. */
async function needsSignIn(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof AuthError;
  }

  return false;
}

test("nobody signed in", () => {
  test("with a hook that allows everything, every page and every rpc function refuses and nothing is written", async () => {
    const account = upsertAccount({ name: "Checking", institution: null, mask: null, kind: BankAccountKind.Checking });

    const statement = addStatement({
      accountId: account.id,
      periodStartsOn: "2026-12-01",
      periodEndsOn: "2026-12-31",
      endingBalanceCents: 0,
    });

    const req = { params: { id: account.id, statementId: statement.id }, query: {} } as unknown as Request;
    const csv = { name: "bank.csv", data: new TextEncoder().encode("Date,Description,Amount\n12/01/2026,Coffee,-4.50\n") };
    let asked = 0;

    configure({}, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    equal(session.isLoggedIn(), false);

    /* One row for each page's load. */
    const pages: Record<string, () => unknown> = {
      accounts: () => loadAccounts(req, RES),
      account: () => loadAccount(req, RES),
      reconcile: () => loadReconcile(req, RES),
      statement: () => loadStatement(req, RES),
    };

    /* One row for each function src/rpc.ts exports. The names are compared with the module's below. */
    const calls: Record<string, () => unknown> = {
      importCsvFiles: () => rpc.importCsvFiles(account.id, [csv as never]),
      decideDuplicate: () => rpc.decideDuplicate(account.id, NO_ID, true),
      addAccount: () => rpc.addAccount({ name: "Savings", institution: "", mask: "", kind: BankAccountKind.Savings }),
      saveAccountSettings: () => {
        return rpc.saveAccountSettings(account.id, { openingBalance: "100.00", openingBalanceOn: "", ledgerAccountId: "" });
      },
      saveStatement: () => {
        return rpc.saveStatement({
          accountId: account.id,
          periodStartsOn: "2027-01-01",
          periodEndsOn: "2027-01-31",
          endingBalance: "100.00",
        });
      },
      markStatementReconciled: () => rpc.markStatementReconciled(statement.id),
    };

    equal(Object.keys(calls).sort(), Object.keys(rpc).sort());

    for (const [name, call] of [...Object.entries(pages), ...Object.entries(calls)]) {
      equal([name, await needsSignIn(call)], [name, true]);
    }

    equal(asked, 0);
    equal(listAccounts().map((each) => [each.name, each.openingBalanceCents]), [["Checking", 0]]);
    equal(listTransactions({ accountId: account.id }).length, 0);
    equal(listStatements().map((each) => each.statement.reconciledAt), [null]);
  });

  test("the same calls are allowed once a user is signed in", async () => {
    const account = upsertAccount({ name: "Checking", institution: null, mask: null, kind: BankAccountKind.Checking });
    const req = { params: { id: account.id }, query: {} } as unknown as Request;

    configure({}, { authorize: () => true });
    session.login(NO_ID);

    equal(await needsSignIn(() => loadAccount(req, RES)), false);
    equal((await loadAccounts(req, RES)).accounts.length, 1);
  });
});
