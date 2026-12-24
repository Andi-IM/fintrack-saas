'use server'

import { logError } from '@/lib/logging/log-error'
import { z } from '@/lib/zod'
import { invalidateCache } from '@/lib/cache'
import { getStatementRepository } from '@/lib/repositories/statements'
import { getAccountRepository } from '@/lib/repositories/accounts'
import { Account } from '@/lib/repositories/types'
import { Tables } from '@/lib/database.types'
import { ActionResponse } from '@/lib/actions/types'
import {
  formatStatementPeriodLabel,
  getPeriodRange,
  normalizeStatementPeriodToDate,
} from '@/lib/utils/statement-period'

export type BankStatementWithItems = Tables<'bank_statements'> & {
  bank_statement_items: Tables<'bank_statement_items'>[]
}

function accountGroupLabel(account: Account | undefined, fallback: string): string {
  if (!account) return fallback
  const suffix = [
    account.account_last4 ? `•••• ${account.account_last4}` : null,
    account.currency !== 'IDR' ? account.currency : null,
  ].filter(Boolean).join(' · ')
  return suffix ? `${account.display_name} (${suffix})` : account.display_name
}

async function getAccountsById(): Promise<Map<string, Account>> {
  try {
    const accounts = await getAccountRepository().findAll({ status: 'all' })
    return new Map(accounts.map((account) => [account.id, account]))
  } catch (error) {
    logError('Error fetching accounts for statements:', error)
    return new Map()
  }
}

export async function getGroupedBankStatements(): Promise<ActionResponse<Record<string, BankStatementWithItems[]>>> {
  const repo = getStatementRepository()
  try {
    const [statements, accountsById] = await Promise.all([
      repo.findAllWithItems(),
      getAccountsById(),
    ])

    const grouped = (statements || []).reduce((acc: Record<string, BankStatementWithItems[]>, statement) => {
      const bank = accountGroupLabel(
        statement.account_id ? accountsById.get(statement.account_id) : undefined,
        statement.bank_name
      )
      if (!acc[bank]) acc[bank] = []
      acc[bank].push(statement as BankStatementWithItems)
      return acc
    }, {})

    const periodRangeCache = new Map<string, number>()
    const getCachedEndVal = (period: string | null) => {
      if (!period) return 0
      let val = periodRangeCache.get(period)
      if (val === undefined) {
        const range = getPeriodRange(period)
        val = range ? range.endVal : 0
        periodRangeCache.set(period, val)
      }
      return val
    }

    for (const statements of Object.values(grouped)) {
      statements.sort((a, b) => {
        const diff = getCachedEndVal(b.statement_period) - getCachedEndVal(a.statement_period)
        if (diff !== 0) return diff
        
        // Tie-breaker for deterministic sorting when periods are equal or null/invalid
        const dateA = a.created_at ? new Date(a.created_at).getTime() : 0
        const dateB = b.created_at ? new Date(b.created_at).getTime() : 0
        if (dateB !== dateA) return dateB - dateA
        
        // Final fallback if created_at is identical or missing
        return b.id.localeCompare(a.id)
      })
    }

    return { success: true, data: grouped }
  } catch (error: any) {
    logError('Error fetching bank statements:', error)
    return { success: false, error: 'Failed to fetch bank statements' }
  }
}

export async function getFileUrl(path: string): Promise<ActionResponse<string>> {
  const repo = getStatementRepository()
  try {
    const url = await repo.getSignedUrl(path)
    return { success: true, data: url }
  } catch (error: any) {
    logError('Error creating signed URL:', error)
    return { success: false, error: 'Failed to get file access' }
  }
}

export async function deleteBankStatement(id: string, filePath: string): Promise<ActionResponse<void>> {
  const repo = getStatementRepository()

  await repo.delete(id, filePath)
  await repo.removeFile(filePath)

  invalidateCache(['/'])
  return { success: true, data: undefined }
}

const saveStatementSchema = z.object({
  requestId: z.string().uuid('Request ID tidak valid'),
  accountId: z.string({ error: 'Akun bank wajib dipilih sebelum menyimpan statement.' })
    .uuid('Akun bank wajib dipilih sebelum menyimpan statement.'),
  bankName: z.string().min(1, 'Bank name is required'),
  statementPeriod: z.string().min(1, 'Statement period is required')
    .refine((period) => normalizeStatementPeriodToDate(period) !== null, 'Statement period must include a valid month and year'),
  openingBalance: z.number().optional(),
  closingBalance: z.number().optional(),
  items: z.array(z.object({
    date: z.string().min(1, 'Date is required'),
    name: z.string().min(1, 'Description is required'),
    amount: z.number().positive('Amount must be greater than 0'),
    type: z.enum(['income', 'expense']),
    category: z.string().optional(),
  })),
})

