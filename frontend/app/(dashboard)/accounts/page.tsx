import { getAccountsWithBalance } from '@/features/accounts/actions/accounts'
import { getUnitAccounts } from '@/features/wallet-import/actions/wallet-import'
import { AccountList } from '@/features/accounts/components/AccountList'
import { CoinAccountSection } from '@/features/wallet-import/components/CoinAccountSection'

export default async function AccountsPage() {
  const [accounts, unitAccountsResponse] = await Promise.all([
    getAccountsWithBalance({ status: 'all' }),
    getUnitAccounts(),
  ])
  return (
    <div className="space-y-6">
      <AccountList accounts={accounts} />
      {unitAccountsResponse.success ? (
        <CoinAccountSection unitAccounts={unitAccountsResponse.data ?? []} />
      ) : (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-700"
        >
          {unitAccountsResponse.error || 'Gagal memuat akun GoPay Coins. Silakan muat ulang halaman.'}
        </p>
      )}
    </div>
  )
}
