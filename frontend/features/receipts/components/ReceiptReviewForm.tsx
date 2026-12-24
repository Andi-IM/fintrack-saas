import { useState } from 'react'
import { CheckCircle2, Trash2, Plus } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { MoneyInput, canonicalToNumber, multiplyCanonical } from '@/components/ui/money-input'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { useSubmitScannedData } from '@/features/receipts/hooks/use-submit-scanned-data'
import { isReceiptItem } from '../utils/scan-mapper'
import { Account } from '@/lib/repositories/types'
import { AccountSelect } from '@/features/accounts/components/AccountSelect'

export function ReceiptReviewForm({ accounts = [] }: { accounts?: Account[] }) {
  const {
    scanResult,
    updateScanResultItem,
    deleteScanResultItem,
    addScanResultItem,
    updateScanResultField,
    resetScan,
  } = useScanStore()

  const { handleSaveScannedItems, saving, saveError } = useSubmitScannedData('Receipt')
  const [moneyErrors, setMoneyErrors] = useState<Record<string, boolean>>({})
  const hasMoneyError = Object.values(moneyErrors).some(Boolean)
  const [itemPriceInvalid, setItemPriceInvalid] = useState<Record<number, boolean>>({})
  const hasItemPriceError = Object.values(itemPriceInvalid).some(Boolean)

  // Keeps the per-row error keyed to the right row after a delete shifts indexes.
  const removeItemPriceError = (index: number) =>
    setItemPriceInvalid((prev) => {
      const next: Record<number, boolean> = {}
      for (const [key, hasError] of Object.entries(prev)) {
        const rowIndex = Number(key)
        if (rowIndex === index) continue
        next[rowIndex > index ? rowIndex - 1 : rowIndex] = hasError
      }
      return next
    })

  // Blank stays undefined, never 0: a silently zeroed total would be saved as a real value.
  const toMoneyNumber = (canonical: string): number | undefined =>
    canonical === '' ? undefined : (canonicalToNumber(canonical) ?? undefined)
  const toMoneyValue = (amount: number | undefined): string =>
    amount == null ? '' : String(amount)
  // Exact decimal subtotal; null when the product cannot be stored as a valid money value.
  const exactAmount = (canonicalPrice: string, quantity: number): number | null => {
    const product = multiplyCanonical(canonicalPrice, quantity)
    return product === null ? null : canonicalToNumber(product)
  }

  // Explicit price, else amount spread over quantity. Undefined when both are blank, so blanks never become 0.
  const derivedPrice = (item: { price?: number | null; amount?: number | null; quantity?: number | null }): number | undefined => {
    if (item.price != null) return item.price
    if (item.amount == null) return undefined
    const qty = item.quantity ?? 1
    return qty > 0 ? item.amount / qty : item.amount
  }

  if (!scanResult) return null

  const receiptItems = scanResult.items
    ? scanResult.items.filter(isReceiptItem)
    : []

  return (
    <div className="bg-card text-card-foreground border border-border rounded-xl p-0 overflow-hidden shadow-sm">
      <div className="bg-emerald-500/10 px-4 py-3 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 text-emerald-500" />
          <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">Extraction Successful - Review & Edit</p>
        </div>
      </div>
      <div className="p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <AccountSelect
              id="receipt-account"
              label="Akun Pembayaran"
              accounts={accounts}
              value={scanResult.accountId}
              onChange={(account) => {
                updateScanResultField('accountId', account?.id ?? null)
                if (account) updateScanResultField('paymentMethod', account.display_name)
              }}
            />
          </div>
          <div>
            <label htmlFor="receipt-type" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Receipt Type</label>
            <select
              id="receipt-type"
              aria-label="Receipt Type"
              value={scanResult.type || 'shopping'}
              onChange={(e) => updateScanResultField('type', e.target.value as 'shopping' | 'atm')}
              className="h-8 w-full text-xs font-bold rounded-md border border-input bg-background text-foreground px-2 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            >
              <option value="shopping">Belanja (Shopping)</option>
              <option value="atm">ATM (Withdrawal/Deposit)</option>
            </select>
          </div>
          <div>
            <label htmlFor="merchant" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Merchant / Bank</label>
            <Input
              id="merchant"
              aria-label="Merchant / Bank"
              value={scanResult.merchant || ''}
              onChange={(e) => updateScanResultField('merchant', e.target.value)}
              className="h-8 text-sm font-bold"
            />
          </div>
          <div>
            <label htmlFor="receipt-date" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Date & Time</label>
            <Input
              id="receipt-date"
              type="datetime-local"
              aria-label="Date & Time"
              value={scanResult.date ? scanResult.date.slice(0, 16) : ''}
              onChange={(e) => updateScanResultField('date', e.target.value ? new Date(e.target.value).toISOString() : '')}
              className="h-8 text-xs font-bold font-mono"
            />
          </div>
          <div>
            <label htmlFor="total-amount" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1 sm:text-right">Total Amount</label>
            <MoneyInput
              id="total-amount"
              value={toMoneyValue(scanResult.total)}
              onValueChange={(value) => updateScanResultField('total', toMoneyNumber(value) ?? null)}
              onErrorChange={(hasError) => setMoneyErrors((prev) => ({ ...prev, total: hasError }))}
            />
          </div>

          {(scanResult.type || 'shopping') === 'atm' ? (
            <>
              <div>
                <label htmlFor="atm-id" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">ATM ID / Terminal</label>
                <Input
                  id="atm-id"
                  aria-label="ATM ID / Terminal"
                  value={scanResult.atmId || ''}
                  onChange={(e) => updateScanResultField('atmId', e.target.value)}
                  className="h-8 text-xs font-bold"
                  placeholder="e.g. ATM001"
                />
              </div>
              <div>
                <label htmlFor="transaction-type" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Transaction Type</label>
                <select
                  id="transaction-type"
                  aria-label="Transaction Type"
                  value={scanResult.transactionType || 'withdrawal'}
                  onChange={(e) => updateScanResultField('transactionType', e.target.value as any)}
                  className="h-8 w-full text-xs font-bold rounded-md border border-input bg-background text-foreground px-2 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                >
                  <option value="withdrawal">Penarikan (Withdrawal)</option>
                  <option value="deposit">Setoran (Deposit)</option>
                  <option value="transfer">Transfer</option>
                </select>
              </div>
              <div>
                <label htmlFor="admin-fee" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1 sm:text-right">Admin Fee</label>
                <MoneyInput
                  id="admin-fee"
                  value={toMoneyValue(scanResult.fee)}
                  onValueChange={(value) => updateScanResultField('fee', toMoneyNumber(value) ?? null)}
                  onErrorChange={(hasError) => setMoneyErrors((prev) => ({ ...prev, fee: hasError }))}
                />
              </div>
              <div>
                <label htmlFor="atm-reference" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Nomor Referensi</label>
                <Input
                  id="atm-reference"
                  aria-label="Nomor Referensi"
                  value={scanResult.referenceNumber || ''}
                  onChange={(e) => updateScanResultField('referenceNumber', e.target.value)}
                  className="h-8 text-xs font-bold font-mono"
                  placeholder="e.g. Ref No"
                />
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-2">
                <label htmlFor="store-address" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Store Address</label>
                <Input
                  id="store-address"
                  aria-label="Store Address"
                  value={scanResult.address || ''}
                  onChange={(e) => updateScanResultField('address', e.target.value)}
                  className="h-8 text-xs"
                  placeholder="e.g. Jl. Raya Kemang No. 10"
                />
              </div>
              <div>
                <label htmlFor="payment-method" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Payment Method</label>
                <Input
                  id="payment-method"
                  aria-label="Payment Method"
                  value={scanResult.paymentMethod || 'Cash'}
                  onChange={(e) => updateScanResultField('paymentMethod', e.target.value)}
                  className="h-8 text-xs font-bold"
                />
              </div>
              <div>
                <label htmlFor="cash-paid" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1 sm:text-right">Cash Paid</label>
                <MoneyInput
                  id="cash-paid"
                  value={toMoneyValue(scanResult.amountPaid ?? scanResult.total)}
                  onValueChange={(value) => updateScanResultField('amountPaid', toMoneyNumber(value) ?? null)}
                  onErrorChange={(hasError) => setMoneyErrors((prev) => ({ ...prev, amountPaid: hasError }))}
                />
              </div>
              <div>
                <label htmlFor="change-amount" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1 sm:text-right">Change (Kembalian)</label>
                <MoneyInput
                  id="change-amount"
                  value={toMoneyValue(scanResult.change)}
                  onValueChange={(value) => updateScanResultField('change', toMoneyNumber(value) ?? null)}
                  onErrorChange={(hasError) => setMoneyErrors((prev) => ({ ...prev, change: hasError }))}
                />
              </div>
              <div>
                <label htmlFor="shopping-reference" className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Nomor Referensi</label>
                <Input
                  id="shopping-reference"
                  aria-label="Nomor Referensi"
                  value={scanResult.referenceNumber || ''}
                  onChange={(e) => updateScanResultField('referenceNumber', e.target.value)}
                  className="h-8 text-xs font-bold font-mono"
                  placeholder="e.g. Ref No"
                />
              </div>
            </>
          )}
        </div>

        {(scanResult.type || 'shopping') !== 'atm' && (
          <div className="bg-muted/50 rounded-lg p-3 space-y-2 border border-border max-h-none overflow-y-visible sm:max-h-[200px] sm:overflow-y-auto overflow-x-hidden shadow-inner">
            <div className="flex items-center justify-between">
              <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Identified Items</p>
              <button
                onClick={() => addScanResultItem()}
                className="flex items-center gap-1 text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-200 hover:bg-indigo-500/100/10 px-2 py-0.5 rounded transition-colors"
                aria-label="Tambah item baru"
              >
                <Plus className="w-3 h-3" />
                Tambah Item
              </button>
            </div>
            {receiptItems.length > 0 ? (
               receiptItems.map((item, i) => (
                 <div
                   key={i}
                   className="flex flex-col gap-2 p-2.5 bg-card text-card-foreground rounded-xl border border-border shadow-sm sm:flex-row sm:items-center sm:gap-2 sm:p-0 sm:bg-transparent sm:border-none sm:shadow-none sm:border-b sm:border-border sm:border-dashed sm:pb-2 sm:last:border-0 sm:last:pb-0"
                 >
                   {/* Row 1: Product Name and Delete button */}
                   <div className="flex items-center gap-2 w-full sm:flex-1">
                     <Input
                       aria-label={`Nama produk item ${i + 1}`}
                       value={item.name}
                       onChange={(e) => updateScanResultItem(i, 'name', e.target.value)}
                       className="h-8 text-xs flex-1 bg-muted/50 border-border focus-visible:ring-1 sm:h-7 sm:text-[11px] sm:bg-transparent sm:border-none rounded-lg"
                       placeholder="Nama produk"
                     />
                     <button
                       onClick={() => {
                         removeItemPriceError(i)
                         deleteScanResultItem(i)
                       }}
                       className="p-1.5 text-muted-foreground hover:text-rose-500 hover:bg-rose-500/100/10 rounded-lg transition-colors sm:p-1"
                       aria-label="Hapus item ini"
                     >
                       <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                     </button>
                   </div>

                   <div className="flex items-center gap-2 w-full sm:w-auto">
                     <div className="flex items-center gap-1.5 flex-1 sm:flex-none">
                       <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider sm:hidden">QTY</span>
                       <Input
                         aria-label={`Jumlah item ${i + 1}`}
                         type="number"
                         value={item.quantity ?? 1}
                         onChange={(e) => {
                           const qty = Number(e.target.value)
                           if (!Number.isFinite(qty) || qty <= 0) return
                           const unit = derivedPrice(item)
                           const amount = unit == null ? null : exactAmount(String(unit), qty)
                           updateScanResultItem(i, 'quantity', qty)
                           if (unit == null || amount == null) return
                           updateScanResultItem(i, 'price', unit)
                           updateScanResultItem(i, 'amount', amount)
                         }}
                         className="h-8 text-xs w-full text-center bg-muted/50 border-border focus-visible:ring-1 font-mono sm:h-7 sm:text-[11px] sm:w-12 sm:bg-transparent sm:border-none rounded-lg"
                         placeholder="Qty"
                       />
                       <span className="text-muted-foreground text-[10px] px-0.5 hidden sm:inline">×</span>
                     </div>

                     <div className="flex items-center gap-1.5 flex-2 sm:flex-none">
                       <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider sm:hidden">HARGA</span>
                       <label htmlFor={`receipt-item-price-${i}`} className="sr-only">Harga satuan item {i + 1}</label>
                       <MoneyInput
                         id={`receipt-item-price-${i}`}
                         value={toMoneyValue(derivedPrice(item))}
                         onValueChange={(value) => {
                           const price = toMoneyNumber(value)
                           const qty = item.quantity ?? 1
                           updateScanResultItem(i, 'price', price ?? null)
                           updateScanResultItem(i, 'quantity', qty)
                           updateScanResultItem(i, 'amount', price == null ? null : exactAmount(value, qty))
                         }}
                         onErrorChange={(hasError) => setItemPriceInvalid((prev) => ({ ...prev, [i]: hasError }))}
                         className="w-full sm:w-20"
                         placeholder="Harga"
                       />
                       <span className="text-muted-foreground text-[10px] px-0.5 hidden sm:inline">=</span>
                     </div>
                   </div>

                   <div className="flex items-center justify-between w-full border-t border-border pt-1.5 mt-0.5 sm:w-auto sm:border-none sm:pt-0 sm:mt-0 sm:justify-end">
                     <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider sm:hidden">TOTAL</span>
                     <span
                       aria-label={`Subtotal item ${i + 1}`}
                       className="text-xs font-bold text-muted-foreground font-mono w-20 text-right px-1 sm:text-[11px] sm:text-muted-foreground sm:font-bold"
                     >
                       {(item.amount || 0).toLocaleString('id-ID')}
                     </span>
                   </div>
                 </div>
               ))
             ) : (
               <p className="text-[11px] text-muted-foreground italic text-center py-2">Belum ada item terdeteksi. Klik &quot;Tambah Item&quot; untuk menambahkan.</p>
             )}
          </div>
        )}

        {saveError && (
          <p role="alert" className="text-xs font-medium text-rose-700">
            {saveError}
          </p>
        )}

        <div className="pt-2 flex gap-3">
          <Button variant="outline" className="flex-1 font-bold h-11 shadow-sm" onClick={resetScan} disabled={saving}>
            Discard
          </Button>
          <Button
            className="flex-1 bg-emerald-700 hover:bg-emerald-800 text-white font-bold h-11 shadow-md shadow-emerald-100"
            onClick={handleSaveScannedItems}
            disabled={
              saving ||
              scanResult.total == null ||
              hasMoneyError ||
              hasItemPriceError ||
              receiptItems.some((item) => item.price == null && item.amount == null)
            }
            aria-busy={saving}
          >
            {saving ? 'Saving…' : 'Confirm & Save'}
          </Button>
        </div>
      </div>
    </div>
  )
}