interface SaveStatementInput extends z.infer<typeof saveStatementSchema> {
  file: File
}

function hasRequestId(row: object): row is { request_id?: string | null } {
  return 'request_id' in row
}

function compareRanges(
  newRange: { startVal: number; endVal: number },
  oldRange: { startVal: number; endVal: number }
): 'subset_or_duplicate' | 'superset' | 'overlap' | 'none' {
  const { startVal: newStart, endVal: newEnd } = newRange
  const { startVal: oldStart, endVal: oldEnd } = oldRange

  if (newStart >= oldStart && newEnd <= oldEnd) return 'subset_or_duplicate'
  if (newStart <= oldStart && newEnd >= oldEnd) return 'superset'
  if (newStart <= oldEnd && oldStart <= newEnd) return 'overlap'
  return 'none'
}

export interface BankAnalyticsSummary {
  bankName: string
  accountId?: string | null
  currency?: string
  ownership?: Account['ownership']
  includeInNetWorth?: boolean
  latestBalance: number
  latestPeriod: string
  statementsCount: number
  totalIncome: number
  totalExpense: number
  openingBalance: number
}

export interface DailyTransaction {
  description: string
  amount: number
  type: string
  category: string | null
}

export interface DailyBalancePoint {
  bankName: string
  date: string
  balance: number
  transactions: DailyTransaction[]
}

export interface StatementAnalytics {
  netWorth: number
  totalIncome: number
  totalExpense: number
  bankSummaries: BankAnalyticsSummary[]
  balanceHistory: DailyBalancePoint[]
}

