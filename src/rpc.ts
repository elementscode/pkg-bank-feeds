import { File, ForbiddenError, NotFoundError, ValidationError } from "@elements/app";
import { actingUserId, authorize, ledgerAccountOptions } from "./configure";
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
  fileNameOf,
  findAccount,
  importCsv,
  isHeldForAccount,
  markReconciled,
  rejectDuplicate,
  upsertAccount,
} from "./services";

/*
 * Every function here writes and then returns the data of the page it was
 * called from: the account's balance and transactions, the accounts, the
 * statements. So each asks for its own action and for BankFeedsAction.Read
 * before it reads or writes anything, and a person who may import or
 * reconcile and may not read gets neither the write nor the data.
 */

/* What a person typed in an optional field, or null when it was left empty. */
function typed(text: string): string | null {
  const trimmed = text.trim();

  return trimmed === "" ? null : trimmed;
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
  authorize(BankFeedsAction.Read);

  const results: CsvFileResult[] = [];

  for (const file of files) {
    /* The name the browser sent is shown as text and nothing more: it is cleaned before it goes back to the page. */
    const name = fileNameOf(file.name);

    try {
      results.push({ name, result: importCsv(accountId, file.data), error: "" });
    }
    catch (err) {
      if (!(err instanceof ValidationError)) {
        throw err;
      }

      results.push({ name, result: null, error: err.message });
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
  authorize(BankFeedsAction.Read);

  /* The row is one of the account the page shows, or the id did not come from that page. */
  if (!isHeldForAccount(duplicateId, accountId)) {
    throw new NotFoundError("No possible duplicate has that id.");
  }

  if (same) {
    confirmDuplicate(duplicateId, actingUserId());
  }
  else {
    rejectDuplicate(duplicateId, actingUserId());
  }

  return accountData(accountId);
}

/** @rpc */
export function addAccount(form: AccountForm): AccountsData {
  authorize(BankFeedsAction.ManageAccounts);
  authorize(BankFeedsAction.Read);

  if (form.name.trim() === "") {
    throw new ValidationError("Give the account a name.");
  }

  if (!Object.values(BankAccountKind).includes(form.kind)) {
    throw new ValidationError("An account is checking, savings or card.");
  }

  upsertAccount({
    name: form.name.trim(),
    institution: typed(form.institution),
    mask: typed(form.mask),
    kind: form.kind,
  });

  return accountsData();
}

/** @rpc */
export function saveAccountSettings(accountId: string, form: AccountSettingsForm): AccountData {
  authorize(BankFeedsAction.ManageAccounts);
  authorize(BankFeedsAction.Read);

  const openingBalanceCents = parseCents(form.openingBalance === "" ? "0" : form.openingBalance);

  if (openingBalanceCents === null) {
    throw new ValidationError("The opening balance is not an amount.");
  }

  const ledgerAccountId = typed(form.ledgerAccountId);

  const account = findAccount(accountId);

  /*
   * A bank account is set to a ledger account only from the list the app's
   * `ledgerAccounts` hook gives: the form's select holds that list, so an id
   * that is not in it did not come from the form. It is refused before
   * anything is written, because reconcile would read that ledger account's
   * balance for this bank account. With no hook there is no list, so every
   * id is refused: an app that links bank accounts to ledger accounts passes
   * the hook. An empty value, which means not linked, is always taken. With
   * no hook the form sends the id the account already has back as text, and
   * that one id is taken, because it changes nothing.
   */
  if (ledgerAccountId !== null) {
    const offered = ledgerAccountOptions();
    const unchanged = offered === null && ledgerAccountId === account.ledgerAccountId;

    if (!unchanged && !(offered ?? []).some((each) => each.id === ledgerAccountId)) {
      throw new ForbiddenError();
    }
  }

  upsertAccount({
    id: account.id,
    name: account.name,
    kind: account.kind,
    openingBalanceCents,
    openingBalanceOn: form.openingBalanceOn === "" ? null : form.openingBalanceOn,
    ledgerAccountId,
  });

  return accountData(accountId);
}

/** @rpc */
export function saveStatement(form: StatementForm): ReconcileData {
  authorize(BankFeedsAction.Reconcile);
  authorize(BankFeedsAction.Read);

  const endingBalanceCents = parseCents(form.endingBalance);

  if (endingBalanceCents === null) {
    throw new ValidationError("The ending balance is not an amount.");
  }

  if (form.accountId === "" || form.periodStartsOn === "" || form.periodEndsOn === "") {
    throw new ValidationError("Pick the account and both dates of the statement period.");
  }

  addStatement({
    accountId: form.accountId,
    periodStartsOn: form.periodStartsOn,
    periodEndsOn: form.periodEndsOn,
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
  authorize(BankFeedsAction.Read);
  markReconciled(statementId, actingUserId());

  return statementData(statementId);
}
