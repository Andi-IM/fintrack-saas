'use server'

import { logError } from '@/lib/logging/log-error'
import { z } from '@/lib/zod'
import { invalidateCache } from '@/lib/cache'
import { Tables } from '@/lib/database.types'
import { ActionResponse } from '@/lib/actions/types'
import { getCashFlowRepository } from '@/lib/repositories/cash_flow'
import { getAccountRepository } from '@/lib/repositories/accounts'
import { createClient } from '@/lib/supabase/server'

/** Matches the client MoneyInput limit: 15 integer digits. */
const MAX_MONEY = 999_999_999_999_999

const cashFlowSchema = z.object({
  date: z.string().min(1, 'Date is required'),
  income: z.number().nonnegative().max(MAX_MONEY).optional().default(0),
  expense: z.number().nonnegative().max(MAX_MONEY).optional().default(0),
  main_category: z.string().min(1, 'Main Category is required'),
  sub_category: z.string().optional().default(''),
  description: z.string().optional().default(''),
  payment_method: z.string().optional().default('Cash'),
  account_id: z.string().uuid().optional().nullable(),
  receipt_id: z.string().uuid().optional().nullable(),
}).refine((data) => (data.income > 0) !== (data.expense > 0), {
  message: 'Isi salah satu: pemasukan atau pengeluaran.',
  path: ['income'],
})

async function resolveAccountSnapshot(accountId: string | null | undefined) {
  if (!accountId) return null
  const account = await getAccountRepository().findById(accountId)
  if (!account) throw new Error('Akun tidak ditemukan atau bukan milik pengguna')
  return account
}

import { CashFlowFilterOptions, DashboardCashFlowEntry, PaginatedResult, parseDashboardRange } from '@/lib/repositories/types'

// Data-fetching action - called from Server Components, returns raw data.
export async function getCashFlow(options?: CashFlowFilterOptions): Promise<PaginatedResult<Tables<'cash_flow'>>> {
  try {
    const repo = getCashFlowRepository()
    return await repo.findAll(options)
  } catch (error: any) {
    logError("Error fetching cash flow:", error)
    return { data: [], count: 0 }
  }
}

export async function getDashboardCashFlow(options?: { range?: string; previous?: boolean }): Promise<DashboardCashFlowEntry[]> {
  try {
    const repo = getCashFlowRepository()
    const validatedRange = parseDashboardRange(options?.range)
    return await repo.findDashboardEntries({ range: validatedRange, previous: options?.previous })
  } catch (error: any) {
    logError("Error fetching dashboard cash flow:", error)
    return []
  }
}

export async function getCashFlowById(id: string): Promise<Tables<'cash_flow'> | null> {
  try {
    const repo = getCashFlowRepository()
    return await repo.findById(id)
  } catch (error: any) {
    logError("Error fetching cash flow by id:", error)
    return null
  }
}

export async function insertCashFlow(
  input: z.input<typeof cashFlowSchema>
): Promise<ActionResponse<Tables<'cash_flow'>>> {
  const parsed = cashFlowSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  try {
    const account = await resolveAccountSnapshot(parsed.data.account_id)
    if (account && account.status !== 'active') throw new Error('Akun sudah diarsipkan')
    const repo = getCashFlowRepository()
    const insertedData = await repo.create({
      ...parsed.data,
      account_id: account?.id ?? null,
      payment_method: account?.display_name ?? parsed.data.payment_method,
      receipt_id: parsed.data.receipt_id ?? null,
      date: parsed.data.date || new Date().toISOString()
    })
    invalidateCache(['/', '/transactions', '/accounts'])
    return { success: true, data: insertedData }
  } catch (error: any) {
    logError("Error inserting cash flow:", error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function updateCashFlow(
  id: string,
  input: z.input<typeof cashFlowSchema>
): Promise<ActionResponse<void>> {
  const parsed = cashFlowSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  try {
    const repo = getCashFlowRepository()
    const existingRow = await repo.findById(id)
    if (existingRow && Number(existingRow.expense) < 0) {
      return {
        success: false,
        error:
          'Pengembalian dana tidak dapat diedit lewat formulir arus kas manual. Kelola dari catatan impor atau hapus transaksi.',
      }
    }
    if (existingRow?.transfer_group_id) {
      return {
        success: false,
        error: 'Baris transfer antar-akun harus diedit sebagai satu transfer, bukan per baris',
      }
    }
    const payload: Record<string, unknown> = { ...parsed.data }
    if (parsed.data.account_id === undefined) {
      delete payload.account_id
    } else {
      const account = await resolveAccountSnapshot(parsed.data.account_id)
      if (account && account.status !== 'active') {
        const existing = await repo.findById(id)
        if (existing?.account_id !== account.id) throw new Error('Akun sudah diarsipkan')
      }
      payload.account_id = account?.id ?? null
      if (account) payload.payment_method = account.display_name
    }
    await repo.update(id, payload as typeof parsed.data)
    invalidateCache(['/', '/transactions', '/accounts'])
    return { success: true }
  } catch (error: any) {
    logError("Error updating cash flow:", error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function deleteCashFlow(id: string): Promise<ActionResponse<void>> {
  try {
    const repo = getCashFlowRepository()
    const existing = await repo.findById(id)
    if (existing?.transfer_group_id) {
      const supabase = await createClient()
      const { data: auth } = await supabase.auth.getUser()
      if (!auth.user) return { success: false, error: 'Sesi tidak ditemukan' }
      const { error } = await supabase.rpc('delete_account_transfer', {
        p_user_id: auth.user.id,
        p_transfer_group_id: existing.transfer_group_id,
      })
      if (error) throw new Error(error.message)
      invalidateCache(['/', '/transactions', '/accounts'])
      return { success: true }
    }
    await repo.delete(id)
    invalidateCache(['/', '/transactions'])
    return { success: true }
  } catch (error: any) {
    logError("Error deleting cash flow:", error)
    if (String(error?.message ?? '').includes('transfer_managed_by_import')) {
      return { success: false, error: 'transfer_managed_by_import' }
    }
    return { success: false, error: error.message || 'Database error occurred' }
  }
}
