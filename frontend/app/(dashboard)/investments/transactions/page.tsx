import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/cached-user'
import TransactionsPageClient from './TransactionsPageClient'

export default async function InvestmentsTransactionsPage() {
  const user = await getCachedUser()
  if (!user) redirect('/login')
  return <TransactionsPageClient />
}
