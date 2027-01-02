'use server'

import { logError } from '@/lib/logging/log-error'
import { z } from '@/lib/zod'
import { invalidateCache } from '@/lib/cache'
import { ActionResponse } from '@/lib/actions/types'
import { Account, AccountType } from '@/lib/repositories/types'
import { getAccountRepository } from '@/lib/repositories/accounts'
import { isE2EMode } from '@/lib/e2e-mode'
import { createClient } from '@/lib/supabase/server'
import {
  reconstructTransfer,
  type AccountTransferInput,
  type AccountTransferResult,
  type AccountWithBalance,
} from '@/features/accounts/types'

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
  openingBalanceUnset: z.boolean().optional(),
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
  if (data.openingBalanceUnset && data.opening_balance !== 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['opening_balance'],
      message: 'Saldo awal harus 0 saat ditandai belum diisi',
    })
  }
})

export type AccountInput = z.input<typeof accountSchema>

const CACHE_PATHS = ['/accounts', '/statements', '/transactions', '/add', '/']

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
    logError('Error fetching accounts:', error)
    return []
  }
}

export async function getAccountById(id: string): Promise<Account | null> {
  try {
    return await getAccountRepository().findById(id)
  } catch (error) {
    logError('Error fetching account by id:', error)
    return null
  }
}

function withOpeningBalanceUnsetMetadata(
  metadata: Account['metadata'] | undefined,
  flag: boolean | undefined
): Account['metadata'] | undefined {
  if (flag === undefined) return metadata
  const base =
    metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? { ...metadata }
      : {}
  if (flag) base.opening_balance_unset = true
  else delete base.opening_balance_unset
  return base
}

