import { getAccountsWithBalance } from '@/features/accounts/actions/accounts'
import { getUnitAccounts } from '@/features/wallet-import/actions/wallet-import'
import { AccountList } from '@/features/accounts/components/AccountList'
import { CoinAccountSection } from '@/features/wallet-import/components/CoinAccountSection'

export default async function AccountsPage() {
  const [accounts, unitAccountsResponse] = await Promise.all([
    getAccountsWithBalance({ status: 'all' }),
    getUnitAccounts(),
  ])
  const unitAccounts = unitAccountsResponse.success ? unitAccountsResponse.data ?? [] : []

  return (
    <div className="space-y-6">
      <AccountList accounts={accounts} />
      <CoinAccountSection unitAccounts={unitAccounts} />
    </div>
  )
}
