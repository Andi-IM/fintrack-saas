'use server'

import { z } from 'zod'
import { invalidateCache } from '@/lib/cache'
import { ActionResponse } from '@/lib/actions/types'
import { Account, AccountType } from '@/lib/repositories/types'
import { getAccountRepository } from '@/lib/repositories/accounts'

const accountSchema = z.object({
  type: z.enum(['cash', 'bank', 'ewallet']),
  institution_name: z.string().trim().nullable().optional(),
  display_name: z.string().trim().min(1, 'Nama akun diperlukan'),
  account_last4: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{4}$/, 'Hanya 4 karakter terakhir rekening')
    .nullable()
    .optional(),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/, 'Mata uang harus kode 3 huruf').optional().default('IDR'),
  ownership: z.enum(['own', 'custodial', 'shared']).optional().default('own'),
  owner_label: z.string().trim().nullable().optional(),
  include_in_net_worth: z.boolean().optional(),
  opening_balance: z.coerce.number().finite().optional().default(0),
  opening_balance_at: z.string().optional(),
  status: z.enum(['active', 'closed']).optional().default('active'),
  is_default: z.boolean().optional().default(false),
  sort_order: z.coerce.number().int().optional().default(0),
}).superRefine((data, ctx) => {
  if (data.type === 'bank' && !data.institution_name?.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['institution_name'],
      message: 'Nama institusi bank diperlukan',
    })
  }
  if (data.opening_balance_at && Number.isNaN(new Date(data.opening_balance_at).getTime())) {
    ctx.addIssue({
      code: 'custom',
      path: ['opening_balance_at'],
      message: 'Tanggal saldo awal tidak valid',
    })
  }
})

export type AccountInput = z.input<typeof accountSchema>

const CACHE_PATHS = ['/accounts', '/cash-wallets', '/statements', '/transactions', '/add', '/']

function validationError(error: z.ZodError): ActionResponse<never> {
  return {
    success: false,
    error: 'Validation failed',
    fieldErrors: error.flatten().fieldErrors as Record<string, string[]>,
  }
}

export async function getAccounts(options?: {
  type?: AccountType
  status?: Account['status'] | 'all'
  currency?: string
}): Promise<Account[]> {
  try {
    return await getAccountRepository().findAll(options)
  } catch (error) {
    console.error('Error fetching accounts:', error)
    return []
  }
}

export async function getAccountById(id: string): Promise<Account | null> {
  try {
    return await getAccountRepository().findById(id)
  } catch (error) {
    console.error('Error fetching account by id:', error)
    return null
  }
}

export async function insertAccount(input: AccountInput): Promise<ActionResponse<Account>> {
  const parsed = accountSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)

  try {
    const inserted = await getAccountRepository().create({
      ...parsed.data,
      institution_name: parsed.data.type === 'cash' ? null : parsed.data.institution_name || null,
      currency: parsed.data.currency.toUpperCase(),
      include_in_net_worth:
        parsed.data.include_in_net_worth ?? parsed.data.ownership !== 'custodial',
    })
    invalidateCache(CACHE_PATHS)
    return { success: true, data: inserted }
  } catch (error: any) {
    console.error('Error inserting account:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function updateAccount(id: string, input: AccountInput): Promise<ActionResponse<Account>> {
  const parsed = accountSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)

  try {
    const updated = await getAccountRepository().update(id, {
      ...parsed.data,
      institution_name: parsed.data.type === 'cash' ? null : parsed.data.institution_name || null,
      currency: parsed.data.currency.toUpperCase(),
      include_in_net_worth:
        parsed.data.include_in_net_worth ?? parsed.data.ownership !== 'custodial',
    })
    invalidateCache(CACHE_PATHS)
    return { success: true, data: updated }
  } catch (error: any) {
    console.error('Error updating account:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function archiveAccount(id: string): Promise<ActionResponse<Account>> {
  try {
    const archived = await getAccountRepository().archive(id)
    invalidateCache(CACHE_PATHS)
    return { success: true, data: archived }
  } catch (error: any) {
    console.error('Error archiving account:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}
