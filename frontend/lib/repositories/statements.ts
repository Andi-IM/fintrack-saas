import { createHash } from 'node:crypto'
import { logError } from '@/lib/logging/log-error'
import { Tables } from '@/lib/database.types'
import { createClient } from '@/lib/supabase/server'
import { assertStatementPeriodDate } from '@/lib/utils/statement-period'
import { isE2EMode } from '@/lib/e2e-mode'
import { IDEMPOTENCY_CONFLICT_ERROR, scanRequestFingerprint } from './receipts'
import {
  FakeStatementRepository,
  STATEMENT_ACCOUNT_REQUIRED_ERROR,
  duplicateStatementPeriodError,
} from './fake-statements'
import { StatementRepository } from './types'
import type { StatementPeriodDate } from './types'

export function buildStatementStoragePath(input: {
  userId: string
  bankName: string
  originalName: string
  timestamp?: number
  randomSuffix?: string
}): string {
  const parts = input.originalName.split('.')
  const lastPart = parts.length > 1 ? parts.pop()! : ''
  const fileExt = lastPart.trim().toLowerCase() || 'pdf'
  const uniqueName = `${input.timestamp ?? Date.now()}-${input.randomSuffix ?? Math.random().toString(36).substring(2, 9)}.${fileExt}`
  const folder = input.bankName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'statement'
  return `${input.userId}/${folder}/${uniqueName}`
}

export class SupabaseStatementsRepository implements StatementRepository {
  async checkExistingForBank(bankName: string): Promise<Pick<Tables<'bank_statements'>, 'id' | 'statement_period' | 'file_path'>[]> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('bank_statements')
      .select('id, statement_period, file_path')
      .eq('bank_name', bankName)

