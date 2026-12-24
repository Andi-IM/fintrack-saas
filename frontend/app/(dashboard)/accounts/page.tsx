import { getAccounts } from '@/features/accounts/actions/accounts'
import { AccountList } from '@/features/accounts/components/AccountList'

export default async function AccountsPage() {
  const accounts = await getAccounts({ status: 'all' })
  return <AccountList accounts={accounts} />
}
