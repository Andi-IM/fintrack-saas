import { Tables } from '@/lib/database.types'
import { ReceiptRepository } from './receipts'
import { IDEMPOTENCY_CONFLICT_ERROR } from './scan-idempotency'
import { MOCK_USER_ID, readDB, writeDB } from './fs-mock-db'

type ReceiptRowWithRequest = Tables<'receipts'> & {
  request_id?: string | null
  request_fingerprint?: string | null
}

export class FakeReceiptRepository implements ReceiptRepository {
  private _items: Map<string, Tables<'receipts_items'>[]> = new Map()

  async save(data: Parameters<ReceiptRepository['save']>[0]): Promise<Tables<'receipts'>> {
    const db = readDB()
    const ownerId = data.userId || MOCK_USER_ID
    const rows = db.receipts as ReceiptRowWithRequest[]
    const fingerprint = JSON.stringify({
      receipt: {
        type: data.type,
        storeName: data.storeName,
        storeAddress: data.storeAddress || null,
        date: data.date,
        totalPrice: data.totalPrice,
        paymentMethod: data.paymentMethod || null,
        accountId: data.accountId ?? null,
        amountPaid: data.amountPaid ?? null,
        change: data.change ?? null,
        atmId: data.atmId || null,
        transactionType: data.transactionType || null,
        fee: data.fee ?? 0,
        bankStatementItemId: data.bankStatementItemId || null,
      },
      items: data.items ?? [],
      file: data.file ? `${data.file.name}:${data.file.size}` : null,
    })

    if (data.requestId) {
      const existing = rows.find(
        (row) => row.user_id === ownerId && row.request_id === data.requestId
      )
      if (existing) {
        if (existing.request_fingerprint !== fingerprint) {
          throw new Error(IDEMPOTENCY_CONFLICT_ERROR)
        }
        return existing
      }
    }

    const id = `receipt-e2e-${crypto.randomUUID()}`
    const newReceipt: ReceiptRowWithRequest = {
      id,
      created_at: new Date().toISOString(),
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
      file_path: data.file ? `${ownerId}/mock-path/${data.file.name}` : null,
      bank_statement_item_id: data.bankStatementItemId || null,
      user_id: ownerId,
      request_id: data.requestId ?? null,
      request_fingerprint: fingerprint,
    }

    const itemsToInsert = (data.items ?? []).map((item) => ({
      id: `item-${crypto.randomUUID()}`,
      receipt_id: id,
      product_name: item.productName,
      quantity: item.quantity,
      price: item.price,
    }))

    // Single mutation: header and items commit together.
    db.receipts.push(newReceipt)
    if (itemsToInsert.length > 0) {
      this._items.set(id, itemsToInsert)
    }
    writeDB(db)

    return newReceipt
  }

  async findAll(): Promise<any[]> {
    const db = readDB()
    return db.receipts.map(receipt => ({
      ...receipt,
      receipts_items: this._items.get(receipt.id) || [],
      bank_statement_items: null // Simplified for mock
    })).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
  }

  async findById(id: string): Promise<Tables<'receipts'> | null> {
    const db = readDB()
    return db.receipts.find(r => r.id === id) || null
  }

  async delete(id: string): Promise<void> {
    const db = readDB()
    db.receipts = db.receipts.filter(r => r.id !== id)
    writeDB(db)
    this._items.delete(id)
  }

  async update(id: string, data: Parameters<ReceiptRepository['update']>[1]): Promise<Tables<'receipts'>> {
    const db = readDB()
    const index = db.receipts.findIndex(r => r.id === id)
    if (index === -1) throw new Error('Receipt not found')

    const updated = {
      ...db.receipts[index],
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
    }

    db.receipts[index] = updated
    writeDB(db)
    return updated
  }

  async insertItems(items: { receipt_id: string; product_name: string; quantity: number; price: number }[]): Promise<void> {
    if (items.length === 0) return
    const receiptId = items[0].receipt_id
    const existing = this._items.get(receiptId) || []
    
    const newItems = items.map(item => ({
      id: `item-${Date.now()}-${Math.random()}`,
      receipt_id: item.receipt_id,
      product_name: item.product_name,
      quantity: item.quantity,
      price: item.price,
      created_at: new Date().toISOString(),
    }))
    
    this._items.set(receiptId, [...existing, ...newItems])
  }

  async deleteItemsByReceiptId(id: string): Promise<void> {
    this._items.delete(id)
  }

  async getFilePathById(id: string): Promise<string | null> {
    const receipt = await this.findById(id)
    return receipt?.file_path || null
  }

  async getSignedUrl(path: string): Promise<string> {
    // Return a dummy data URI for testing
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  }

  async uploadFile(path: string, buffer: Buffer, contentType: string): Promise<void> {
    // No-op for testing
  }

  async removeFile(path: string): Promise<void> {
    // No-op for testing
  }
}