    if (error) {
      logError('Error checking for duplicate statements:', error)
      throw new Error(`Failed to check for duplicate statements: ${error.message}`)
    }
    return data || []
  }

  async checkExistingForAccount(accountId: string): Promise<Pick<Tables<'bank_statements'>, 'id' | 'statement_period' | 'file_path'>[]> {
    const supabase = await createClient()
    // select('*') keeps runtime idempotency columns available to the action
    // without depending on generated types for the additive columns.
    const { data, error } = await supabase
      .from('bank_statements')
      .select('*')
      .eq('account_id', accountId)

    if (error) {
      logError('Error checking for duplicate statements:', error)
      throw new Error(`Failed to check for duplicate statements: ${error.message}`)
    }
    return data || []
  }

  async findAllWithItems(): Promise<Tables<'bank_statements'>[]> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('bank_statements')
      .select(`
        *,
        bank_statement_items (*)
      `)

    if (error) {
      logError('Error fetching bank statements:', error)
      throw new Error(`Failed to fetch bank statements: ${error.message}`)
    }
    return data || []
  }

  async findById(id: string): Promise<Tables<'bank_statements'> | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('bank_statements')
      .select('*')
      .eq('id', id)
      .single()

    if (error) return null
    return data
  }

  async delete(id: string, _filePath: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('bank_statements')
      .delete()
      .eq('id', id)

    if (error) {
      logError('Error deleting statement from DB:', error)
      throw new Error(`Failed to delete statement from database: ${error.message}`)
    }
  }

  async save(data: {
    accountId?: string | null
    bankName: string
    statementPeriod: StatementPeriodDate
    openingBalance: number | null
    closingBalance: number | null
    items: any[]
    file: File
    requestId?: string
    coverage?: { start: StatementPeriodDate; end: StatementPeriodDate }
  }): Promise<{ id: string; replacedFilePaths?: string[] }> {
    if (!data.accountId?.trim()) throw new Error(STATEMENT_ACCOUNT_REQUIRED_ERROR)
    if (!data.requestId) throw new Error('requestId is required')
    const supabase = await createClient()
    const { data: authData, error: authError } = await supabase.auth.getUser()
    if (authError || !authData?.user) throw new Error('Unauthorized')
    const user = authData.user

    const {
      accountId,
      bankName: actualBankName,
      statementPeriod: actualPeriod,
      openingBalance,
      closingBalance,
      items,
      file,
      requestId,
      coverage,
    } = data
    assertStatementPeriodDate(actualPeriod)

    const bytes = await file.arrayBuffer()
    const buffer = Buffer.from(bytes)
    // Derived values (bank name from the account, covered rows from current state) stay out of the
    // fingerprint so a committed retry still matches.
    const fingerprint = scanRequestFingerprint({
      statement: {
        accountId,
        statementPeriod: actualPeriod,
        openingBalance: openingBalance ?? 0,
        closingBalance: closingBalance ?? 0,
      },
      items: items.map((item) => ({
        date: item.date,
        description: item.name,
        amount: item.amount,
        type: item.type,
        category: item.category || 'Other',
      })),
      file: createHash('sha256').update(buffer).digest('hex'),
    })

    const uploadedPath = buildStatementStoragePath({
      userId: user.id,
      bankName: actualBankName,
      originalName: file.name,
    })

    const { error: uploadError } = await supabase.storage
      .from('statements')
      .upload(uploadedPath, buffer, {
        contentType: file.type || 'application/pdf',
        duplex: 'half',
      })

    if (uploadError) {
      logError('Error uploading statement file:', uploadError)
      throw new Error('Failed to upload bank statement file')
    }

    const removeUploadedFile = async () => {
      await supabase.storage.from('statements').remove([uploadedPath])
    }

    const rpc = supabase as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>
    }
    const { data: result, error: rpcError } = await rpc.rpc('save_bank_statement_with_items', {
      p_user_id: user.id,
      p_request_id: requestId,
      p_request_fingerprint: fingerprint,
      p_statement: {
        account_id: accountId,
        bank_name: actualBankName,
        statement_period: actualPeriod,
        opening_balance: openingBalance ?? 0,
        closing_balance: closingBalance ?? 0,
        total_items: items.length,
        file_path: uploadedPath,
        coverage_start: coverage?.start ?? actualPeriod,
        coverage_end: coverage?.end ?? actualPeriod,
      },
      p_items: items.map((item) => ({
        date: item.date,
        description: item.name,
        amount: item.amount,
        type: item.type,
        category: item.category || 'Other',
        balance: 0,
        metadata: {},
      })),
    })

    if (rpcError) {
      logError('Error saving statement atomically:', rpcError)
      // Only a SQLSTATE from the rolled-back transaction proves the object is unreferenced.
      // Messages raised by the function itself also mean rollback. Anything else (network or
      // timeout) may have committed, so the object is kept.
      const raisedByFunction = /different payload|already exists for this account and period/.test(rpcError.message)
      if (raisedByFunction || (rpcError.code && /^(22|23|42)[0-9A-Z]{3}$/.test(rpcError.code))) {
        await removeUploadedFile()
      }
      if (rpcError.message.includes('different payload')) {
        throw new Error(IDEMPOTENCY_CONFLICT_ERROR)
      }
      if (rpcError.message.includes('already exists for this account and period')) {
        throw new Error(duplicateStatementPeriodError(actualPeriod))
      }
      throw new Error('Failed to save statement records')
    }

    const payload = result as {
      statement_id?: string
      created?: boolean
      replaced_file_paths?: string[]
    } | null
    if (!payload?.statement_id) {
      logError('Error saving statement atomically:', new Error('RPC returned no statement'))
      throw new Error('Failed to save statement records')
    }

    // A retry of an already-committed request uploads a fresh object before
    // the RPC returns the committed row; that new object is orphaned.
    if (payload.created === false) {
      await removeUploadedFile()
      return { id: payload.statement_id }
    }

    const replaced = payload.replaced_file_paths ?? []
    return { id: payload.statement_id, ...(replaced.length > 0 && { replacedFilePaths: replaced }) }
  }

  async insertItems(items: any[]): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('bank_statement_items')
      .insert(items)

    if (error) {
      logError('Error inserting statement items:', error)
      throw new Error(`Failed to insert statement items: ${error.message}`)
    }
  }

  async deleteItem(itemId: string): Promise<Tables<'bank_statement_items'> | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('bank_statement_items')
      .select('*')
      .eq('id', itemId)
      .single()

    if (error || !data) return null

    const { error: deleteErr } = await supabase
      .from('bank_statement_items')
      .delete()
      .eq('id', itemId)

    if (deleteErr) {
      logError('Error deleting statement item:', deleteErr)
      throw new Error(`Failed to delete statement item: ${deleteErr.message}`)
    }

    return data
  }

  async updateItem(
    itemId: string,
    data: {
      date: string
      description: string
      amount: number
      type: string
      category?: string | null
      balance?: number | null
      metadata?: Record<string, unknown>
    }
  ): Promise<{ statementId: string }> {
    const supabase = await createClient()
    const { data: item, error: fetchErr } = await supabase
      .from('bank_statement_items')
      .select('statement_id, balance, metadata')
      .eq('id', itemId)
      .single()

    if (fetchErr || !item) {
      throw new Error('Item not found')
    }

    const existingMetadata = (item.metadata as Record<string, unknown>) || {}
    const newMetadata = { ...existingMetadata }

    if (data.balance !== undefined && data.balance !== null && Number(data.balance) !== Number(item.balance ?? 0)) {
      newMetadata.manual_balance = true as any
    }

    const { error: updateErr } = await supabase
      .from('bank_statement_items')
      .update({
        date: data.date,
        description: data.description,
        amount: data.amount,
        type: data.type,
        category: data.category ?? null,
        balance: data.balance ?? item.balance,
        metadata: newMetadata,
      })
      .eq('id', itemId)

    if (updateErr) {
      logError('Error updating statement item:', updateErr)
      throw new Error('Failed to update statement item')
    }

    return { statementId: item.statement_id }
  }

  async addItem(data: {
    statement_id: string
    date: string
    description: string
    amount: number
    type: string
    category?: string | null
    balance?: number
  }): Promise<void> {
    const supabase = await createClient()
    const isManual = data.balance !== undefined
    const metadata = isManual ? { manual_balance: true as any } : {}

    const { error: insertErr } = await supabase
      .from('bank_statement_items')
      .insert({
        statement_id: data.statement_id,
        date: data.date,
        description: data.description,
        amount: data.amount,
        type: data.type,
        category: data.category ?? null,
        balance: data.balance ?? 0,
        metadata,
      })

    if (insertErr) {
      logError('Error adding statement item:', insertErr)
      throw new Error('Failed to add statement item')
    }
  }

  async findItemsByStatementId(statementId: string): Promise<Tables<'bank_statement_items'>[]> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('bank_statement_items')
      .select('*')
      .eq('statement_id', statementId)
      .order('date', { ascending: true })
      .order('id', { ascending: true })

    if (error || !data) return []
    return data
  }

  async updateItemBalance(itemId: string, balance: number): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('bank_statement_items')
      .update({ balance })
      .eq('id', itemId)

    if (error) {
      logError('Error updating item balance:', error)
      throw new Error('Failed to update item balance')
    }
  }

  async updateClosingBalance(statementId: string, closingBalance: number, totalItems: number): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('bank_statements')
      .update({ closing_balance: closingBalance, total_items: totalItems })
      .eq('id', statementId)

    if (error) {
      logError('Error updating statement closing balance:', error)
    }
  }

  async getSignedUrl(path: string): Promise<string> {
    const supabase = await createClient()
    const { data, error } = await supabase.storage
      .from('statements')
      .createSignedUrl(path, 3600)

    if (error) {
      logError('Error creating signed URL:', error)
      throw new Error('Failed to get file access')
    }
    return data.signedUrl
  }

  async uploadFile(path: string, buffer: Buffer, contentType: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase.storage
      .from('statements')
      .upload(path, buffer, { contentType, duplex: 'half' })

    if (error) {
      logError('Error uploading file:', error)
      throw new Error(`Failed to upload file: ${error.message}`)
    }
  }

  async removeFile(path: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase.storage
      .from('statements')
      .remove([path])

    if (error) {
      logError('Error deleting file from storage:', error)
      throw new Error(`Failed to delete file from storage: ${error.message}`)
    }
  }

  async upload(path: string, buffer: Buffer, contentType: string): Promise<{ path: string }> {
    await this.uploadFile(path, buffer, contentType)
    return { path }
  }

  async remove(paths: string[]): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase.storage
      .from('statements')
      .remove(paths)

    if (error) {
      logError('Error removing files:', error)
      throw new Error(`Failed to remove files: ${error.message}`)
    }
  }
}

const globalForStatements = globalThis as unknown as {
  statementRepoInstance: StatementRepository | undefined
}

export function getStatementRepository(): StatementRepository {
  if (globalForStatements.statementRepoInstance) {
    return globalForStatements.statementRepoInstance
  }

  if (isE2EMode()) {
    globalForStatements.statementRepoInstance = new FakeStatementRepository()
  } else {
    globalForStatements.statementRepoInstance = new SupabaseStatementsRepository()
  }
  
  return globalForStatements.statementRepoInstance
}

export function setStatementRepository(mockRepo: StatementRepository): void {
  globalForStatements.statementRepoInstance = mockRepo
}
