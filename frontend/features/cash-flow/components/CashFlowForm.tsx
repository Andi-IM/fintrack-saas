'use client'

import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { insertCashFlow, updateCashFlow } from "@/features/cash-flow/actions/cash_flow"
import { useRouter } from 'next/navigation'
import { Tables } from '@/lib/database.types'
import { Account } from '@/lib/repositories/types'
import { Loader2, Plus, Minus, Receipt, Link as LinkIcon } from 'lucide-react'
import { useForm, useWatch, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from '@/lib/zod'
import { StatementItemSelect } from '@/components/receipts/StatementItemSelect'
import { ReceiptSelect } from '@/components/receipts/ReceiptSelect'
import { MoneyInput, canonicalToNumber } from '@/components/ui/money-input'
import { logError } from '@/lib/logging/log-error'

/** Canonical decimal string: no grouping, '.' decimal, max 2 fraction digits. Blank is allowed and means "not set". */
const moneyString = z
  .string()
  .regex(/^(\d+(\.\d{1,2})?)?$/, 'Nominal tidak valid')
  .optional()

const cashFlowFormSchema = z.object({
  date: z.string().min(1, 'Tanggal & Waktu diperlukan'),
  income: moneyString,
  expense: moneyString,
  main_category: z.string().min(1, 'Kategori Besar diperlukan'),
  sub_category: z.string().optional(),
  description: z.string().optional(),
  payment_method: z.string().optional(),
  account_id: z.string().uuid().nullable().optional(),
  receipt_id: z.string().uuid().nullable().optional(),
  source_item_id: z.string().uuid().nullable().optional(),
}).refine(
  (data) => (Number(data.income ?? '') > 0) !== (Number(data.expense ?? '') > 0),
  { message: 'Isi salah satu: pemasukan atau pengeluaran.', path: ['income'] },
)

type CashFlowFormValues = z.infer<typeof cashFlowFormSchema>

export function CashFlowForm({
  initialData,
  accounts = [],
}: {
  initialData?: Tables<'cash_flow'> | null
  accounts?: Account[]
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [amountInvalid, setAmountInvalid] = useState({ income: false, expense: false })

  const [defaultDate] = useState(() => {
    const now = new Date()
    const offset = now.getTimezoneOffset()
    const localNow = new Date(now.getTime() - offset * 60 * 1000)
    return localNow.toISOString().slice(0, 16)
  })

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    control,
    getValues,
    formState: { errors },
  } = useForm<z.input<typeof cashFlowFormSchema>>({
    resolver: zodResolver(cashFlowFormSchema as any),
    defaultValues: {
      date: defaultDate,
      income: '',
      expense: '',
      main_category: 'Kebutuhan (Needs)',
      sub_category: '',
      description: '',
      payment_method: 'Tunai',
      account_id: null,
      receipt_id: null,
      source_item_id: null,
    },
  })

  useEffect(() => {
    if (initialData) {
      reset({
        date: initialData.date ? initialData.date.slice(0, 16) : new Date().toISOString().slice(0, 16),
        income: initialData.income ? String(initialData.income) : '',
        expense: initialData.expense ? String(initialData.expense) : '',
        main_category: initialData.main_category,
        sub_category: initialData.sub_category || '',
        description: initialData.description || '',
        payment_method: initialData.payment_method || 'Tunai',
        account_id: initialData.account_id,
        receipt_id: initialData.receipt_id,
        source_item_id: initialData.source_item_id,
      })
    }
  }, [initialData, reset])

  const selectedAccountId = useWatch({ control, name: 'account_id' })
  const selectedAccount = accounts.find((account) => account.id === selectedAccountId)
  const selectedCurrency = selectedAccount?.currency ?? 'IDR'

  const onSubmit = async (data: CashFlowFormValues) => {
    setLoading(true)
    setServerError(null)
    try {
      // Convert exact decimal strings only when the number round-trips.
      const income = canonicalToNumber(data.income ?? '')
      const expense = canonicalToNumber(data.expense ?? '')
      if (income === null || expense === null) {
        setServerError('Nominal terlalu presisi untuk disimpan.')
        setLoading(false)
        return
      }

      const payload = {
        date: new Date(data.date).toISOString(),
        income,
        expense,
        main_category: data.main_category,
        sub_category: data.sub_category || '',
        description: data.description || '',
        payment_method: data.payment_method || 'Tunai',
        account_id: data.account_id || null,
        receipt_id: data.receipt_id || null,
        source_item_id: data.source_item_id || null,
      }

      if (initialData) {
        const result = await updateCashFlow(initialData.id, payload)
        if (!result.success) {
          setServerError(result.error)
          return
        }
      } else {
        const result = await insertCashFlow(payload)
        if (!result.success) {
          setServerError(result.error)
          return
        }
      }

      router.refresh()
      router.push('/')
    } catch (err) {
      logError('cash_flow_submit', err)
      setServerError('Terjadi kesalahan yang tidak terduga.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Card className="shadow-sm border-slate-200 rounded-xl bg-card flex-1 overflow-hidden relative">
      <div className="absolute top-0 left-0 w-full h-1 bg-indigo-600"></div>
      <CardHeader className="border-b border-slate-100 pb-4">
        <CardTitle className="text-lg font-bold text-foreground">
          {initialData ? 'Edit Arus Kas' : 'Entri Arus Kas Manual'}
        </CardTitle>
        <CardDescription>
          Masukkan detail arus kas masuk dan keluar secara manual.
        </CardDescription>
      </CardHeader>
      
      <CardContent className="pt-6 space-y-6">
        <form onSubmit={handleSubmit(onSubmit as any)} className="space-y-5">
          {serverError && (
            <div
              role="alert"
              aria-live="assertive"
              className="bg-rose-50 border border-rose-200 rounded-lg p-3 text-sm text-rose-700 font-semibold"
            >
              {serverError}
            </div>
          )}

          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="date" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Tanggal & Waktu</Label>
              <Input 
                id="date"
                type="datetime-local" 
                {...register('date')}
                className="h-11 rounded-lg border-slate-200 font-mono"
                aria-invalid={!!errors.date}
                aria-describedby={errors.date ? 'date-error' : undefined}
              />
              {errors.date && <p id="date-error" className="text-xs text-rose-500 font-semibold" role="alert">{errors.date.message}</p>}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="main_category" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Kategori Besar</Label>
                <select 
                  id="main_category"
                  {...register('main_category')}
                  className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600"
                  aria-invalid={!!errors.main_category}
                  aria-describedby={errors.main_category ? 'main_category-error' : undefined}
                >
                  <option value="Kebutuhan (Needs)">Kebutuhan (Needs)</option>
                  <option value="Keinginan (Wants)">Keinginan (Wants)</option>
                  <option value="Tabungan & Investasi">Tabungan & Investasi</option>
                  <option value="Pendapatan (Income)">Pendapatan (Income)</option>
                  <option value="Transfer/Lainnya">Transfer / Lainnya</option>
                </select>
                {errors.main_category && <p id="main_category-error" className="text-xs text-rose-500 font-semibold" role="alert">{errors.main_category.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="sub_category" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Sub Kategori</Label>
                <Input 
                  id="sub_category"
                  type="text" 
                  {...register('sub_category')}
                  className="h-11 rounded-lg border-slate-200" 
                  placeholder="e.g. Makanan, Transport..." 
                />
              </div>
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="description" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Deskripsi / Catatan</Label>
              <Input 
                id="description"
                type="text" 
                {...register('description')}
                className="h-11 rounded-lg border-slate-200" 
                placeholder="Deskripsi detail transaksi..." 
              />
            </div>

            <div className="grid grid-cols-2 gap-4 p-4 bg-slate-50 dark:bg-muted rounded-xl border border-slate-200">
              <div className="space-y-2">
                <Label htmlFor="income" className="text-xs font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-wider flex items-center gap-1">
                  <Plus className="w-3 h-3" aria-hidden="true" /> Arus Masuk (Income)
                </Label>
                <Controller
                  name="income"
                  control={control}
                  render={({ field }) => (
                    <MoneyInput
                      id="income"
                      value={field.value ?? ''}
                      onValueChange={field.onChange}
                      onBlur={field.onBlur}
                      onErrorChange={(hasError) => setAmountInvalid((prev) => ({ ...prev, income: hasError }))}
                      currency={selectedCurrency}
                      error={errors.income?.message}
                    />
                  )}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="expense" className="text-xs font-bold text-rose-700 dark:text-rose-400 uppercase tracking-wider flex items-center gap-1">
                  <Minus className="w-3 h-3" aria-hidden="true" /> Arus Keluar (Expense)
                </Label>
                <Controller
                  name="expense"
                  control={control}
                  render={({ field }) => (
                    <MoneyInput
                      id="expense"
                      value={field.value ?? ''}
                      onValueChange={field.onChange}
                      onBlur={field.onBlur}
                      onErrorChange={(hasError) => setAmountInvalid((prev) => ({ ...prev, expense: hasError }))}
                      currency={selectedCurrency}
                      error={errors.expense?.message}
                    />
                  )}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="account_id" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Akun</Label>
              <Controller
                name="account_id"
                control={control}
                render={({ field }) => (
                  <select
                    id="account_id"
                    value={field.value ?? ''}
                    onChange={(event) => {
                      const accountId = event.target.value || null
                      field.onChange(accountId)
                      const account = accounts.find((item) => item.id === accountId)
                      if (account) setValue('payment_method', account.display_name)
                    }}
                    className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600"
                  >
                    <option value="">Tanpa akun (legacy)</option>
                    {initialData?.account_id && !accounts.some((account) => account.id === initialData.account_id) && (
                      <option value={initialData.account_id}>{initialData.payment_method || 'Akun terarsip'}</option>
                    )}
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.display_name}
                        {account.institution_name && account.institution_name !== account.display_name
                          ? ` (${account.institution_name})`
                          : ''}
                        {account.account_last4 ? ` •••• ${account.account_last4}` : ''}
                        {account.currency !== 'IDR' ? ` · ${account.currency}` : ''}
                      </option>
                    ))}
                  </select>
                )}
              />
              <p className="text-[11px] text-muted-foreground">Pilih akun agar transaksi terhubung ke saldo akun, bukan hanya nama metode pembayaran.</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="payment_method" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Metode Pembayaran / Sumber Dana</Label>
              <select 
                id="payment_method"
                {...register('payment_method')}
                className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600"
              >
                {initialData?.payment_method && !accounts.some((account) => account.display_name === initialData.payment_method) && (
                  <option value={initialData.payment_method}>{initialData.payment_method} (legacy)</option>
                )}
                {accounts.map((account) => (
                  <option key={account.id} value={account.display_name}>{account.display_name}</option>
                ))}
                <option value="Tunai">Tunai</option>
                <option value="Lainnya">Lainnya</option>
              </select>
              {errors.payment_method && <p className="text-xs text-rose-500 font-semibold">{errors.payment_method.message}</p>}
            </div>

            {/* Relasi dengan dokumen pendukung */}
            <div className="pt-4 border-t border-slate-100 space-y-4">
              <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Dokumen Pendukung (Opsional)</h2>
              
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-foreground flex items-center gap-1">
                    <Receipt className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                    Kaitkan dengan Resit
                  </Label>
                  <Controller
                    name="receipt_id"
                    control={control}
                    render={({ field }) => (
                      <ReceiptSelect 
                        value={field.value} 
                        onChange={field.onChange}
                        onSelect={(item) => {
                          if (item.date) {
                            try {
                              const d = new Date(item.date)
                              if (!isNaN(d.getTime())) {
                                const offset = d.getTimezoneOffset()
                                const localDate = new Date(d.getTime() - offset * 60 * 1000)
                                setValue('date', localDate.toISOString().slice(0, 16))
                              }
                            } catch (e) {
                              logError('cash_flow_statement_date', e)
                            }
                          }
                          if (!getValues('description')) setValue('description', item.store_name)
                          if (!getValues('expense') && !getValues('income')) setValue('expense', String(item.total_price))
                        }}
                      />
                    )}
                  />
                </div>

                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-foreground flex items-center gap-1">
                    <LinkIcon className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                    Kaitkan dengan Mutasi Bank
                  </Label>
                  <Controller
                    name="source_item_id"
                    control={control}
                    render={({ field }) => (
                      <StatementItemSelect 
                        value={field.value} 
                        onChange={field.onChange}
                        onSelect={(item) => {
                          if (item.date) {
                            try {
                              const d = new Date(item.date)
                              if (!isNaN(d.getTime())) {
                                const offset = d.getTimezoneOffset()
                                const localDate = new Date(d.getTime() - offset * 60 * 1000)
                                setValue('date', localDate.toISOString().slice(0, 16))
                              }
                            } catch (e) {
                              logError('cash_flow_statement_date', e)
                            }
                          }
                          if (!getValues('description')) setValue('description', item.description)
                          if (!getValues('expense') && !getValues('income')) {
                            if (item.type === 'income') setValue('income', String(item.amount))
                            else setValue('expense', String(item.amount))
                          }
                        }}
                      />
                    )}
                  />
                </div>
              </div>
            </div>
          </div>
          
          <div className="pt-4 flex gap-3">
            <Button type="button" variant="outline" onClick={() => router.push('/')} className="flex-1 h-11 rounded-lg font-bold" aria-label="Batal dan kembali ke dashboard">
              Batal
            </Button>
            <Button type="submit" data-testid="submit-cashflow-btn" disabled={loading || amountInvalid.income || amountInvalid.expense} className="flex-1 h-11 rounded-lg font-bold bg-indigo-600 hover:bg-indigo-700 text-white">
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {initialData ? 'Simpan Perubahan' : 'Simpan Arus Kas'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
