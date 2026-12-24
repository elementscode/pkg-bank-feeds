import { NotFoundError, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { BankAccountKind, DuplicateStatus } from "./models";
import { decideDuplicate } from "./rpc";
import { importCsv, listPossibleDuplicates, listTransactions, recordTransactions, upsertAccount } from "./services";

/** Whether the call throws a NotFoundError. */
async function notFound(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof NotFoundError;
  }

  return false;
}

test("a held row and its account", () => {
  test("decideDuplicate refuses a held row of another account than the one it names, and decides nothing", async () => {
    session.login("00000000-0000-4000-8000-0000000000aa");
    configure({}, { authorize: () => true });

    const checking = upsertAccount({ name: "Checking", kind: BankAccountKind.Checking, institution: "Test Bank", mask: "0001" });
    const savings = upsertAccount({ name: "Savings", kind: BankAccountKind.Savings, institution: "Test Bank", mask: "0002" });

    /* A row from a vendor, then the same row in a CSV file: the CSV row is held as a possible duplicate. */
    recordTransactions(checking.id, [
      { postedOn: "2026-12-03", description: "Coffee Cart", amountCents: -500, vendor: "plaid", vendorId: "c1" },
    ]);

    importCsv(checking.id, "Date,Description,Amount\n12/03/2026,COFFEE CART 114,-5.00\n");

    const held = listPossibleDuplicates(checking.id);

    equal(held.map((each) => each.status), [DuplicateStatus.Open]);

    /* The id of the row held for Checking, sent with the id of Savings. */
    equal(await notFound(() => decideDuplicate(savings.id, held[0].id, false)), true);
    equal(await notFound(() => decideDuplicate(savings.id, held[0].id, true)), true);
    equal(listPossibleDuplicates(checking.id).map((each) => each.status), [DuplicateStatus.Open]);
    equal(listTransactions({ accountId: checking.id }).length, 1);
    equal(listTransactions({ accountId: savings.id }).length, 0);

    /* With its own account the decision is recorded. */
    const data = await decideDuplicate(checking.id, held[0].id, false);

    equal(data.duplicates.length, 0);
    equal(listTransactions({ accountId: checking.id }).length, 2);
  });
});
