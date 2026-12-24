import { Tables } from '@/lib/database.types'
import { createClient } from '@/lib/supabase/server'
import { CashFlowRepository, CashFlowFilterOptions, DashboardCashFlowEntry, PaginatedResult, DashboardRange, parseDashboardRange } from './types'
import { FakeCashFlowRepository } from './fake-cash-flow'
import { isE2EMode } from '@/lib/e2e-mode'

// Concrete implementation using Supabase client
export class SupabaseCashFlowRepository implements CashFlowRepository {
  private applyDateFilters<T extends { gte: (column: string, value: string) => T; lte: (column: string, value: string) => T; lt: (column: string, value: string) => T }>(
    query: T,
    options?: Pick<CashFlowFilterOptions, 'date'> & { range?: DashboardRange; previous?: boolean }
  ): T {
    if (options?.date) {
      const dateStart = new Date(options.date)
      dateStart.setHours(0, 0, 0, 0)
      const dateEnd = new Date(options.date)
      dateEnd.setHours(23, 59, 59, 999)

      return query.gte('date', dateStart.toISOString()).lte('date', dateEnd.toISOString())
    }

    if (options?.range && options.range !== 'ALL') {
      const now = new Date()

      if (options.previous) {
        if (options.range === 'TODAY') {
          const yesterdayStart = new Date(now)
          yesterdayStart.setDate(yesterdayStart.getDate() - 1)
          yesterdayStart.setHours(0, 0, 0, 0)
          const yesterdayEnd = new Date(yesterdayStart)
          yesterdayEnd.setHours(23, 59, 59, 999)
          return query.gte('date', yesterdayStart.toISOString()).lte('date', yesterdayEnd.toISOString())
        }
        if (options.range === 'MTD') {
          const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1)
          const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999)
          return query.gte('date', prevMonthStart.toISOString()).lte('date', prevMonthEnd.toISOString())
        }
        if (options.range === 'YTD') {
          const prevYearStart = new Date(now.getFullYear() - 1, 0, 1)
          const prevYearEnd = new Date(now.getFullYear() - 1, 11, 31, 23, 59, 59, 999)
          return query.gte('date', prevYearStart.toISOString()).lte('date', prevYearEnd.toISOString())
        }
        let days = 30
        if (options.range === '1W') days = 7
        if (options.range === '3M') days = 90
        if (options.range === '1Y') days = 365

        const prevEnd = new Date(now)
        prevEnd.setDate(prevEnd.getDate() - days)
        const prevStart = new Date(prevEnd)
        prevStart.setDate(prevStart.getDate() - days)
        return query.gte('date', prevStart.toISOString()).lt('date', prevEnd.toISOString())
      }

      let daysToSubtract = 0

      switch (options.range) {
        case '1W': daysToSubtract = 7; break
        case '1M': daysToSubtract = 30; break
        case '3M': daysToSubtract = 90; break
        case '1Y': daysToSubtract = 365; break
      }

