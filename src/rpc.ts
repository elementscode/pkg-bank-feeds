import { File, ValidationError } from "@elements/app";
import { authorize, bankFeedsHooks, settle } from "./configure";
import {
  AccountForm,
  AccountSettingsForm,
  BankFeedsAction,
  BankAccountKind,
  CsvFileResult,
  StatementForm,
  parseCents,
} from "./models";
import { AccountData, accountData } from "./pages/account";
import { AccountsData, accountsData } from "./pages/accounts";
import { ReconcileData, reconcileData } from "./pages/reconcile";
import { StatementData, statementData } from "./pages/statement";
import {
  addStatement,
  confirmDuplicate,
  findAccount,
  importCsv,
  markReconciled,
  rejectDuplicate,
  upsertAccount,
} from "./services";

/* The name the app gives for the current user, or "" with no hook. */
function userName(): string {
  const currentUserName = bankFeedsHooks().currentUserName;

  return currentUserName ? settle(currentUserName()) : "";
}

/**
 * Imports each dropped file into the account and returns the account page's
 * data with what was done per file. A file that cannot be read is refused
 * with its reason, and the other files are still imported.
 *
 * @rpc
 */
export function importCsvFiles(accountId: string, files: File[]): AccountData {
  authorize(BankFeedsAction.Import);

  const results: CsvFileResult[] = [];

  for (const file of files) {
    try {
      results.push({ name: file.name, result: importCsv(accountId, file.data), error: "" });
    }
    catch (err) {
      if (!(err instanceof ValidationError)) {
        throw err;
      }

      results.push({ name: file.name, result: null, error: err.message });
    }
  }

  return accountData(accountId, results);
}

/**
 * Records a person's decision on a held row. `same` true keeps the row out
 * as a duplicate. `same` false stores it as its own transaction.
 *
 * @rpc
 */
export function decideDuplicate(accountId: string, duplicateId: string, same: boolean): AccountData {
  authorize(BankFeedsAction.Import);

  if (same) {
    confirmDuplicate(duplicateId, userName());
  }
  else {
    rejectDuplicate(duplicateId, userName());
  }

  return accountData(accountId);
}

/** @rpc */
export function addAccount(form: AccountForm): AccountsData {
  authorize(BankFeedsAction.ManageAccounts);

  if (form.name.trim() === "") {
    throw new ValidationError("Give the account a name.");
  }

  if (form.kind !== "checking" && form.kind !== "savings" && form.kind !== "card") {
    throw new ValidationError("An account is checking, savings or card.");
  }

  upsertAccount({
    name: form.name.trim(),
    institution: form.institution.trim(),
    mask: form.mask.trim(),
    kind: form.kind as BankAccountKind,
  });

  return accountsData();
}

/** @rpc */
export function saveAccountSettings(accountId: string, form: AccountSettingsForm): AccountData {
  authorize(BankFeedsAction.ManageAccounts);

  const openingBalanceCents = parseCents(form.openingBalance === "" ? "0" : form.openingBalance);

  if (openingBalanceCents === null) {
    throw new ValidationError("The opening balance is not an amount.");
  }

  const account = findAccount(accountId);

  upsertAccount({
    id: account.id,
    name: account.name,
    kind: account.kind,
    openingBalanceCents,
    openingBalanceOn: form.openingBalanceOn === "" ? null : form.openingBalanceOn,
    ledgerAccountCode: form.ledgerAccountCode.trim(),
  });

  return accountData(accountId);
}

/** @rpc */
export function saveStatement(form: StatementForm): ReconcileData {
  authorize(BankFeedsAction.Reconcile);

  const endingBalanceCents = parseCents(form.endingBalance);

  if (endingBalanceCents === null) {
    throw new ValidationError("The ending balance is not an amount.");
  }

  if (form.accountId === "" || form.periodStart === "" || form.periodEnd === "") {
    throw new ValidationError("Pick the account and both dates of the statement period.");
  }

  addStatement({
    accountId: form.accountId,
    periodStart: form.periodStart,
    periodEnd: form.periodEnd,
    endingBalanceCents,
  });

  return reconcileData();
}

/**
 * Marks the statement reconciled by the current user.
 *
 * @rpc
 */
export function markStatementReconciled(statementId: string): StatementData {
  authorize(BankFeedsAction.Reconcile);
  markReconciled(statementId, userName());

  return statementData(statementId);
}
