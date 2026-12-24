import { createClient } from '@/lib/supabase/server'
import { Account, AccountInput, AccountRepository, AccountType } from './types'
import type {
  AccountRepositoryWithBalance,
  AccountTransferInput,
  AccountTransferResult,
  AccountWithBalance,
  BalanceSource,
  TransferLeg,
} from '@/features/accounts/types'
import { FakeAccountRepository } from './fake-accounts'
import { isE2EMode } from '@/lib/e2e-mode'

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

export class SupabaseAccountRepository implements AccountRepositoryWithBalance {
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

  async findAllWithBalance(options?: {
    type?: AccountType
    status?: Account['status'] | 'all'
    currency?: string
  }): Promise<AccountWithBalance[]> {
    const supabase = await createClient()
    const [accounts, balancesResult] = await Promise.all([
      this.findAll(options),
      supabase
        .from('account_balances')
        .select('account_id, current_balance, balance_source, balance_as_of'),
    ])

    if (balancesResult.error) throw new Error(balancesResult.error.message)
    const balances = new Map(
      (balancesResult.data || []).map((row: any) => [row.account_id as string, row])
    )

    return accounts.map((account) => {
      const balance = balances.get(account.id)
      // The view has one row per account; if it is missing (e.g. RLS hides
      // it), fall back to the opening balance instead of inventing movement.
      return {
        ...account,
        current_balance: balance ? Number(balance.current_balance) : Number(account.opening_balance),
        balance_source: (balance?.balance_source ?? 'opening_plus_ledger') as BalanceSource,
        balance_as_of: balance?.balance_as_of ?? account.opening_balance_at,
      }
    })
  }

  async findTransferLegs(transferGroupId: string): Promise<TransferLeg[]> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('cash_flow')
      .select(
        'id, account_id, counterpart_account_id, transfer_group_id, date, income, expense, main_category, sub_category, description'
      )
      .eq('transfer_group_id', transferGroupId)

    if (error) throw new Error(error.message)
    return (data || []) as TransferLeg[]
  }

  async createTransfer(
    userId: string | null,
    input: AccountTransferInput
  ): Promise<AccountTransferResult> {
    if (!userId) throw new Error('Unauthorized')
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('create_account_transfer', {
      p_user_id: userId,
      p_from_account_id: input.from_account_id,
      p_to_account_id: input.to_account_id,
      p_amount: input.amount,
      p_date: input.date,
      p_description: input.description?.trim() || null,
      p_fee: input.fee ?? 0,
    })
    if (error) throw new Error(error.message)
    return data as AccountTransferResult
  }

  async updateTransfer(
    userId: string | null,
    transferGroupId: string,
    input: AccountTransferInput
  ): Promise<AccountTransferResult> {
    if (!userId) throw new Error('Unauthorized')
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('update_account_transfer', {
      p_user_id: userId,
      p_transfer_group_id: transferGroupId,
      p_from_account_id: input.from_account_id,
      p_to_account_id: input.to_account_id,
      p_amount: input.amount,
      p_date: input.date,
      p_description: input.description?.trim() || null,
      p_fee: input.fee ?? 0,
    })
    if (error) throw new Error(error.message)
    return data as AccountTransferResult
  }

  async deleteTransfer(
    userId: string | null,
    transferGroupId: string
  ): Promise<AccountTransferResult> {
    if (!userId) throw new Error('Unauthorized')
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('delete_account_transfer', {
      p_user_id: userId,
      p_transfer_group_id: transferGroupId,
    })
    if (error) throw new Error(error.message)
    return data as AccountTransferResult
  }
}

const globalForRepos = globalThis as unknown as {
  accountRepositoryInstance: AccountRepositoryWithBalance | undefined
}

export function getAccountRepository(): AccountRepositoryWithBalance {
  if (globalForRepos.accountRepositoryInstance) return globalForRepos.accountRepositoryInstance

  globalForRepos.accountRepositoryInstance = isE2EMode()
    ? new FakeAccountRepository()
    : new SupabaseAccountRepository()
  return globalForRepos.accountRepositoryInstance
}

export function setAccountRepository(mockRepo: AccountRepository) {
  // Test doubles in other features implement only the base interface; they
  // never call the balance/transfer methods.
  globalForRepos.accountRepositoryInstance = mockRepo as AccountRepositoryWithBalance
}
