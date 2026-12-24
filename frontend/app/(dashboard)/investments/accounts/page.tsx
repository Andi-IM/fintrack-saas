import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/cached-user'
import AccountsPageClient from './AccountsPageClient'

export default async function InvestmentsAccountsPage() {
  const user = await getCachedUser()
  if (!user) redirect('/login')
  return <AccountsPageClient />
}
