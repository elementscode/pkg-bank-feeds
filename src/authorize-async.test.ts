import { ForbiddenError, Request, Response, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { BankAccountKind } from "./models";
import loadAccount from "./pages/account";
import loadAccounts from "./pages/accounts";
import loadReconcile from "./pages/reconcile";
import loadStatement from "./pages/statement";
import {
  addAccount,
  decideDuplicate,
  importCsvFiles,
  markStatementReconciled,
  saveAccountSettings,
  saveStatement,
} from "./rpc";
import { listAccounts, listStatements, upsertAccount } from "./services";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

const NO_ID = "00000000-0000-4000-8000-000000000000";

const REQ = { params: { id: NO_ID, statementId: NO_ID }, query: {} } as unknown as Request;
const RES = {} as Response;

const REFUSED = "refused after a wait";

/** Whether the call throws a ForbiddenError, the error the package throws when the hook does not return true. */
async function forbidden(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof ForbiddenError;
  }

  return false;
}

/** The message of what the call throws, or "" when it throws nothing. */
async function thrown(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    return (error as Error).message;
  }

  return "";
}

/* The tests are nested in one block so they run one after another: they
   share the hooks that configure() sets. */
test("an async authorize hook", () => {
  test("a hook that refuses after a wait refuses every page and every rpc function, and nothing is written", async () => {
    session.login(SIGNED_IN);

    const account = upsertAccount({ name: "Checking", institution: null, mask: null, kind: BankAccountKind.Checking });

    // A hook that reads the user's roles from the database answers late.
    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        throw new Error(REFUSED);
      },
    });

    equal(await thrown(() => loadAccounts(REQ, RES)), REFUSED);
    equal(await thrown(() => loadAccount(REQ, RES)), REFUSED);
    equal(await thrown(() => loadReconcile(REQ, RES)), REFUSED);
    equal(await thrown(() => loadStatement(REQ, RES)), REFUSED);

    equal(await thrown(() => importCsvFiles(account.id, [])), REFUSED);
    equal(await thrown(() => decideDuplicate(account.id, NO_ID, true)), REFUSED);

    equal(
      await thrown(() => addAccount({ name: "Savings", institution: "", mask: "", kind: BankAccountKind.Savings })),
      REFUSED,
    );

    equal(
      await thrown(() => {
        return saveAccountSettings(account.id, { openingBalance: "100.00", openingBalanceOn: "", ledgerAccountId: "" });
      }),
      REFUSED,
    );

    equal(
      await thrown(() => {
        return saveStatement({
          accountId: account.id,
          periodStartsOn: "2026-12-01",
          periodEndsOn: "2026-12-31",
          endingBalance: "100.00",
        });
      }),
      REFUSED,
    );

    equal(await thrown(() => markStatementReconciled(NO_ID)), REFUSED);

    const accounts = listAccounts();

    equal(accounts.map((each) => each.name), ["Checking"]);
    equal(accounts[0].openingBalanceCents, 0);
    equal(listStatements().length, 0);
  });

  test("a hook that returns nothing refuses", async () => {
    session.login(SIGNED_IN);

    // A hook written for the old rule, where only a throw refused, allows nothing.
    configure({}, { authorize: (() => {}) as unknown as () => boolean });

    equal(await forbidden(() => loadAccounts(REQ, RES)), true);
  });

  test("an async hook that returns true allows", async () => {
    session.login(SIGNED_IN);

    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    equal(await thrown(() => loadAccounts(REQ, RES)), "");
  });

  test("an async hook that returns false refuses", async () => {
    session.login(SIGNED_IN);

    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    equal(await forbidden(() => loadAccounts(REQ, RES)), true);
  });
});
