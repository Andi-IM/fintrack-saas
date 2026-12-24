import { createClient } from '@/lib/supabase/server'
import { Account, AccountInput, AccountRepository, AccountType } from './types'
import { FakeAccountRepository } from './fake-accounts'

function normalizeCreateInput(data: AccountInput) {
  const ownership = data.ownership ?? 'own'
  return {
    type: data.type,
    institution_name: data.type === 'cash' ? null : data.institution_name?.trim() || null,
    display_name: data.display_name.trim(),
    account_last4: data.account_last4?.trim() || null,
    currency: (data.currency || 'IDR').toUpperCase(),
    ownership,
    owner_label: data.owner_label?.trim() || null,
    include_in_net_worth: data.include_in_net_worth ?? ownership !== 'custodial',
    opening_balance: data.opening_balance ?? 0,
    opening_balance_at: data.opening_balance_at || new Date().toISOString(),
    status: data.status ?? 'active',
    is_default: data.is_default ?? false,
    sort_order: data.sort_order ?? 0,
    metadata: data.metadata ?? {},
  }
}

function normalizeUpdateInput(data: Partial<AccountInput>) {
  const payload: Record<string, unknown> = { ...data }
  if (data.type === 'cash') payload.institution_name = null
  else if (data.institution_name !== undefined) {
    payload.institution_name = data.institution_name?.trim() || null
  }
  if (data.display_name !== undefined) payload.display_name = data.display_name.trim()
  if (data.account_last4 !== undefined) payload.account_last4 = data.account_last4?.trim() || null
  if (data.currency !== undefined) payload.currency = data.currency.toUpperCase()
  if (data.owner_label !== undefined) payload.owner_label = data.owner_label?.trim() || null
  return payload
}

export class SupabaseAccountRepository implements AccountRepository {
  async findAll(options?: { type?: AccountType; status?: Account['status'] | 'all'; currency?: string }): Promise<Account[]> {
    const supabase = await createClient()
    let query = supabase
      .from('accounts')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('display_name', { ascending: true })

    if (options?.type) query = query.eq('type', options.type)
    if (options?.status && options.status !== 'all') query = query.eq('status', options.status)
    if (options?.currency) query = query.eq('currency', options.currency.toUpperCase())

    const { data, error } = await query
    if (error) throw new Error(error.message)
    return (data || []) as Account[]
  }

  async findById(id: string): Promise<Account | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('accounts')
      .select('*')
      .eq('id', id)
      .single()

    if (error) {
      if (error.code === 'PGRST116') return null
      throw new Error(error.message)
    }
    return data as Account
  }

  async create(data: AccountInput): Promise<Account> {
    const supabase = await createClient()
    const { data: inserted, error } = await supabase
      .from('accounts')
      .insert(normalizeCreateInput(data))
      .select()
      .single()

    if (error) throw new Error(error.message)
    return inserted as Account
  }

  async update(id: string, data: Partial<AccountInput>): Promise<Account> {
    const supabase = await createClient()
    const { data: updated, error } = await supabase
      .from('accounts')
      .update(normalizeUpdateInput(data))
      .eq('id', id)
      .select()
      .single()

    if (error) throw new Error(error.message)
    return updated as Account
  }

  async archive(id: string): Promise<Account> {
    return this.update(id, { status: 'closed', is_default: false })
  }
}

const globalForRepos = globalThis as unknown as {
  accountRepositoryInstance: AccountRepository | undefined
}

export function getAccountRepository(): AccountRepository {
  if (globalForRepos.accountRepositoryInstance) return globalForRepos.accountRepositoryInstance

  globalForRepos.accountRepositoryInstance =
    process.env.NEXT_PUBLIC_IS_TESTING === 'true'
      ? new FakeAccountRepository()
      : new SupabaseAccountRepository()
  return globalForRepos.accountRepositoryInstance
}

export function setAccountRepository(mockRepo: AccountRepository) {
  globalForRepos.accountRepositoryInstance = mockRepo
}
