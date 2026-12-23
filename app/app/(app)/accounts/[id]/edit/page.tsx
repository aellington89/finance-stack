import { notFound } from "next/navigation";
import { getAccountById, getAccountTypes } from "@/lib/queries/accounts";
import {
  getBalanceTransferCandidates,
  getBalanceTransfersForAccount,
} from "@/lib/queries/balance-transfers";
import { isLiabilityCategory } from "@/lib/queries/liability-categories";
import { getLiabilityTerms } from "@/lib/queries/liability-terms";
import { getRecurringToday } from "@/lib/queries/recurring-transactions";
import { parseEntityId } from "@/lib/validations/id";
import { AccountForm } from "@/components/accounts/account-form";
import { DeleteAccountDialog } from "@/components/accounts/delete-account-dialog";
import { BalanceTransfersCard } from "@/components/accounts/balance-transfers-card";
import { RatesAndLimitsCard } from "@/components/accounts/rates-and-limits-card";
import {
  createBalanceTransfer,
  deleteBalanceTransfer,
  updateBalanceTransfer,
} from "@/lib/actions/balance-transfer";
import { deleteLiabilityTerms, saveLiabilityTerms } from "@/lib/actions/liability-terms";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const dynamic = "force-dynamic";

/**
 * What only a liability account's page shows. Today is read once, and the terms
 * in force and the dialog's dates both count from it: a second read could fall
 * the other side of midnight.
 */
async function getLiabilitySections(accountId: number) {
  const [transfers, candidates, { today, endsAt }] = await Promise.all([
    getBalanceTransfersForAccount(accountId),
    getBalanceTransferCandidates(accountId),
    getRecurringToday(),
  ]);
  return { transfers, candidates, today, endsAt, terms: await getLiabilityTerms(accountId, today) };
}

export default async function EditAccountPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // Not just a tidy-up of `Number(id)` (Issue #179): that guard passed "1.5"
  // and "Infinity" through to getAccountById(), where they bind to an integer
  // column and raise 22P02 — an error boundary where this should be a 404.
  const accountId = parseEntityId(id);
  if (accountId === null) notFound();

  const [account, accountTypes] = await Promise.all([
    getAccountById(accountId),
    getAccountTypes(),
  ]);

  if (!account) notFound();

  // Rates and limits (Issue #608) and balance transfers (Issue #417) are
  // liability concepts: neither section is rendered for an asset account, and
  // the actions refuse one regardless.
  const liability = isLiabilityCategory(account.accountTypeCategoryId)
    ? await getLiabilitySections(accountId)
    : null;

  return (
    <div className="p-6 max-w-2xl mx-auto space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Edit Account</CardTitle>
          <DeleteAccountDialog
            accountId={account.accountId}
            accountName={account.accountName}
            hasRatesAndLimits={liability !== null && liability.terms.history.length > 0}
          />
        </CardHeader>
        <CardContent>
          <AccountForm accountTypes={accountTypes} account={account} />
        </CardContent>
      </Card>

      {liability && (
        <>
          <RatesAndLimitsCard
            accountId={account.accountId}
            openedDate={account.openedDate}
            closedDate={account.closedDate}
            today={liability.today}
            todayEndsAt={liability.endsAt}
            terms={liability.terms}
            saveAction={saveLiabilityTerms}
            deleteAction={deleteLiabilityTerms}
          />
          <BalanceTransfersCard
            accountId={account.accountId}
            transfers={liability.transfers}
            candidates={liability.candidates}
            createAction={createBalanceTransfer}
            updateAction={updateBalanceTransfer}
            deleteAction={deleteBalanceTransfer}
          />
        </>
      )}
    </div>
  );
}
