'use client'

import { useEffect, useState, useTransition } from 'react'
import { useForm, useFieldArray, useWatch, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from '@/lib/zod'
import { 
  Plus, 
  Trash2, 
  Save, 
  Loader2,
  Calendar,
  MapPin,
  CreditCard,
  Hash,
  Link as LinkIcon
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { MoneyInput } from "@/components/ui/money-input"
import { Label } from "@/components/ui/label"
import { updateReceipt, deleteReceipt, ReceiptWithItems } from "@/features/receipts/actions/receipts"
import { formatCurrency } from "@/lib/utils/transaction"
import { StatementItemSelect } from './StatementItemSelect'
import { AccountSelect } from '@/features/accounts/components/AccountSelect'
import { getAccounts } from '@/features/accounts/actions/accounts'
import type { Account } from '@/lib/repositories/types'
import { logError } from '@/lib/logging/log-error'
import { toast } from 'sonner'

const receiptItemSchema = z.object({
  productName: z.string().min(1, 'Nama barang harus diisi'),
  quantity: z.preprocess(
    (val) => (val === '' ? 1 : Number(val)),
    z.number().positive('Jumlah harus lebih besar dari 0')
  ),
  price: z.preprocess(
    (val) => (val === '' ? 0 : Number(val)),
    z.number().nonnegative('Harga tidak boleh negatif')
  ),
})

const receiptEditSchema = z.object({
  type: z.enum(['shopping', 'atm']),
  storeName: z.string().min(1, 'Nama toko/bank harus diisi'),
  storeAddress: z.string().nullable().optional(),
  date: z.string().min(1, 'Tanggal & waktu harus diisi'),
  totalPrice: z.preprocess(
    (val) => (val === '' ? 0 : Number(val)),
    z.number().nonnegative('Total nominal tidak boleh negatif')
  ),
  paymentMethod: z.string().nullable().optional(),
  accountId: z.string().uuid().nullable().optional(),
  amountPaid: z.preprocess(
    (val) => (val === '' || val === null || val === undefined ? null : Number(val)),
    z.number().nonnegative('Uang dibayar tidak boleh negatif').nullable().optional()
  ),
  change: z.preprocess(
    (val) => (val === '' || val === null || val === undefined ? null : Number(val)),
    z.number().nonnegative('Kembalian tidak boleh negatif').nullable().optional()
  ),
  atmId: z.string().nullable().optional(),
  transactionType: z.enum(['withdrawal', 'deposit', 'transfer']).nullable().optional(),
  fee: z.preprocess(
    (val) => (val === '' || val === null || val === undefined ? 0 : Number(val)),
    z.number().nonnegative('Biaya admin tidak boleh negatif').nullable().optional()
  ),
  bankStatementItemId: z.string().uuid().nullable().optional(),
  items: z.array(receiptItemSchema).optional().default([]),
})

type ReceiptEditFormValues = z.input<typeof receiptEditSchema>

interface ReceiptEditDialogProps {
  receipt: ReceiptWithItems
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
}

const formatForInput = (dateStr: string) => {
  try {
    const d = new Date(dateStr)
    if (isNaN(d.getTime())) return ''
    const year = d.getFullYear()
    const month = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    const hours = String(d.getHours()).padStart(2, '0')
    const minutes = String(d.getMinutes()).padStart(2, '0')
    return `${year}-${month}-${day}T${hours}:${minutes}`
  } catch {
    return ''
  }
}

export function ReceiptEditDialog({ receipt, open, onOpenChange, onSuccess }: ReceiptEditDialogProps) {
  const [isPending, startTransition] = useTransition()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [invalidMoney, setInvalidMoney] = useState<Record<string, boolean>>({})
  const setMoneyInvalid = (key: string, hasError: boolean) =>
    setInvalidMoney((prev) => ({ ...prev, [key]: hasError }))
  const hasInvalidMoney = Object.values(invalidMoney).some(Boolean)

  // The receipts page does not pass accounts down, so the dialog loads them
  // itself when opened. Archived accounts stay listed only when this receipt
  // already points at one, so its current selection never silently vanishes.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    getAccounts({ status: 'all' })
      .then((loaded) => {
        if (cancelled) return
        setAccounts(
          loaded.filter(
            (account) => account.status === 'active' || account.id === receipt.account_id
          )
        )
      })
      .catch(() => {
        if (!cancelled) setAccounts([])
      })
    return () => {
      cancelled = true
    }
  }, [open, receipt.account_id])

  const {
    register,
    control,
    handleSubmit,
    setValue,
    formState: { errors },
    reset
  } = useForm<ReceiptEditFormValues>({
    resolver: zodResolver(receiptEditSchema),
    defaultValues: {
      type: receipt.type as 'shopping' | 'atm',
      storeName: receipt.store_name,
      storeAddress: receipt.store_address || '',
      date: formatForInput(receipt.date),
      totalPrice: Number(receipt.total_price),
      paymentMethod: receipt.payment_method || '',
      accountId: receipt.account_id ?? null,
      amountPaid: receipt.amount_paid !== null ? Number(receipt.amount_paid) : null,
      change: receipt.change !== null ? Number(receipt.change) : null,
      atmId: receipt.atm_id || '',
      transactionType: (receipt.transaction_type as 'withdrawal' | 'deposit' | 'transfer') || null,
      fee: receipt.fee !== null ? Number(receipt.fee) : 0,
      bankStatementItemId: receipt.bank_statement_item_id || null,
      items: receipt.receipts_items.map(item => ({
        productName: item.product_name,
        quantity: Number(item.quantity),
        price: Number(item.price),
      }))
    }
  })

  // Reset form values if selected receipt changes
  useEffect(() => {
    reset({
      type: receipt.type as 'shopping' | 'atm',
      storeName: receipt.store_name,
      storeAddress: receipt.store_address || '',
      date: formatForInput(receipt.date),
      totalPrice: Number(receipt.total_price),
      paymentMethod: receipt.payment_method || '',
      accountId: receipt.account_id ?? null,
      amountPaid: receipt.amount_paid !== null ? Number(receipt.amount_paid) : null,
      change: receipt.change !== null ? Number(receipt.change) : null,
      atmId: receipt.atm_id || '',
      transactionType: (receipt.transaction_type as 'withdrawal' | 'deposit' | 'transfer') || null,
      fee: receipt.fee !== null ? Number(receipt.fee) : 0,
      bankStatementItemId: receipt.bank_statement_item_id || null,
      items: receipt.receipts_items.map(item => ({
        productName: item.product_name,
        quantity: Number(item.quantity),
        price: Number(item.price),
      }))
    })
  }, [receipt, reset])

  const { fields, append, remove } = useFieldArray({
    control,
    name: 'items'
  })

  const type = useWatch({ control, name: 'type' })
  const accountId = useWatch({ control, name: 'accountId' })
  const storeName = useWatch({ control, name: 'storeName' })
  const watchedItems = useWatch({ control, name: 'items' }) || []

  // Auto calculate total for shopping receipt
  const calculatedTotal = watchedItems.reduce((acc, item) => {
    const qty = Number(item?.quantity) || 0
    const price = Number(item?.price) || 0
    return acc + (qty * price)
  }, 0)

  useEffect(() => {
    if (type === 'shopping') {
      setValue('totalPrice', calculatedTotal)
    }
  }, [calculatedTotal, setValue, type])

  const onSubmit = (values: ReceiptEditFormValues) => {
    const parsed = receiptEditSchema.safeParse(values)
    if (!parsed.success) {
      logError('receipt_edit_validation', parsed.error)
      return
    }

    startTransition(async () => {
      // Re-map to the shape saveReceipt expects
      const formattedInput = {
        type: parsed.data.type,
        storeName: parsed.data.storeName,
        storeAddress: parsed.data.storeAddress || null,
        date: new Date(parsed.data.date).toISOString(),
        totalPrice: parsed.data.totalPrice,
        // Snapshot follows the selected account; the server re-derives it
        // from accountId, this keeps the submitted payload consistent too.
        paymentMethod:
          accounts.find((account) => account.id === parsed.data.accountId)?.display_name ??
          parsed.data.paymentMethod ??
          null,
        accountId: parsed.data.accountId ?? null,
        amountPaid: parsed.data.amountPaid,
        change: parsed.data.change,
        atmId: parsed.data.atmId || null,
        transactionType: parsed.data.transactionType || null,
        fee: parsed.data.fee,
        bankStatementItemId: parsed.data.bankStatementItemId || null,
        items: parsed.data.type === 'shopping' ? parsed.data.items : [],
      }

      const res = await updateReceipt(receipt.id, formattedInput)
      if (res.success) {
        onSuccess()
      } else {
        toast.error('Gagal memperbarui struk. Coba lagi.')
      }
    })
  }

  const handleDelete = async () => {
    if (!window.confirm("Apakah Anda yakin ingin menghapus struk ini? Semua data barang terkait juga akan dihapus.")) {
      return
    }

    startTransition(async () => {
      const res = await deleteReceipt(receipt.id)
      if (res.success) {
        onOpenChange(false)
        onSuccess()
      } else {
        toast.error('Gagal menghapus struk. Coba lagi.')
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md md:max-w-2xl p-0 overflow-hidden bg-muted/50 rounded-3xl border border-border shadow-2xl"
        aria-describedby={undefined}
      >
        <div className="bg-linear-to-br from-indigo-700 to-indigo-900 text-white p-6">
          <DialogTitle className="text-xl font-bold">Edit Data Struk</DialogTitle>
          <DialogDescription className="text-indigo-200 mt-1">
            Perbarui data hasil ekstraksi struk Anda secara manual.
          </DialogDescription>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
          {/* Section 1: Basic Metadata */}
          <div className="space-y-4 bg-card text-card-foreground p-5 rounded-2xl border border-border shadow-sm">
            <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Informasi Utama</h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="type" className="text-xs font-semibold text-muted-foreground">Tipe Struk</Label>
                <select
                  id="type"
                  {...register('type')}
                  className="w-full h-10 px-3 rounded-lg border border-border text-sm bg-card text-card-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                >
                  <option value="shopping">Belanja (Shopping)</option>
                  <option value="atm">Struk ATM</option>
                </select>
                {errors.type && <p className="text-[11px] text-rose-500">{errors.type.message}</p>}
              </div>

              <div className="space-y-2">
                <Label htmlFor="date" className="text-xs font-semibold text-muted-foreground">Tanggal & Waktu</Label>
                <div className="relative">
                  <Calendar className="absolute left-3 top-3 w-4 h-4 text-muted-foreground pointer-events-none" />
                  <Input
                    id="date"
                    type="datetime-local"
                    {...register('date')}
                    className="pl-9 h-10 text-sm"
                  />
                </div>
                {errors.date && <p className="text-[11px] text-rose-500">{errors.date.message}</p>}
              </div>

              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="storeName" className="text-xs font-semibold text-muted-foreground">
                  {type === 'atm' ? 'Nama Bank / ATM' : 'Nama Toko / Merchant'}
                </Label>
                <Input
                  id="storeName"
                  placeholder={type === 'atm' ? 'e.g., Bank Syariah Indonesia' : 'e.g., Raudhah Swalayan'}
                  {...register('storeName')}
                  className="h-10 text-sm"
                />
                {errors.storeName && <p className="text-[11px] text-rose-500">{errors.storeName.message}</p>}
              </div>

              <div className="space-y-2 md:col-span-2">
                <AccountSelect
                  id="receipt-account"
                  label="Akun"
                  accounts={accounts}
                  value={accountId ?? null}
                  disabled={isPending}
                  onChange={(account) => {
                    setValue('accountId', account?.id ?? null)
                    if (account) setValue('paymentMethod', account.display_name)
                  }}
                />
                <p className="text-[11px] text-muted-foreground">
                  Metode pembayaran mengikuti nama akun terpilih sebagai snapshot.
                </p>
              </div>

              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="bankStatementItemId" className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                  <LinkIcon className="w-3.5 h-3.5 text-muted-foreground" />
                  Kaitkan dengan Mutasi Rekening
                </Label>
                <Controller
                  name="bankStatementItemId"
                  control={control}
                  render={({ field }) => (
                    <StatementItemSelect 
                      value={field.value} 
                      onChange={field.onChange}
                      filterBankName={storeName}
                      onSelect={(item) => {
                        if (type === 'atm' && item.bankName) {
                          setValue('storeName', item.bankName)
                        }
                      }}
                    />
                  )}
                />
              </div>

              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="storeAddress" className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-muted-foreground" />
                  Alamat / Lokasi
                </Label>
                <Input
                  id="storeAddress"
                  placeholder="Alamat toko atau lokasi mesin ATM..."
                  {...register('storeAddress')}
                  className="h-10 text-sm"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Specific fields depending on type */}
          {type === 'shopping' ? (
            <>
              {/* Shopping Metadata */}
              <div className="space-y-4 bg-card text-card-foreground p-5 rounded-2xl border border-border shadow-sm">
                <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Detail Pembayaran</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="paymentMethod" className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                      <CreditCard className="w-3.5 h-3.5 text-muted-foreground" />
                      Metode Pembayaran
                    </Label>
                    <Input
                      id="paymentMethod"
                      placeholder="e.g., Tunai, Debit, Qris"
                      {...register('paymentMethod')}
                      className="h-10 text-sm"
                      disabled={Boolean(accountId)}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="amountPaid" className="text-xs font-semibold text-muted-foreground">Uang Dibayar</Label>
                    <Controller
                      name="amountPaid"
                      control={control}
                      render={({ field }) => (
                        <MoneyInput
                          id="amountPaid"
                          value={field.value == null ? '' : String(field.value)}
                          onValueChange={field.onChange}
                          onBlur={field.onBlur}
                          onErrorChange={(hasError) => setMoneyInvalid('amountPaid', hasError)}
                          currency="IDR"
                          disabled={isPending}
                        />
                      )}
                    />
                    {errors.amountPaid && <p className="text-[11px] text-rose-500">{errors.amountPaid.message}</p>}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="change" className="text-xs font-semibold text-muted-foreground">Kembalian</Label>
                    <Controller
                      name="change"
                      control={control}
                      render={({ field }) => (
                        <MoneyInput
                          id="change"
                          value={field.value == null ? '' : String(field.value)}
                          onValueChange={field.onChange}
                          onBlur={field.onBlur}
                          onErrorChange={(hasError) => setMoneyInvalid('change', hasError)}
                          currency="IDR"
                          disabled={isPending}
                        />
                      )}
                    />
                    {errors.change && <p className="text-[11px] text-rose-500">{errors.change.message}</p>}
                  </div>
                </div>
              </div>

              {/* Shopping items list */}
              <div className="space-y-4 bg-card text-card-foreground p-5 rounded-2xl border border-border shadow-sm">
                <div className="flex justify-between items-center">
                  <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Daftar Barang Belanja</h3>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => append({ productName: '', quantity: 1, price: 0 })}
                    className="h-8 rounded-lg text-xs flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Tambah Barang
                  </Button>
                </div>

                {fields.length === 0 ? (
                  <div className="text-center py-6 text-muted-foreground text-xs border border-dashed border-border rounded-xl">
                    Belum ada barang. Klik tombol di atas untuk menambahkan barang belanjaan.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {fields.map((field, idx) => (
                      <div key={field.id} className="flex flex-col md:flex-row gap-3 items-start md:items-end border-b border-border/50 pb-3 md:pb-0 md:border-none">
                        <div className="w-full md:flex-1 space-y-1.5">
                          <Label className="text-[10px] text-muted-foreground font-semibold md:hidden">Nama Barang</Label>
                          <Input
                            placeholder="Nama Barang"
                            {...register(`items.${idx}.productName` as const)}
                            className="h-9 text-xs"
                          />
                          {errors.items?.[idx]?.productName && (
                            <p className="text-[10px] text-rose-500 mt-0.5">{errors.items[idx]?.productName?.message}</p>
                          )}
                        </div>

                        <div className="w-full md:w-20 space-y-1.5">
                          <Label className="text-[10px] text-muted-foreground font-semibold md:hidden">Jumlah</Label>
                          <Input
                            type="number"
                            placeholder="Qty"
                            {...register(`items.${idx}.quantity` as const)}
                            className="h-9 text-xs"
                          />
                          {errors.items?.[idx]?.quantity && (
                            <p className="text-[10px] text-rose-500 mt-0.5">{errors.items[idx]?.quantity?.message}</p>
                          )}
                        </div>

                        <div className="w-full md:w-32 space-y-1.5">
                          <Label htmlFor={`item-price-${idx}`} className="text-[10px] text-muted-foreground font-semibold md:hidden">Harga Satuan</Label>
                          <Controller
                            name={`items.${idx}.price` as const}
                            control={control}
                            render={({ field: priceField }) => (
                              <MoneyInput
                                id={`item-price-${idx}`}
                                value={priceField.value == null ? '' : String(priceField.value)}
                                onValueChange={priceField.onChange}
                                onBlur={priceField.onBlur}
                                onErrorChange={(hasError) => setMoneyInvalid(`item-${field.id}`, hasError)}
                                currency="IDR"
                                disabled={isPending}
                              />
                            )}
                          />
                          {errors.items?.[idx]?.price && (
                            <p className="text-[10px] text-rose-500 mt-0.5">{errors.items[idx]?.price?.message}</p>
                          )}
                        </div>

                        <div className="w-full md:w-32 text-right hidden md:block pb-2">
                          <p className="text-[10px] text-muted-foreground">Subtotal</p>
                          <p className="text-xs font-semibold text-foreground font-mono">
                            {formatCurrency((Number(watchedItems[idx]?.quantity) || 0) * (Number(watchedItems[idx]?.price) || 0))}
                          </p>
                        </div>

                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => {
                            remove(idx)
                            setMoneyInvalid(`item-${field.id}`, false)
                          }}
                          className="text-muted-foreground hover:text-rose-700 dark:text-rose-400 hover:bg-rose-500/100/10 rounded-lg md:mb-0.5 h-9 w-9 shrink-0 align-bottom self-end md:self-auto"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex justify-between items-center pt-4 border-t border-border font-bold text-sm">
                  <span className="text-muted-foreground">Total Harga Terkalkulasi</span>
                  <span className="font-mono text-indigo-700 dark:text-indigo-300">{formatCurrency(calculatedTotal)}</span>
                </div>
              </div>
            </>
          ) : (
            /* ATM Metadata */
            <div className="space-y-4 bg-card text-card-foreground p-5 rounded-2xl border border-border shadow-sm">
              <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Detail Transaksi ATM</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="atmId" className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                    <Hash className="w-3.5 h-3.5 text-muted-foreground" />
                    ATM Terminal ID
                  </Label>
                  <Input
                    id="atmId"
                    placeholder="e.g., S1ARJAGO"
                    {...register('atmId')}
                    className="h-10 text-sm"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="transactionType" className="text-xs font-semibold text-muted-foreground">Jenis Transaksi</Label>
                  <select
                    id="transactionType"
                    {...register('transactionType')}
                    className="w-full h-10 px-3 rounded-lg border border-border text-sm bg-card text-card-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  >
                    <option value="">Pilih Jenis Transaksi</option>
                    <option value="withdrawal">Tarik Tunai</option>
                    <option value="deposit">Setor Tunai</option>
                    <option value="transfer">Transfer</option>
                  </select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="totalPrice" className="text-xs font-semibold text-muted-foreground">Nominal Transaksi</Label>
                  <Controller
                    name="totalPrice"
                    control={control}
                    render={({ field }) => (
                      <MoneyInput
                        id="totalPrice"
                        value={field.value == null ? '' : String(field.value)}
                        onValueChange={field.onChange}
                        onBlur={field.onBlur}
                        onErrorChange={(hasError) => setMoneyInvalid('totalPrice', hasError)}
                        currency="IDR"
                        disabled={isPending}
                      />
                    )}
                  />
                  {errors.totalPrice && <p className="text-[11px] text-rose-500">{errors.totalPrice.message}</p>}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="fee" className="text-xs font-semibold text-muted-foreground">Biaya Admin</Label>
                  <Controller
                    name="fee"
                    control={control}
                    render={({ field }) => (
                      <MoneyInput
                        id="fee"
                        value={field.value == null ? '' : String(field.value)}
                        onValueChange={field.onChange}
                        onBlur={field.onBlur}
                        onErrorChange={(hasError) => setMoneyInvalid('fee', hasError)}
                        currency="IDR"
                        disabled={isPending}
                      />
                    )}
                  />
                  {errors.fee && <p className="text-[11px] text-rose-500">{errors.fee.message}</p>}
                </div>
              </div>
            </div>
          )}
        </form>

        <DialogFooter className="bg-card text-card-foreground p-4 border-t border-border gap-2 flex-row justify-between items-center">
          <div className="flex items-center">
            <Button
              type="button"
              variant="ghost"
              onClick={handleDelete}
              disabled={isPending}
              className="rounded-xl text-xs px-3 text-rose-700 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-500/100/10"
            >
              <Trash2 className="w-3.5 h-3.5 mr-1.5" />
              Hapus
            </Button>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
              className="rounded-xl text-xs px-4"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleSubmit(onSubmit)}
              disabled={isPending || hasInvalidMoney}
              className="rounded-xl text-xs bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-1.5 px-4"
            >
              {isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              Simpan Perubahan
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