      let startDate = new Date(now)
      if (options.range === 'YTD') {
        startDate = new Date(now.getFullYear(), 0, 1)
        return query.gte('date', startDate.toISOString())
      }
      if (options.range === 'MTD') {
        startDate = new Date(now.getFullYear(), now.getMonth(), 1)
        return query.gte('date', startDate.toISOString())
      }
      if (options.range === 'TODAY') {
        startDate.setHours(0, 0, 0, 0)
        return query.gte('date', startDate.toISOString())
      }
      if (daysToSubtract > 0) {
        startDate.setDate(startDate.getDate() - daysToSubtract)
        return query.gte('date', startDate.toISOString())
      }
    }

    return query
  }

  async findAll(options?: CashFlowFilterOptions): Promise<PaginatedResult<Tables<'cash_flow'>>> {
    const supabase = await createClient()
    let query = supabase.from('cash_flow').select('*', { count: 'exact' }).order('date', { ascending: false })

    query = this.applyDateFilters(query, {
      date: options?.date,
      range: parseDashboardRange(options?.range),
    })

    if (options?.search) {
      // Use or for description, main_category, sub_category
      query = query.or(`description.ilike.%${options.search}%,main_category.ilike.%${options.search}%,sub_category.ilike.%${options.search}%`)
    }

    if (options?.category && options.category !== 'all') {
      query = query.eq('main_category', options.category)
    }

    if (options?.payment_method && options.payment_method !== 'all') {
      query = query.eq('payment_method', options.payment_method)
    }

    if (options?.account_id && options.account_id !== 'all') {
      query = query.eq('account_id', options.account_id)
    }

    if (options?.source && options.source !== 'all') {
      if (options.source === 'receipt') {
        query = query.not('receipt_id', 'is', null)
      } else if (options.source === 'statement') {
        query = query.not('source_item_id', 'is', null)
      } else if (options.source === 'manual') {
        query = query.is('receipt_id', null).is('source_item_id', null)
      }
    }

    if (options?.page && options?.limit) {
      const from = (options.page - 1) * options.limit
      const to = from + options.limit - 1
      query = query.range(from, to)
    }

    const { data, error, count } = await query

    if (error) {
      throw new Error(error.message)
    }
    return { data: data || [], count: count || 0 }
  }

  async findDashboardEntries(options?: { range?: DashboardRange; previous?: boolean }): Promise<DashboardCashFlowEntry[]> {
    const supabase = await createClient()
    const validatedRange = parseDashboardRange(options?.range)
    let query = supabase
      .from('dashboard_cash_flow_entries')
      .select('id,date,main_category,description,income,expense,payment_method,sub_category,account_id,transfer_group_id')
      .order('date', { ascending: false })

    query = this.applyDateFilters(query, { range: validatedRange, previous: options?.previous })

    const { data, error } = await query

    if (error) {
      throw new Error(error.message)
    }
    return data || []
  }

  async findById(id: string): Promise<Tables<'cash_flow'> | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('cash_flow')
      .select('*')
      .eq('id', id)
      .single()

    if (error) {
      if (error.code === 'PGRST116') return null // Not found
      throw new Error(error.message)
    }
    return data
  }

  async create(data: Omit<Tables<'cash_flow'>, 'id' | 'created_at' | 'user_id' | 'source_item_id' | 'transaction_time' | 'account_id' | 'counterpart_account_id' | 'transfer_group_id'> & { source_item_id?: string | null; transaction_time?: string | null; account_id?: string | null; counterpart_account_id?: string | null; transfer_group_id?: string | null }): Promise<Tables<'cash_flow'>> {
    const supabase = await createClient()
    const { data: insertedData, error } = await supabase
      .from('cash_flow')
      .insert(data)
      .select()
      .single()

    if (error) {
      throw new Error(error.message)
    }
    return insertedData
  }

  async update(id: string, data: Partial<Omit<Tables<'cash_flow'>, 'id' | 'created_at' | 'user_id'>>): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('cash_flow')
      .update(data)
      .eq('id', id)

    if (error) {
      throw new Error(error.message)
    }
  }

  async delete(id: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('cash_flow')
      .delete()
      .eq('id', id)

    if (error) {
      throw new Error(error.message)
    }
  }
}

const globalForRepos = globalThis as unknown as {
  cashFlowRepositoryInstance: CashFlowRepository | undefined
}

export function getCashFlowRepository(): CashFlowRepository {
  if (globalForRepos.cashFlowRepositoryInstance) return globalForRepos.cashFlowRepositoryInstance

  if (isE2EMode()) {
    globalForRepos.cashFlowRepositoryInstance = new FakeCashFlowRepository()
  } else {
    globalForRepos.cashFlowRepositoryInstance = new SupabaseCashFlowRepository()
  }
  return globalForRepos.cashFlowRepositoryInstance!
}

// Helper function to inject mock repository during test suites
export function setCashFlowRepository(mockRepo: CashFlowRepository) {
  globalForRepos.cashFlowRepositoryInstance = mockRepo
}
