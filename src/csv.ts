import { ValidationError } from "@elements/app";
import { parseCents } from "./models";

/** One transaction row read from a bank's CSV file. */
export interface CsvRow {
  postedOn: string;
  description: string;
  amountCents: number;
  pending: boolean;

  /** The cells of the row, keyed by column name. */
  raw: Record<string, string>;
}

export interface CsvFile {
  /** "wells-fargo", "header" or "columns". */
  layout: string;
  rows: CsvRow[];
}

/**
 * Splits CSV text into rows of cells. A cell in double quotes can hold
 * commas, line breaks and a doubled quote for one quote. Empty lines are
 * left out.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  function endRow(): void {
    row.push(cell);
    cell = "";

    if (row.length > 1 || row[0].trim() !== "") {
      rows.push(row);
    }

    row = [];
  }

  for (; i < text.length; i++) {
    const ch = text[i];

    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      }
      else if (ch === '"') {
        quoted = false;
      }
      else {
        cell += ch;
      }
    }
    else if (ch === '"') {
      quoted = true;
    }
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    }
    else if (ch === "\n") {
      endRow();
    }
    else if (ch !== "\r") {
      cell += ch;
    }
  }

  if (cell !== "" || row.length > 0) {
    endRow();
  }

  return rows;
}

function twoDigits(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/**
 * Reads a date as banks write it, "12/17/2026", "12/17/26" or
 * "2026-12-17", and returns "2026-12-17". Returns null when the text is not
 * a date.
 */
