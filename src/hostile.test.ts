import { File, ValidationError, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { parseCsv, parseDate, readBankCsv } from "./csv";
import { BankAccountKind, parseCents } from "./models";
import { importCsvFiles } from "./rpc";
import { MAX_CSV_BYTES, MAX_FILE_NAME_LENGTH, fileNameOf, importCsv, listTransactions, upsertAccount } from "./services";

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

  test("a dropped file's name is shown as text of at most 255 characters, with no control character and no path separator", async () => {
    session.login("00000000-0000-4000-8000-0000000000aa");
    configure({}, { authorize: () => true });

    equal(MAX_FILE_NAME_LENGTH, 255);
    equal(fileNameOf("../../etc/cron.d/x"), "....etccron.dx");
    equal(fileNameOf("C:\\Windows\\system32\\x.csv"), "C:Windowssystem32x.csv");
    equal(fileNameOf("/tmp/elements-bank-absolute"), "tmpelements-bank-absolute");
    equal(fileNameOf("bank\r\nSet-Cookie: a=b\u0000\u001b[2J\u007f\u0085.csv"), "bankSet-Cookie: a=b[2J.csv");
    equal(fileNameOf("Konto März 2026.csv"), "Konto März 2026.csv");
    equal(fileNameOf("a".repeat(200_000)).length, 255);
    equal(fileNameOf(undefined as unknown as string), "");

    const account = upsertAccount({ name: "Checking", institution: null, mask: null, kind: BankAccountKind.Checking });
    const data = new TextEncoder().encode("Date,Description,Amount\n12/01/2026,Coffee,-4.50\n");

    const page = await importCsvFiles(account.id, [
      { name: `../../etc/x\n${"n".repeat(400)}.csv`, data } as File,
      { name: "..\\..\\notes\u0007.csv", data: new TextEncoder().encode("Name,Amount\nRent,900.00\n") } as File,
    ]);

    equal(page.results.map((each) => [each.name, each.error]), [
      [`....etcx${"n".repeat(247)}`, ""],
      ["....notes.csv", "The file has no date column."],
    ]);
  });

  test("a column named __proto__ is kept as a cell of the row, in the file and in the stored row", async () => {
    session.login("00000000-0000-4000-8000-0000000000aa");
    configure({}, { authorize: () => true });

    const text = "Date,Description,Amount,__proto__,constructor\n12/01/2026,Coffee,-4.50,kept,also kept\n";
    const raw = readBankCsv(text).rows[0].raw;

    equal(Object.keys(raw), ["Date", "Description", "Amount", "__proto__", "constructor"]);
    equal(Object.entries(raw).filter(([name]) => name === "__proto__"), [["__proto__", "kept"]]);
    equal(Object.getPrototypeOf(raw) === Object.prototype, true);

    const account = upsertAccount({ name: "Checking", institution: null, mask: null, kind: BankAccountKind.Checking });

    await importCsv(account.id, text);

    const stored = listTransactions({ accountId: account.id })[0].raw as Record<string, string>;

    equal(Object.entries(stored).filter(([name]) => name === "__proto__" || name === "constructor"), [
      ["__proto__", "kept"],
      ["constructor", "also kept"],
    ]);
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
