import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/cached-user'
import HoldingsPageClient from './HoldingsPageClient'

export default async function InvestmentsHoldingsPage() {
  const user = await getCachedUser()
  if (!user) redirect('/login')
  return <HoldingsPageClient />
}