export function parseDate(text: string): string | null {
  const trimmed = text.trim();
  let year = 0;
  let month = 0;
  let day = 0;
  let match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(trimmed);

  if (match) {
    month = Number(match[1]);
    day = Number(match[2]);
    year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  }
  else {
    match = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(trimmed);

    if (!match) {
      return null;
    }

    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  return `${year}-${twoDigits(month)}-${twoDigits(day)}`;
}

/* A header cell compared without case, spaces or punctuation. */
function headerKey(cell: string): string {
  return cell.toLowerCase().replace(/[^a-z0-9#]/g, "");
}

const DATE_NAMES = ["posteddate", "postingdate", "postdate", "date", "transactiondate", "transdate"];
const DESCRIPTION_NAMES = ["description", "transactiondescription", "memo", "payee", "name", "details", "merchant"];
const AMOUNT_NAMES = ["amount", "transactionamount"];
const DEBIT_NAMES = ["debit", "debits", "debitamount", "withdrawal", "withdrawals", "moneyout"];
const CREDIT_NAMES = ["credit", "credits", "creditamount", "deposit", "deposits", "moneyin"];
const STATUS_NAMES = ["status"];

/* The index of the first column whose header is one of the names, in the order of the names. */
function findColumn(header: string[], names: string[]): number {
  for (const name of names) {
    const index = header.indexOf(name);

    if (index >= 0) {
      return index;
    }
  }

  return -1;
}

function rowError(line: number, message: string): ValidationError {
  return new ValidationError(`Row ${line}: ${message}`);
}

/* A file whose first row names its columns. */
function readWithHeader(cells: string[][]): CsvRow[] {
  const names = cells[0].map((cell) => cell.trim());
  const header = names.map(headerKey);
  const date = findColumn(header, DATE_NAMES);
  const description = findColumn(header, DESCRIPTION_NAMES);
  const amount = findColumn(header, AMOUNT_NAMES);
  const debit = findColumn(header, DEBIT_NAMES);
  const credit = findColumn(header, CREDIT_NAMES);
  const status = findColumn(header, STATUS_NAMES);

  if (date < 0) {
    throw new ValidationError("The file has no date column.");
  }

  if (description < 0) {
    throw new ValidationError("The file has no description column.");
  }

  if (amount < 0 && debit < 0 && credit < 0) {
    throw new ValidationError("The file has no amount column, and no debit or credit column.");
  }

  const rows: CsvRow[] = [];

  for (let i = 1; i < cells.length; i++) {
    const row = cells[i];
    const postedOn = parseDate(row[date] ?? "");

    if (!postedOn) {
      throw rowError(i + 1, `"${row[date] ?? ""}" is not a date.`);
    }

    let amountCents: number | null = null;

    if (amount >= 0) {
      amountCents = parseCents(row[amount] ?? "");
    }
    else {
      /* A debit column holds money leaving the account and a credit column
         money arriving, each written without a sign. */
      const out = debit >= 0 && (row[debit] ?? "").trim() !== "" ? parseCents(row[debit]) : 0;
      const into = credit >= 0 && (row[credit] ?? "").trim() !== "" ? parseCents(row[credit]) : 0;

      if (out !== null && into !== null) {
        amountCents = Math.abs(into) - Math.abs(out);
      }
    }

    if (amountCents === null) {
      throw rowError(i + 1, "the amount is not a number.");
    }

    const raw: Record<string, string> = {};

    names.forEach((name, index) => {
      raw[name === "" ? `column${index + 1}` : name] = row[index] ?? "";
    });

    rows.push({
      postedOn,
      description: (row[description] ?? "").trim(),
      amountCents,
      pending: status >= 0 && (row[status] ?? "").trim().toLowerCase() === "pending",
      raw,
    });
  }

  return rows;
}

/*
 * The Wells Fargo download has no header row. Its five columns are the
 * date, the amount, an asterisk, the check number and the description.
 */
function isWellsFargo(first: string[]): boolean {
  return first.length === 5
    && parseDate(first[0]) !== null
    && parseCents(first[1]) !== null
    && first[2].trim() === "*";
}

function readWellsFargo(cells: string[][]): CsvRow[] {
  return cells.map((row, i) => {
    const postedOn = parseDate(row[0] ?? "");
    const amountCents = parseCents(row[1] ?? "");

    if (!postedOn) {
      throw rowError(i + 1, `"${row[0] ?? ""}" is not a date.`);
    }

    if (amountCents === null) {
      throw rowError(i + 1, "the amount is not a number.");
    }

    return {
      postedOn,
      description: (row[4] ?? "").trim(),
      amountCents,
      pending: false,
      raw: {
        date: row[0] ?? "",
        amount: row[1] ?? "",
        flag: row[2] ?? "",
        checkNumber: row[3] ?? "",
        description: row[4] ?? "",
      },
    };
  });
}

/*
 * A file with no header row that is not the Wells Fargo download. The date
 * is the first column that holds a date, the amount is the first other
 * column that holds a number with a decimal point, and the description is
 * the longest of the remaining cells.
 */
function readColumns(cells: string[][]): CsvRow[] {
  const first = cells[0];
  const date = first.findIndex((cell) => parseDate(cell) !== null);
  const amount = first.findIndex((cell, index) => index !== date && cell.includes(".") && parseCents(cell) !== null);
  let description = -1;

  first.forEach((cell, index) => {
    if (index === date || index === amount) {
      return;
    }

    if (description < 0 || cell.trim().length > first[description].trim().length) {
      description = index;
    }
  });

  if (date < 0 || amount < 0 || description < 0) {
    throw new ValidationError("The file has no header row, and its columns are not a date, an amount and a description.");
  }

  return cells.map((row, i) => {
    const postedOn = parseDate(row[date] ?? "");
    const amountCents = parseCents(row[amount] ?? "");

    if (!postedOn) {
      throw rowError(i + 1, `"${row[date] ?? ""}" is not a date.`);
    }

    if (amountCents === null) {
      throw rowError(i + 1, "the amount is not a number.");
    }

    const raw: Record<string, string> = {};

    row.forEach((cell, index) => {
      raw[`column${index + 1}`] = cell;
    });

    return {
      postedOn,
      description: (row[description] ?? "").trim(),
      amountCents,
      pending: false,
      raw,
    };
  });
}

/**
 * Reads a bank's CSV download. The layout is found from the file: the Wells
 * Fargo download with no header row, a file whose header row names a date,
 * a description and an amount (or a debit and a credit column), or a file
 * with no header whose columns can be told apart. A file that is none of
 * these is refused with the reason.
 */
export function readBankCsv(text: string): CsvFile {
  const cells = parseCsv(text);

  if (cells.length === 0) {
    throw new ValidationError("The file is empty.");
  }

  const first = cells[0];

  if (isWellsFargo(first)) {
    return { layout: "wells-fargo", rows: readWellsFargo(cells) };
  }

  if (first.some((cell) => parseDate(cell) !== null)) {
    return { layout: "columns", rows: readColumns(cells) };
  }

  return { layout: "header", rows: readWithHeader(cells) };
}

/* Quotes a cell when it holds a comma, a quote or a line break. */
function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }

  return value;
}

/** Writes rows of cells as CSV text, one line per row. */
export function writeCsv(rows: string[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}
