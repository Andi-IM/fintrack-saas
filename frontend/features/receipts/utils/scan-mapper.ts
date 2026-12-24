import { OCRResult, ReceiptItem, BankTransaction } from '@/lib/ocr/types'
import { formatStatementPeriodInputDate } from '@/lib/utils/statement-period'

export interface ReceiptScanPayload {
  requestId: string
  type: 'shopping' | 'atm'
  storeName: string
  storeAddress: string | null
  date: string
  totalPrice: number
  paymentMethod: string
  accountId: string | null
  amountPaid: number
  change: number
  atmId: string | null
  transactionType: 'withdrawal' | 'deposit' | 'transfer' | null
  fee: number
  bankStatementItemId: null
  items: { productName: string; quantity: number; price: number }[]
  file: File
}

export interface BankStatementScanPayload {
  requestId: string
  accountId: string | null
  bankName: string
  statementPeriod: string
  openingBalance: number | undefined
  closingBalance: number | undefined
  items: BankTransaction[]
  file: File
}

export function isReceiptItem(item: ReceiptItem | BankTransaction): item is ReceiptItem {
  return 'name' in item && 'amount' in item && !('date' in item);
}

export function isBankTransaction(item: ReceiptItem | BankTransaction): item is BankTransaction {
  return 'date' in item && 'amount' in item;
}

export function mapReceiptResultToPayload(
  scanResult: OCRResult,
  fileToScan: File,
  requestId: string = crypto.randomUUID()
): ReceiptScanPayload {
  const receiptItems = scanResult.items
    ? (scanResult.items || []).filter(isReceiptItem)
    : []

  return {
    requestId,
    type: scanResult.type || 'shopping',
    storeName: scanResult.merchant || 'Unknown Merchant',
    storeAddress: scanResult.address || null,
    date: scanResult.date || new Date().toISOString(),
    totalPrice: scanResult.total || 0,
    paymentMethod: scanResult.paymentMethod || 'Cash',
    accountId: scanResult.accountId ?? null,
    amountPaid: scanResult.amountPaid || scanResult.total || 0,
    change: scanResult.change || 0,
    atmId: scanResult.atmId || null,
    transactionType: scanResult.transactionType || null,
    fee: scanResult.fee || 0,
    bankStatementItemId: null,
    items: receiptItems.map(item => ({
      productName: item.name,
      quantity: item.quantity || 1,
      price: item.price ?? item.amount ?? 0,
    })),
    file: fileToScan,
  }
}

export function mapBankStatementResultToPayload(
  scanResult: OCRResult,
  fileToScan: File,
  requestId: string = crypto.randomUUID()
): BankStatementScanPayload {
  const bankTransactions = scanResult.items
    ? (scanResult.items || []).filter(isBankTransaction)
    : []

  return {
    requestId,
    accountId: scanResult.accountId ?? null,
    bankName: scanResult.bank || 'Unknown Bank',
    statementPeriod: formatStatementPeriodInputDate(scanResult.statementPeriod) || scanResult.statementPeriod || 'Unknown Period',
    openingBalance: scanResult.openingBalance ?? undefined,
    closingBalance: scanResult.closingBalance ?? undefined,
    items: bankTransactions,
    file: fileToScan
  }
}