export async function insertAccount(input: AccountInput): Promise<ActionResponse<Account>> {
  const parsed = accountSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const { openingBalanceUnset, ...rest } = parsed.data

  try {
    const inserted = await getAccountRepository().create({
      ...rest,
      institution_name: rest.type === 'cash' ? null : rest.institution_name || null,
      currency: rest.currency.toUpperCase(),
      include_in_net_worth:
        rest.include_in_net_worth ?? rest.ownership !== 'custodial',
      metadata: withOpeningBalanceUnsetMetadata({}, openingBalanceUnset) ?? {},
    })
    invalidateCache(CACHE_PATHS)
    return { success: true, data: inserted }
  } catch (error: any) {
    logError('Error inserting account:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function updateAccount(id: string, input: AccountInput): Promise<ActionResponse<Account>> {
  const parsed = accountSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const { openingBalanceUnset, ...rest } = parsed.data

  try {
    let metadata: Account['metadata'] | undefined
    if (openingBalanceUnset !== undefined) {
      const existing = await getAccountRepository().findById(id)
      metadata = withOpeningBalanceUnsetMetadata(existing?.metadata, openingBalanceUnset)
    }
    const updated = await getAccountRepository().update(id, {
      ...rest,
      institution_name: rest.type === 'cash' ? null : rest.institution_name || null,
      currency: rest.currency.toUpperCase(),
      include_in_net_worth:
        rest.include_in_net_worth ?? rest.ownership !== 'custodial',
      ...(metadata !== undefined ? { metadata } : {}),
    })
    invalidateCache(CACHE_PATHS)
    return { success: true, data: updated }
  } catch (error: any) {
    logError('Error updating account:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function archiveAccount(id: string): Promise<ActionResponse<Account>> {
  try {
    const archived = await getAccountRepository().archive(id)
    invalidateCache(CACHE_PATHS)
    return { success: true, data: archived }
  } catch (error: any) {
    logError('Error archiving account:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function getAccountsWithBalance(options?: {
  type?: AccountType
  status?: Account['status'] | 'all'
  currency?: string
}): Promise<AccountWithBalance[]> {
  try {
    return await getAccountRepository().findAllWithBalance(options)
  } catch (error) {
    logError('Error fetching accounts with balance:', error)
    return []
  }
}

const transferSchema = z
  .object({
    from_account_id: z.string().uuid('Akun asal tidak valid'),
    to_account_id: z.string().uuid('Akun tujuan tidak valid'),
    amount: z.coerce.number().finite().positive('Nominal transfer harus lebih dari 0'),
    date: z.string().min(1, 'Tanggal transfer diperlukan'),
    description: z.string().trim().max(500).nullable().optional(),
    fee: z.coerce.number().finite().min(0, 'Biaya transfer tidak boleh negatif').optional().default(0),
  })
  .superRefine((data, ctx) => {
    if (data.from_account_id === data.to_account_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['to_account_id'],
        message: 'Akun asal dan tujuan harus berbeda',
      })
    }
    if (Number.isNaN(new Date(data.date).getTime())) {
      ctx.addIssue({ code: 'custom', path: ['date'], message: 'Tanggal transfer tidak valid' })
    }
  })

export type TransferInput = z.input<typeof transferSchema>

/**
 * Session user id for the transfer RPCs. Returns null only in fake/testing
 * mode (the fake repository substitutes its mock user) and undefined when
 * there is no session.
 */
async function resolveTransferUserId(): Promise<string | null | undefined> {
  if (isE2EMode()) return null
  const supabase = await createClient()
  const { data: auth } = await supabase.auth.getUser()
  return auth.user?.id
}

function toTransferInput(data: z.output<typeof transferSchema>): AccountTransferInput {
  return {
    from_account_id: data.from_account_id,
    to_account_id: data.to_account_id,
    amount: data.amount,
    date: new Date(data.date).toISOString(),
    description: data.description?.trim() || null,
    fee: data.fee,
  }
}

/** Editable transfer reconstructed from its legs, for /add?edit=<leg id>. */
export async function getAccountTransfer(
  transferGroupId: string
): Promise<(AccountTransferInput & { transfer_group_id: string }) | null> {
  try {
    const legs = await getAccountRepository().findTransferLegs(transferGroupId)
    return reconstructTransfer(legs)
  } catch (error) {
    logError('Error fetching account transfer:', error)
    return null
  }
}

export async function createTransfer(
  input: TransferInput
): Promise<ActionResponse<AccountTransferResult>> {
  const parsed = transferSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)

  const userId = await resolveTransferUserId()
  if (userId === undefined) return { success: false, error: 'Sesi tidak ditemukan' }

  try {
    const result = await getAccountRepository().createTransfer(userId, toTransferInput(parsed.data))
    invalidateCache(CACHE_PATHS)
    return { success: true, data: result }
  } catch (error: any) {
    logError('Error creating transfer:', error)
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function updateTransfer(
  transferGroupId: string,
  input: TransferInput
): Promise<ActionResponse<AccountTransferResult>> {
  if (!z.string().uuid().safeParse(transferGroupId).success) {
    return { success: false, error: 'Transfer tidak valid' }
  }
  const parsed = transferSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)

  const userId = await resolveTransferUserId()
  if (userId === undefined) return { success: false, error: 'Sesi tidak ditemukan' }

  try {
    const result = await getAccountRepository().updateTransfer(
      userId,
      transferGroupId,
      toTransferInput(parsed.data)
    )
    invalidateCache(CACHE_PATHS)
    return { success: true, data: result }
  } catch (error: any) {
    logError('Error updating transfer:', error)
    if (String(error?.message ?? '').includes('transfer_managed_by_import')) {
      return { success: false, error: 'transfer_managed_by_import' }
    }
    return { success: false, error: error.message || 'Database error occurred' }
  }
}

export async function deleteTransfer(
  transferGroupId: string
): Promise<ActionResponse<AccountTransferResult>> {
  if (!z.string().uuid().safeParse(transferGroupId).success) {
    return { success: false, error: 'Transfer tidak valid' }
  }

  const userId = await resolveTransferUserId()
  if (userId === undefined) return { success: false, error: 'Sesi tidak ditemukan' }

  try {
    const result = await getAccountRepository().deleteTransfer(userId, transferGroupId)
    invalidateCache(CACHE_PATHS)
    return { success: true, data: result }
  } catch (error: any) {
    logError('Error deleting transfer:', error)
    if (String(error?.message ?? '').includes('transfer_managed_by_import')) {
      return { success: false, error: 'transfer_managed_by_import' }
    }
    return { success: false, error: error.message || 'Database error occurred' }
  }
}
