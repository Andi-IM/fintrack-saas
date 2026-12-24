import { getAccountsWithBalance } from '@/features/accounts/actions/accounts'
import { AccountList } from '@/features/accounts/components/AccountList'

export default async function AccountsPage() {
  const accounts = await getAccountsWithBalance({ status: 'all' })
  return <AccountList accounts={accounts} />
}
