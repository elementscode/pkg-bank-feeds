import { File, ValidationError, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { parseCsv, parseDate, readBankCsv } from "./csv";
import { BankAccountKind, parseCents } from "./models";
import { importCsvFiles } from "./rpc";
import { MAX_CSV_BYTES, importCsv, listTransactions, upsertAccount } from "./services";

/*
 * Files a person could send to stall or fill the server. Each test
 * finishes inside the normal run of the tests: none compares a time with a
 * clock.
 */

/* The message of the ValidationError a function throws, or "" when it throws none. */
async function refusal(run: () => unknown): Promise<string> {
  try {
    await run();
  }
  catch (error) {
    return error instanceof ValidationError ? error.message : "";
  }

  return "";
}

test("hostile input", () => {
  test("a CSV file of more than 5 MB is refused before it is read, and nothing is stored", async () => {
    session.login("00000000-0000-4000-8000-0000000000aa");
    configure({}, { authorize: () => true });

    const account = upsertAccount({ name: "Checking", institution: null, mask: null, kind: BankAccountKind.Checking });
    const row = "12/01/2026,Coffee,-4.50\n";
    const text = `Date,Description,Amount\n${row.repeat(Math.ceil(MAX_CSV_BYTES / row.length))}`;
    const bytes = new TextEncoder().encode(text);

    equal(MAX_CSV_BYTES, 5_000_000);
    equal(bytes.length > MAX_CSV_BYTES, true);
    equal(await refusal(() => importCsv(account.id, bytes)), "The file is larger than 5 MB.");
    equal(await refusal(() => importCsv(account.id, text)), "The file is larger than 5 MB.");

    const data = await importCsvFiles(account.id, [{ name: "large.csv", data: bytes } as File]);

    equal(data.results.map((each) => [each.name, each.result, each.error]), [["large.csv", null, "The file is larger than 5 MB."]]);
    equal(listTransactions({ accountId: account.id }).length, 0);
  });

  test("200,000 characters of quotes, commas, digits or spaces are read once", () => {
    equal(parseCsv('"'.repeat(200_001)).length, 1);
    equal(parseCsv(",".repeat(200_000))[0].length, 200_001);
    equal(parseDate(`${"1".repeat(200_000)}/`), null);
    equal(parseDate(`2026-${"1".repeat(200_000)}`), null);
    equal(parseCents(`${"1".repeat(200_000)}x`), null);
    equal(parseCents(`${".".repeat(200_000)}`), null);
    equal(readBankCsv(`Date,Description,Amount\n12/01/2026,${" x".repeat(100_000)},1.00`).rows[0].amountCents, 100);
  });
});
