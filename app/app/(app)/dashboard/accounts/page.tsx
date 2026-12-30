import { getAccountBalances } from "@/lib/queries/accounts";
import { ensureTodayBalances } from "@/lib/queries/rebuild-balance";
import { AccountsTable } from "@/components/accounts/accounts-table";
import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { DrilldownTabs } from "@/components/dashboard/drilldown-tabs";

export const dynamic = "force-dynamic";

export default async function AccountsPage() {
  // An account with no balance yet isn't listed until this writes its first one,
  // and the layout's call does not guarantee that (Issue #408). See
  // ensureTodayBalances().
  await ensureTodayBalances();

  const balances = await getAccountBalances();

  return (
    <div className="space-y-6">
      <DashboardPageHeader
        title="Accounts"
        subnav={<DrilldownTabs section="accounts" />}
      />
      <AccountsTable data={balances} />
    </div>
  );
}
