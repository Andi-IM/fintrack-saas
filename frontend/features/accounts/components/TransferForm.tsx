'use client'

import { FormEvent, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowRightLeft, Loader2, Trash2 } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MoneyInput } from '@/components/ui/money-input'
import { Label } from '@/components/ui/label'
import type { Account } from '@/lib/repositories/types'
import type { AccountTransferInput } from '@/features/accounts/types'
import { createTransfer, deleteTransfer, updateTransfer } from '@/features/accounts/actions/accounts'

type TransferInitialData = AccountTransferInput & { transfer_group_id: string }

/** Local `datetime-local` value for an ISO timestamp (or now when omitted). */
function toLocalInputValue(iso?: string): string {
  const date = iso ? new Date(iso) : new Date()
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function accountOptionLabel(account: Account): string {
  return [
    account.display_name,
    account.institution_name && account.institution_name !== account.display_name
      ? `(${account.institution_name})`
      : null,
    account.account_last4 ? `•••• ${account.account_last4}` : null,
    `· ${account.currency}`,
  ]
    .filter(Boolean)
    .join(' ')
}

export function TransferForm({
  accounts,
  initialData,
}: {
  accounts: Account[]
  initialData?: TransferInitialData | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [serverError, setServerError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})

  const activeAccounts = useMemo(
    () => accounts.filter((account) => account.status === 'active'),
    [accounts]
  )
  const [fromAccountId, setFromAccountId] = useState(initialData?.from_account_id ?? '')
  const [toAccountId, setToAccountId] = useState(initialData?.to_account_id ?? '')
  const [amount, setAmount] = useState(String(initialData?.amount ?? ''))
  const [fee, setFee] = useState(String(initialData?.fee ?? 0))
  const [amountInvalid, setAmountInvalid] = useState(false)
  const [feeInvalid, setFeeInvalid] = useState(false)

  const fromAccount = activeAccounts.find((account) => account.id === fromAccountId)
  // Transfers only move money within one currency; cross-currency moves are
  // recorded as separate entries with the applied rate (RPC enforces this).
  const destinationAccounts = activeAccounts.filter(
    (account) =>
      account.id !== fromAccountId &&
      (!fromAccount || account.currency === fromAccount.currency)
  )

  const handleFromChange = (nextFromId: string) => {
    setFromAccountId(nextFromId)
    const nextFrom = activeAccounts.find((account) => account.id === nextFromId)
    const currentTo = activeAccounts.find((account) => account.id === toAccountId)
    if (!currentTo || currentTo.id === nextFromId || currentTo.currency !== nextFrom?.currency) {
      setToAccountId('')
    }
  }

  const finish = (message: string) => {
    toast.success(message)
    router.refresh()
    router.push('/accounts')
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setServerError(null)
    setFieldErrors({})
    const form = new FormData(event.currentTarget)
    const payload = {
      from_account_id: fromAccountId,
      to_account_id: toAccountId,
      amount: Number(amount || 0),
      date: String(form.get('date') || ''),
      description: String(form.get('description') || '').trim() || null,
      fee: Number(fee || 0),
    }

    startTransition(async () => {
      const result = initialData
        ? await updateTransfer(initialData.transfer_group_id, payload)
        : await createTransfer(payload)
      if (!result.success) {
        setServerError(result.error)
        setFieldErrors(result.fieldErrors ?? {})
        return
      }
      finish(initialData ? 'Transfer diperbarui' : 'Transfer dicatat')
    })
  }

  const onDelete = () => {
    if (!initialData) return
    const fromName = fromAccount?.display_name ?? 'akun asal'
    const toName =
      activeAccounts.find((account) => account.id === toAccountId)?.display_name ?? 'akun tujuan'
    if (!confirm(`Hapus transfer dari "${fromName}" ke "${toName}"? Kedua sisi transfer dan biayanya akan terhapus.`)) {
      return
    }
    setServerError(null)
    startTransition(async () => {
      const result = await deleteTransfer(initialData.transfer_group_id)
      if (!result.success) {
        setServerError(result.error)
        return
      }
      finish('Transfer dihapus')
    })
  }

  const selectClass =
    'h-11 w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring disabled:opacity-50'
  const labelClass = 'text-xs font-bold text-muted-foreground uppercase tracking-wider'
  const fieldError = (field: string) =>
    fieldErrors[field]?.length ? (
      <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">
        {fieldErrors[field].join(' ')}
      </p>
    ) : null

  return (
    <Card className="shadow-sm border-slate-200 rounded-xl bg-card overflow-hidden relative">
      <div className="absolute top-0 left-0 w-full h-1 bg-indigo-600" />
      <CardHeader className="border-b border-slate-100 pb-4">
        <CardTitle className="text-lg font-bold text-foreground flex items-center gap-2">
          <ArrowRightLeft className="w-5 h-5 text-indigo-600" aria-hidden="true" />
          {initialData ? 'Edit Transfer Antar Akun' : 'Transfer Antar Akun'}
        </CardTitle>
        <CardDescription>
          Pindahkan uang antar akun aktif dengan mata uang yang sama. Transfer tidak dihitung
          sebagai pemasukan atau pengeluaran.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-6">
        <form onSubmit={onSubmit} className="space-y-5">
          {serverError && (
            <div
              role="alert"
              className="bg-rose-50 border border-rose-200 rounded-lg p-3 text-sm text-rose-700 font-semibold"
            >
              {serverError}
            </div>
          )}

          {activeAccounts.length < 2 && (
            <p role="alert" className="text-sm font-semibold text-amber-700 dark:text-amber-300">
              Diperlukan minimal dua akun aktif dengan mata uang yang sama untuk transfer.
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="transfer-from" className={labelClass}>
                Dari Akun
              </Label>
              <select
                id="transfer-from"
                value={fromAccountId}
                onChange={(event) => handleFromChange(event.target.value)}
                required
                disabled={isPending}
                className={selectClass}
              >
                <option value="">Pilih akun asal</option>
                {activeAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {accountOptionLabel(account)}
                  </option>
                ))}
              </select>
              {fieldError('from_account_id')}
            </div>
            <div className="space-y-2">
              <Label htmlFor="transfer-to" className={labelClass}>
                Ke Akun
              </Label>
              <select
                id="transfer-to"
                value={toAccountId}
                onChange={(event) => setToAccountId(event.target.value)}
                required
                disabled={isPending || !fromAccountId}
                aria-describedby="transfer-currency-hint"
                className={selectClass}
              >
                <option value="">Pilih akun tujuan</option>
                {destinationAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {accountOptionLabel(account)}
                  </option>
                ))}
              </select>
              <p id="transfer-currency-hint" className="text-[11px] text-muted-foreground">
                Hanya akun aktif bermata uang sama dengan akun asal.
              </p>
              {fieldError('to_account_id')}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="transfer-amount" className={labelClass}>
                Nominal{fromAccount ? ` (${fromAccount.currency})` : ''}
              </Label>
              <MoneyInput
                id="transfer-amount"
                value={amount}
                onValueChange={setAmount}
                onErrorChange={setAmountInvalid}
                currency={fromAccount?.currency ?? ''}
                disabled={isPending}
              />
              {fieldError('amount')}
            </div>
            <div className="space-y-2">
              <Label htmlFor="transfer-fee" className={labelClass}>
                Biaya Transfer{fromAccount ? ` (${fromAccount.currency})` : ''} (opsional)
              </Label>
              <MoneyInput
                id="transfer-fee"
                value={fee}
                onValueChange={setFee}
                onErrorChange={setFeeInvalid}
                currency={fromAccount?.currency ?? ''}
                disabled={isPending}
              />
              {fieldError('fee')}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="transfer-date" className={labelClass}>
                Tanggal &amp; Waktu
              </Label>
              <Input
                id="transfer-date"
                name="date"
                type="datetime-local"
                required
                disabled={isPending}
                defaultValue={toLocalInputValue(initialData?.date)}
                className="h-11 rounded-lg font-mono"
              />
              {fieldError('date')}
            </div>
            <div className="space-y-2">
              <Label htmlFor="transfer-description" className={labelClass}>
                Deskripsi (opsional)
              </Label>
              <Input
                id="transfer-description"
                name="description"
                type="text"
                maxLength={500}
                disabled={isPending}
                defaultValue={initialData?.description ?? ''}
                placeholder="e.g. Pindah ke dompet utama"
                className="h-11 rounded-lg"
              />
              {fieldError('description')}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={isPending || activeAccounts.length < 2 || amountInvalid || feeInvalid}
              className="bg-indigo-600 hover:bg-indigo-700"
            >
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {initialData ? 'Simpan Transfer' : 'Catat Transfer'}
            </Button>
            {initialData && (
              <Button
                type="button"
                variant="outline"
                onClick={onDelete}
                disabled={isPending}
                className="text-rose-700 dark:text-rose-400 border-rose-200 hover:bg-rose-50"
              >
                <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                Hapus Transfer
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
