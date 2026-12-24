import { createHash } from 'node:crypto'
import { logError } from '@/lib/logging/log-error'
import { Tables } from '@/lib/database.types'
import { createClient } from '@/lib/supabase/server'
import { isE2EMode } from '@/lib/e2e-mode'

export const IDEMPOTENCY_CONFLICT_ERROR =
  'Permintaan simpan ini sudah pernah dipakai untuk data yang berbeda. Tutup tinjauan lalu ulangi scan.'

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`
}

export function scanRequestFingerprint(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

export function buildReceiptStoragePath(input: {
  userId: string
  storeName: string
  originalName: string
  timestamp?: number
  randomSuffix?: string
}): string {
  const parts = input.originalName.split('.')
  const lastPart = parts.length > 1 ? parts.pop()! : ''
  const fileExt = lastPart.trim().toLowerCase() || 'jpg'
  const uniqueName = `${input.timestamp ?? Date.now()}-${input.randomSuffix ?? Math.random().toString(36).substring(2, 9)}.${fileExt}`
  const folder = input.storeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'receipt'
  return `${input.userId}/${folder}/${uniqueName}`
}

export interface ReceiptRepository {
  save(data: {
    userId: string
    requestId: string
    type: string
    storeName: string
    storeAddress: string | null
    date: string
    totalPrice: number
    paymentMethod: string | null
    accountId?: string | null
    amountPaid: number | null
    change: number | null
    atmId: string | null
    transactionType: string | null
    fee: number | null
    bankStatementItemId: string | null
    file: File | null
    items?: { productName: string; quantity: number; price: number }[]
  }): Promise<Tables<'receipts'>>

  findAll(): Promise<Tables<'receipts'>[]>
  findById(id: string): Promise<Tables<'receipts'> | null>
  delete(id: string): Promise<void>
  update(id: string, data: {
    type: string
    storeName: string
    storeAddress: string | null
    date: string
    totalPrice: number
    paymentMethod: string | null
    accountId?: string | null
    amountPaid: number | null
    change: number | null
    atmId: string | null
    transactionType: string | null
    fee: number | null
    bankStatementItemId: string | null
  }): Promise<Tables<'receipts'>>

  insertItems(items: { receipt_id: string; product_name: string; quantity: number; price: number }[]): Promise<void>
  deleteItemsByReceiptId(id: string): Promise<void>

  getFilePathById(id: string): Promise<string | null>
  getSignedUrl(path: string): Promise<string>

  uploadFile(path: string, buffer: Buffer, contentType: string): Promise<void>
  removeFile(path: string): Promise<void>
}

export class SupabaseReceiptsRepository implements ReceiptRepository {
  async save(data: Parameters<ReceiptRepository['save']>[0]): Promise<Tables<'receipts'>> {
    const supabase = await createClient()
    const {
      userId,
      requestId,
      type,
      storeName,
      storeAddress,
      date,
      totalPrice,
      paymentMethod,
      accountId,
      amountPaid,
      change,
      atmId,
      transactionType,
      fee,
      bankStatementItemId,
      file,
      items,
    } = data
    if (!requestId) throw new Error('requestId is required')

    const receiptItems = type === 'shopping' ? (items ?? []) : []
    const buffer = file ? Buffer.from(await file.arrayBuffer()) : null
    const fingerprint = scanRequestFingerprint({
      receipt: {
        type,
        storeName,
        storeAddress: storeAddress || null,
        date,
        totalPrice,
        paymentMethod: paymentMethod || null,
        accountId: accountId ?? null,
        amountPaid: amountPaid ?? null,
        change: change ?? null,
        atmId: atmId || null,
        transactionType: transactionType || null,
        fee: fee ?? 0,
        bankStatementItemId: bankStatementItemId || null,
      },
      items: receiptItems,
      file: buffer ? createHash('sha256').update(buffer).digest('hex') : null,
    })

    let uploadedPath: string | null = null
    if (file && buffer) {
      const fullPath = buildReceiptStoragePath({
        userId,
        storeName,
        originalName: file.name,
      })

      const { error: uploadError } = await supabase.storage
        .from('receipts')
        .upload(fullPath, buffer, {
          contentType: file.type || 'image/jpeg',
          duplex: 'half',
        })

      if (uploadError) {
        logError('Error uploading receipt file:', uploadError)
        throw new Error(`Failed to upload receipt file: ${uploadError.message}`)
      }
      uploadedPath = fullPath
    }

    const removeUploadedFile = async () => {
      if (!uploadedPath) return
      await supabase.storage.from('receipts').remove([uploadedPath])
    }

    const rpc = supabase as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>
    }
    const { data: result, error: rpcError } = await rpc.rpc('save_receipt_with_items', {
      p_user_id: userId,
      p_request_id: requestId,
      p_request_fingerprint: fingerprint,
      p_receipt: {
        type,
        store_name: storeName,
        store_address: storeAddress || null,
        date,
        total_price: totalPrice,
        payment_method: paymentMethod || null,
        account_id: accountId ?? null,
        amount_paid: amountPaid ?? null,
        change: change ?? null,
        atm_id: atmId || null,
        transaction_type: transactionType || null,
        fee: fee ?? 0,
        file_path: uploadedPath,
        bank_statement_item_id: bankStatementItemId || null,
      },
      p_items: receiptItems.map((item) => ({
        product_name: item.productName,
        quantity: item.quantity,
        price: item.price,
      })),
    })

    if (rpcError) {
      logError('Error saving receipt atomically:', rpcError)
      // Only a SQLSTATE from the rolled-back transaction proves the object is unreferenced.
      // Without one (network or timeout) the commit may have happened, so the object is kept.
      if (rpcError.code && /^(22|23|42)[0-9A-Z]{3}$/.test(rpcError.code)) {
        await removeUploadedFile()
      }
      if (rpcError.message.includes('different payload')) {
        throw new Error(IDEMPOTENCY_CONFLICT_ERROR)
      }
      throw new Error(`Failed to save receipt: ${rpcError.message}`)
    }

    const payload = result as {
      receipt?: Tables<'receipts'>
      created?: boolean
    } | null
    if (!payload?.receipt?.id) {
      logError('Error saving receipt atomically:', new Error('RPC returned no receipt'))
      throw new Error('Failed to save receipt')
    }

    // A retry of an already-committed request uploads a fresh object before
    // the RPC returns the committed row; that new object is orphaned.
    if (payload.created === false) {
      await removeUploadedFile()
    }

    return payload.receipt
  }

  async findAll(): Promise<Tables<'receipts'>[]> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('receipts')
      .select(`
        *,
        receipts_items (*),
        bank_statement_items (
          *,
          bank_statements (
            bank_name
          )
        )
      `)
      .order('date', { ascending: false })

    if (error) {
      logError('Error fetching receipts:', error)
      throw new Error(`Failed to fetch receipts: ${error.message}`)
    }
    return data || []
  }

  async findById(id: string): Promise<Tables<'receipts'> | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('receipts')
      .select('*')
      .eq('id', id)
      .single()

    if (error) {
      return null
    }
    return data
  }

  async delete(id: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('receipts')
      .delete()
      .eq('id', id)

    if (error) {
      logError('Error deleting receipt:', error)
      throw new Error(`Failed to delete receipt: ${error.message}`)
    }
  }

  async update(id: string, data: {
    type: string
    storeName: string
    storeAddress: string | null
    date: string
    totalPrice: number
    paymentMethod: string | null
    accountId?: string | null
    amountPaid: number | null
    change: number | null
    atmId: string | null
    transactionType: string | null
    fee: number | null
    bankStatementItemId: string | null
  }): Promise<Tables<'receipts'>> {
    const supabase = await createClient()
    const { data: receipt, error: receiptError } = await supabase
      .from('receipts')
      .update({
        type: data.type,
        store_name: data.storeName,
        store_address: data.storeAddress || null,
        date: data.date,
        total_price: data.totalPrice,
        payment_method: data.paymentMethod || null,
        account_id: data.accountId ?? null,
        amount_paid: data.amountPaid ?? null,
        change: data.change ?? null,
        atm_id: data.atmId || null,
        transaction_type: data.transactionType || null,
        fee: data.fee ?? 0,
        bank_statement_item_id: data.bankStatementItemId || null,
      })
      .eq('id', id)
      .select()
      .single()

    if (receiptError) {
      logError('Error updating receipt record:', receiptError)
      throw new Error(`Failed to update receipt: ${receiptError.message}`)
    }
    return receipt
  }

  async insertItems(items: { receipt_id: string; product_name: string; quantity: number; price: number }[]): Promise<void> {
    const supabase = await createClient()
    const { error: itemsError } = await supabase
      .from('receipts_items')
      .insert(items)

    if (itemsError) {
      logError('Error inserting receipt items:', itemsError)
      throw new Error(`Failed to insert receipt items: ${itemsError.message}`)
    }
  }

  async deleteItemsByReceiptId(id: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('receipts_items')
      .delete()
      .eq('receipt_id', id)

    if (error) {
      logError('Error deleting receipt items:', error)
      throw new Error(`Failed to delete receipt items: ${error.message}`)
    }
  }

  async getFilePathById(id: string): Promise<string | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('receipts')
      .select('file_path')
      .eq('id', id)
      .single()

    if (error) {
      return null
    }
    return data?.file_path || null
  }

  async getSignedUrl(path: string): Promise<string> {
    const supabase = await createClient()
    const { data, error } = await supabase.storage
      .from('receipts')
      .createSignedUrl(path, 3600)

    if (error) {
      logError('Error creating signed URL for receipt:', error)
      throw new Error('Failed to get file access')
    }
    return data.signedUrl
  }

  async uploadFile(path: string, buffer: Buffer, contentType: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase.storage
      .from('receipts')
      .upload(path, buffer, { contentType, duplex: 'half' })

    if (error) {
      logError('Error uploading receipt file:', error)
      throw new Error(`Failed to upload receipt file: ${error.message}`)
    }
  }

  async removeFile(path: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase.storage
      .from('receipts')
      .remove([path])

    if (error) {
      logError('Error deleting receipt file from storage:', error)
      throw new Error(`Failed to delete file from storage: ${error.message}`)
    }
  }
}

const globalForReceipts = globalThis as unknown as {
  receiptRepoInstance: ReceiptRepository | undefined
}

export function getReceiptRepository(): ReceiptRepository {
  if (globalForReceipts.receiptRepoInstance) {
    return globalForReceipts.receiptRepoInstance
  }

  if (isE2EMode()) {
    const { FakeReceiptRepository } = require('./fake-receipts')
    globalForReceipts.receiptRepoInstance = new FakeReceiptRepository()
  } else {
    globalForReceipts.receiptRepoInstance = new SupabaseReceiptsRepository()
  }
  return globalForReceipts.receiptRepoInstance!
}

export function setReceiptRepository(mockRepo: ReceiptRepository): void {
  globalForReceipts.receiptRepoInstance = mockRepo
}