export async function getStatementAnalytics(): Promise<ActionResponse<StatementAnalytics>> {
  const repo = getStatementRepository()

  const [statements, accountsById] = await Promise.all([
    repo.findAllWithItems(),
    getAccountsById(),
  ])

  if (!statements || statements.length === 0) {
    return {
      success: true,
      data: {
        netWorth: 0,
        totalIncome: 0,
        totalExpense: 0,
        bankSummaries: [],
        balanceHistory: [],
      },
    }
  }

  const typedStatements = statements as BankStatementWithItems[]
  const grouped = typedStatements.reduce((acc, s) => {
    const key = s.account_id ? `account:${s.account_id}` : `legacy:${s.bank_name}`
    if (!acc[key]) acc[key] = []
    acc[key].push(s)
    return acc
  }, {} as Record<string, BankStatementWithItems[]>)

  const bankSummaries: BankAnalyticsSummary[] = []
  const balanceHistory: DailyBalancePoint[] = []
  let totalIncome = 0
  let totalExpense = 0

  for (const [groupKey, stmts] of Object.entries(grouped)) {
    const accountId = groupKey.startsWith('account:') ? groupKey.slice('account:'.length) : null
    const account = accountId ? accountsById.get(accountId) : undefined
    const bankName = accountGroupLabel(account, stmts[0]?.bank_name || 'Bank')
    const withRange = stmts.map(s => ({ ...s, range: getPeriodRange(s.statement_period) }))

    const sortedAsc = [...withRange].sort((a, b) => {
      const endA = a.range?.endVal ?? 0
      const endB = b.range?.endVal ?? 0
      return endA - endB
    })

    const latest = [...sortedAsc].sort((a, b) => {
      const endA = a.range?.endVal ?? 0
      const endB = b.range?.endVal ?? 0
      return endB - endA
    })[0]

    const bankIncome = stmts.reduce((sum, s) =>
      sum + (s.bank_statement_items || []).filter(i => i.type === 'income').reduce((a, i) => a + i.amount, 0), 0)
    const bankExpense = stmts.reduce((sum, s) =>
      sum + (s.bank_statement_items || []).filter(i => i.type === 'expense').reduce((a, i) => a + i.amount, 0), 0)

    totalIncome += bankIncome
    totalExpense += bankExpense

    const earliest = sortedAsc[0]
    const openingBalance = earliest?.opening_balance ?? 0

    bankSummaries.push({
      bankName,
      accountId,
      currency: account?.currency ?? 'IDR',
      ownership: account?.ownership ?? 'own',
      includeInNetWorth: account?.include_in_net_worth ?? true,
      latestBalance: latest.closing_balance || 0,
      latestPeriod: formatStatementPeriodLabel(latest.statement_period),
      statementsCount: stmts.length,
      totalIncome: bankIncome,
      totalExpense: bankExpense,
      openingBalance: Number(openingBalance),
    })

    let runningBalance = 0
    let isFirstStatement = true

    for (const stmt of sortedAsc) {
      const items = (stmt.bank_statement_items || [])
        .filter(i => i.date && i.amount != null && i.type)
        .sort((a, b) => {
          const timeA = new Date(a.date).getTime()
          const timeB = new Date(b.date).getTime()
          if (timeA !== timeB) return timeA - timeB
          return a.id.localeCompare(b.id)
        })

      if (isFirstStatement) {
        runningBalance = stmt.opening_balance ?? 0
        isFirstStatement = false
      }

      const dailyMap = new Map<string, { balance: number; transactions: DailyTransaction[] }>()

      for (const item of items) {
        const dateKey = item.date.slice(0, 10)

        if (item.balance !== null && item.balance !== undefined) {
          runningBalance = Number(item.balance)
        } else {
          if (item.type === 'income') runningBalance += item.amount
          else runningBalance -= item.amount
        }

        if (!dailyMap.has(dateKey)) {
          dailyMap.set(dateKey, { balance: runningBalance, transactions: [] })
        }
        dailyMap.get(dateKey)!.balance = runningBalance
        dailyMap.get(dateKey)!.transactions.push({
          description: item.description,
          amount: item.amount,
          type: item.type || 'expense',
          category: item.category,
        })
      }

      for (const [date, point] of [...dailyMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        balanceHistory.push({
          bankName,
          date,
          balance: point.balance,
          transactions: point.transactions,
        })
      }
    }
  }

  bankSummaries.sort((a, b) => b.latestBalance - a.latestBalance)

  return {
    success: true,
    data: {
      netWorth: bankSummaries.reduce((sum, b) => sum + (b.includeInNetWorth === false ? 0 : b.latestBalance), 0),
      totalIncome,
      totalExpense,
      bankSummaries,
      balanceHistory,
    },
  }
}

export async function saveBankStatement({
  accountId,
  bankName,
  statementPeriod,
  openingBalance,
  closingBalance,
  items,
  file,
  requestId,
}: SaveStatementInput): Promise<ActionResponse<{ statementId: string }>> {
  const parsed = saveStatementSchema.safeParse({
    requestId,
    accountId,
    bankName,
    statementPeriod,
    openingBalance,
    closingBalance,
    items,
  })
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors as Record<string, string[]>
    return {
      success: false,
      error: fieldErrors.accountId?.[0] ?? 'Validation failed',
      fieldErrors,
    }
  }

  const repo = getStatementRepository()
  try {
    const account = await getAccountRepository().findById(accountId)
    if (!account) return { success: false, error: 'Akun bank tidak ditemukan atau bukan milik pengguna' }
    if (account.type !== 'bank') return { success: false, error: 'Statement hanya dapat dikaitkan ke akun bank' }
    if (account.status !== 'active') return { success: false, error: 'Akun bank sudah diarsipkan' }
    const resolvedBankName = account.display_name
    const existingStatements = await repo.checkExistingForAccount(accountId)
    const normalizedStatementPeriod = normalizeStatementPeriodToDate(statementPeriod)!

    const priorRequest = existingStatements?.find(
      (existing) => hasRequestId(existing) && existing.request_id === requestId
    )
    // A same-key retry skips the period checks, which would reject the row this request already committed.
    // The RPC decides replay or conflict by fingerprint.
    const samePeriod = priorRequest ? undefined : existingStatements?.find(
      (existing) => normalizeStatementPeriodToDate(existing.statement_period) === normalizedStatementPeriod
    )
    if (samePeriod) {
      return { success: false, error: `Statement ${resolvedBankName} periode ${formatStatementPeriodLabel(statementPeriod)} sudah ada untuk akun ini. Hapus statement lama dulu bila ingin menggantinya.` }
    }

    const newRange = getPeriodRange(statementPeriod)
    const replacedStatements: Pick<
      Tables<'bank_statements'>,
      'id' | 'statement_period' | 'file_path'
    >[] = []
    if (!priorRequest && existingStatements && existingStatements.length > 0) {
      for (const existing of existingStatements) {
        const oldRange = getPeriodRange(existing.statement_period)

        if (newRange && oldRange) {
          const relation = compareRanges(newRange, oldRange)

          if (relation === 'subset_or_duplicate') {
            return { success: false, error: `Laporan mutasi untuk ${resolvedBankName} dengan periode ${formatStatementPeriodLabel(statementPeriod)} sudah tercakup oleh laporan periode ${formatStatementPeriodLabel(existing.statement_period)} yang diunggah sebelumnya.` }
          } else if (relation === 'superset') {
            replacedStatements.push(existing)
          } else if (relation === 'overlap') {
            return { success: false, error: `Laporan mutasi yang diunggah (${formatStatementPeriodLabel(statementPeriod)}) tumpang tindih dengan laporan periode ${formatStatementPeriodLabel(existing.statement_period)}. Harap periksa kembali berkas Anda untuk menghindari duplikasi transaksi.` }
          }
        } else {
          if (existing.statement_period === normalizedStatementPeriod) {
            return { success: false, error: `Laporan mutasi untuk ${resolvedBankName} dengan periode ${formatStatementPeriodLabel(statementPeriod)} sudah pernah diunggah sebelumnya.` }
          }
        }
      }
    }

    const saveInput = {
      accountId,
      bankName: resolvedBankName,
      statementPeriod: normalizedStatementPeriod,
      openingBalance: openingBalance ?? 0,
      closingBalance: closingBalance ?? 0,
      items,
      file,
      requestId: parsed.data.requestId,
      replaceStatementIds: replacedStatements.map((existing) => existing.id),
    }
    const statement = await repo.save(saveInput)

    // Old files are removed only after the atomic commit succeeded; the
    // replaced rows were already deleted inside the same transaction.
    for (const existing of replacedStatements) {
      try {
        await repo.removeFile(existing.file_path)
      } catch (removeError) {
        logError('Error removing replaced statement file:', removeError)
      }
    }

    invalidateCache(['/'])
    return { success: true, data: { statementId: statement.id } }
  } catch (error: any) {
    logError('Error saving bank statement:', error)
    return { success: false, error: error.message || 'Failed to save bank statement' }
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Statement Item CRUD
// ──────────────────────────────────────────────────────────────────────────────

const statementItemSchema = z.object({
  date: z.string().min(1, 'Date is required'),
  description: z.string().min(1, 'Description is required'),
  amount: z.number().positive('Amount must be greater than 0'),
  type: z.enum(['income', 'expense']),
  category: z.string().optional(),
  balance: z.number().optional(),
})

async function recalculateStatementBalances(statementId: string): Promise<void> {
  const repo = getStatementRepository()
  const statement = await repo.findById(statementId)
  if (!statement) {
    console.error('Error fetching statement for recalculation')
    return
  }
  const items = await repo.findItemsByStatementId(statementId)
  let runningBalance = statement.opening_balance ?? 0
  const totalItems = items.length
  let lastBalance = runningBalance
  for (const item of items) {
    const metadata = item.metadata as Record<string, unknown> | null
    const isManual = metadata !== null && typeof metadata === 'object' && metadata.manual_balance === true
    if (isManual && item.balance !== null && item.balance !== undefined) {
      runningBalance = Number(item.balance)
    } else {
      if (item.type === 'income') runningBalance += item.amount
      else runningBalance -= item.amount
      await repo.updateItemBalance(item.id, runningBalance)
    }
    lastBalance = runningBalance
  }
  await repo.updateClosingBalance(statementId, lastBalance, totalItems)
}

export async function updateStatementItem(
  itemId: string,
  input: z.input<typeof statementItemSchema>
): Promise<ActionResponse<void>> {
  const parsed = statementItemSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  try {
    const repo = getStatementRepository()
    const result = await repo.updateItem(itemId, {
      date: parsed.data.date,
      description: parsed.data.description,
      amount: parsed.data.amount,
      type: parsed.data.type,
      category: parsed.data.category ?? null,
      balance: parsed.data.balance,
    })

    await recalculateStatementBalances(result.statementId)
    invalidateCache(['/'])
    return { success: true }
  } catch (error: any) {
    logError('Error updating statement item:', error)
    return { success: false, error: 'Failed to update statement item' }
  }
}

export async function deleteStatementItem(itemId: string): Promise<ActionResponse<void>> {
  const repo = getStatementRepository()

  try {
    const result = await repo.deleteItem(itemId)
    if (!result) {
      return { success: false, error: 'Item not found' }
    }
    if (!result.statement_id) {
      return { success: false, error: 'Statement ID is missing from the item' }
    }

    await recalculateStatementBalances(result.statement_id)
    invalidateCache(['/'])
    return { success: true }
  } catch (error: any) {
    logError('Error deleting statement item:', error)
    return { success: false, error: 'Failed to delete statement item' }
  }
}

export async function addStatementItem(
  statementId: string,
  input: z.input<typeof statementItemSchema>
): Promise<ActionResponse<void>> {
  const parsed = statementItemSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const repo = getStatementRepository()
  try {
    await repo.addItem({
      statement_id: statementId,
      date: parsed.data.date,
      description: parsed.data.description,
      amount: parsed.data.amount,
      type: parsed.data.type,
      category: parsed.data.category ?? null,
      balance: parsed.data.balance ?? 0,
    })

    await recalculateStatementBalances(statementId)
    invalidateCache(['/'])
    return { success: true }
  } catch (error: any) {
    logError('Error adding statement item:', error)
    return { success: false, error: 'Failed to add statement item' }
  }
}
