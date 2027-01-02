'use client'

import { FormEvent, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import Link from 'next/link'
import { Archive, ArrowRightLeft, Building2, Edit, Loader2, Plus, Smartphone, Wallet } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MoneyInput } from '@/components/ui/money-input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Account, AccountType } from '@/lib/repositories/types'
import type { AccountWithBalance } from '@/features/accounts/types'
import { formatMoney, totalsByCurrency } from '@/features/accounts/money'
import { jakartaDateTimeInputToIso, toJakartaDateTimeInput } from '@/lib/utils/date'
import { archiveAccount, insertAccount, updateAccount } from '@/features/accounts/actions/accounts'

const TYPE_LABELS: Record<AccountType, string> = {
  bank: 'Bank',
  ewallet: 'E-Wallet',
  cash: 'Tunai',
}

const TYPE_ICONS = {
  bank: Building2,
  ewallet: Smartphone,
  cash: Wallet,
}

export function AccountList({ accounts }: { accounts: AccountWithBalance[] }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [editingAccount, setEditingAccount] = useState<Account | null>(null)

  const handleArchive = (account: Account) => {
    if (!confirm(`Arsipkan akun "${account.display_name}"? Riwayat transaksi tidak akan terhapus.`)) return
    startTransition(async () => {
      const result = await archiveAccount(account.id)
      if (!result.success) {
        toast.error(result.error)
        return
      }
      toast.success('Akun diarsipkan')
      router.refresh()
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-poppins font-bold tracking-tight text-foreground">Akun</h1>
          <p className="text-muted-foreground">Rekening bank, e-wallet, dan uang tunai dalam satu daftar</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/add?mode=transfer">
              <ArrowRightLeft className="w-4 h-4 mr-2" aria-hidden="true" />
              Transfer Antar Akun
            </Link>
          </Button>
          <Button onClick={() => setIsCreateOpen(true)} className="bg-indigo-600 text-white hover:bg-indigo-700">
            <Plus className="w-4 h-4 mr-2" />
            Tambah Akun
          </Button>
        </div>
      </div>

      {accounts.length > 0 && <AccountTotals accounts={accounts} />}

      {accounts.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <Wallet className="w-12 h-12 mx-auto text-muted-foreground/50 mb-4" />
            <h2 className="text-lg font-medium mb-2">Belum ada akun</h2>
            <p className="text-muted-foreground mb-4">Buat akun bank, e-wallet, atau tunai untuk mulai melacak posisi uang Anda</p>
            <Button onClick={() => setIsCreateOpen(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Tambah Akun
            </Button>
          </CardContent>
        </Card>
      ) : (
        (Object.keys(TYPE_LABELS) as AccountType[]).map((type) => {
          const grouped = accounts.filter((account) => account.type === type)
          if (grouped.length === 0) return null
          return (
            <section key={type} className="space-y-3" aria-label={`Akun ${TYPE_LABELS[type]}`}>
              <h2 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">{TYPE_LABELS[type]}</h2>
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {grouped.map((account) => (
                  <AccountCard
                    key={account.id}
                    account={account}
                    onEdit={() => setEditingAccount(account)}
                    onArchive={() => handleArchive(account)}
                    isPending={isPending}
                  />
                ))}
              </div>
            </section>
          )
        })
      )}

      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Tambah Akun</DialogTitle>
          </DialogHeader>
          <AccountForm
            onDone={() => {
              setIsCreateOpen(false)
              router.refresh()
            }}
          />
        </DialogContent>
      </Dialog>

      {editingAccount && (
        <Dialog open={!!editingAccount} onOpenChange={(open) => !open && setEditingAccount(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Edit Akun</DialogTitle>
            </DialogHeader>
            <AccountForm
              initialData={editingAccount}
              onDone={() => {
                setEditingAccount(null)
                router.refresh()
              }}
            />
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

function formatBalanceDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

function AccountTotals({ accounts }: { accounts: AccountWithBalance[] }) {
  // Custodial / out-of-net-worth money and archived accounts never enter the
  // total, and currencies are summed separately, never added together raw.
  const totals = totalsByCurrency(
    accounts.filter((account) => account.include_in_net_worth && account.status === 'active')
  )
  if (totals.length === 0) return null
  return (
    <section aria-label="Total saldo akun" className="flex flex-wrap gap-3">
      {totals.map(([currency, total]) => (
        <div key={currency} className="rounded-xl border border-slate-200 bg-card px-4 py-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Total {currency} · masuk net worth
          </div>
          <div className="text-lg font-bold text-foreground">{formatMoney(total, currency)}</div>
        </div>
      ))}
    </section>
  )
}

function isOpeningBalanceUnset(account: Account): boolean {
  const metadata = account.metadata
  return (
    !!metadata &&
    typeof metadata === 'object' &&
    !Array.isArray(metadata) &&
    (metadata as Record<string, unknown>).opening_balance_unset === true &&
    Number(account.opening_balance) === 0
  )
}

function AccountCard({
  account,
  onEdit,
  onArchive,
  isPending,
}: {
  account: AccountWithBalance
  onEdit: () => void
  onArchive: () => void
  isPending: boolean
}) {
  const Icon = TYPE_ICONS[account.type]
  return (
    <Card className={account.status === 'closed' ? 'opacity-60' : undefined}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Icon className="w-5 h-5 text-indigo-600 shrink-0" />
            <CardTitle as="h3" className="text-base font-medium truncate">{account.display_name}</CardTitle>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button variant="ghost" size="icon" onClick={onEdit} className="h-7 w-7" aria-label={`Edit ${account.display_name}`}>
              <Edit className="w-4 h-4" />
            </Button>
            {account.status === 'active' && (
              <Button
                variant="ghost"
                size="icon"
                onClick={onArchive}
                disabled={isPending}
                className="h-7 w-7"
                aria-label={`Arsipkan ${account.display_name}`}
              >
                <Archive className="w-4 h-4" />
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pt-0 text-sm">
        <div className="text-muted-foreground">
          {[account.institution_name, account.account_last4 ? `•••• ${account.account_last4}` : null, account.currency]
            .filter(Boolean)
            .join(' · ')}
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
          <span className="rounded-full bg-slate-100 dark:bg-muted px-2 py-0.5 text-muted-foreground">{TYPE_LABELS[account.type]}</span>
          {account.ownership === 'custodial' && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-700">
              Titipan{account.owner_label ? `: ${account.owner_label}` : ''}
            </span>
          )}
          {!account.include_in_net_worth && (
            <span className="rounded-full bg-slate-100 dark:bg-muted px-2 py-0.5 text-muted-foreground">Di luar net worth</span>
          )}
          {account.is_default && <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-indigo-700">Default</span>}
          {isOpeningBalanceUnset(account) && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">Saldo awal belum diisi</span>
          )}
          {account.status === 'closed' && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-muted-foreground">Arsip</span>}
        </div>
        <div className="pt-2 border-t space-y-0.5">
          <div className="text-base font-bold text-foreground">
            {formatMoney(Number(account.current_balance), account.currency)}
          </div>
          <div className="text-xs text-muted-foreground">
            {account.balance_source === 'latest_statement'
              ? `Saldo berjalan dari statement terakhir${account.balance_as_of ? ` (per ${formatBalanceDate(account.balance_as_of)})` : ''}`
              : 'Saldo berjalan dari saldo awal + transaksi'}
          </div>
          <div className="text-xs text-muted-foreground">
            Saldo awal: {formatMoney(Number(account.opening_balance), account.currency)}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function AccountForm({ initialData, onDone }: { initialData?: Account; onDone: () => void }) {
  const [isPending, startTransition] = useTransition()
  const [serverError, setServerError] = useState<string | null>(null)
  const [type, setType] = useState<AccountType>(initialData?.type ?? 'bank')
  const [ownership, setOwnership] = useState<Account['ownership']>(initialData?.ownership ?? 'own')
  const [includeInNetWorth, setIncludeInNetWorth] = useState(
    initialData?.include_in_net_worth ?? true
  )
  const [currency, setCurrency] = useState(initialData?.currency ?? 'IDR')
  const [openingBalance, setOpeningBalance] = useState(String(initialData?.opening_balance ?? 0))
  const [openingBalanceInvalid, setOpeningBalanceInvalid] = useState(false)
  const [openingBalanceUnset, setOpeningBalanceUnset] = useState(() => {
    const metadata = initialData?.metadata
    return (
      !!metadata &&
      typeof metadata === 'object' &&
      !Array.isArray(metadata) &&
      (metadata as Record<string, unknown>).opening_balance_unset === true
    )
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setServerError(null)
    const form = new FormData(event.currentTarget)
    const openingDate = String(form.get('opening_balance_at') || '')
    const parsedOpeningDate = openingDate ? jakartaDateTimeInputToIso(openingDate) : undefined
    const payload = {
      type,
      institution_name: type === 'cash' ? null : String(form.get('institution_name') || '').trim() || null,
      display_name: String(form.get('display_name') || '').trim(),
      account_last4: String(form.get('account_last4') || '').trim() || null,
      currency: String(form.get('currency') || 'IDR').trim().toUpperCase(),
      ownership,
      owner_label: String(form.get('owner_label') || '').trim() || null,
      include_in_net_worth: includeInNetWorth,
      opening_balance: openingBalanceUnset ? 0 : Number(openingBalance || 0),
      opening_balance_at: parsedOpeningDate,
      openingBalanceUnset,
      status: initialData?.status ?? 'active',
      is_default: form.get('is_default') === 'on',
      sort_order: Number(form.get('sort_order') || 0),
    }

    startTransition(async () => {
      const result = initialData
        ? await updateAccount(initialData.id, payload)
        : await insertAccount(payload)
      if (!result.success) {
        setServerError(result.error)
        return
      }
      toast.success(initialData ? 'Akun diperbarui' : 'Akun dibuat')
      onDone()
    })
  }

  const selectClass =
    'h-11 w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring'
  const labelClass = 'text-xs font-bold text-muted-foreground uppercase tracking-wider'

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {serverError && (
        <div role="alert" className="bg-rose-50 border border-rose-200 rounded-lg p-3 text-sm text-rose-700 font-semibold">
          {serverError}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="account-type" className={labelClass}>Jenis Akun</Label>
          <select
            id="account-type"
            value={type}
            onChange={(event) => setType(event.target.value as AccountType)}
            className={selectClass}
          >
            <option value="bank">Bank</option>
            <option value="ewallet">E-Wallet</option>
            <option value="cash">Tunai</option>
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="account-currency" className={labelClass}>Mata Uang</Label>
          <Input id="account-currency" name="currency" value={currency} onChange={(event) => setCurrency(event.target.value)} maxLength={3} className="h-11 rounded-lg uppercase" />
        </div>
      </div>

      {type !== 'cash' && (
        <div className="space-y-2">
          <Label htmlFor="account-institution" className={labelClass}>Institusi</Label>
          <Input
            id="account-institution"
            name="institution_name"
            placeholder={type === 'bank' ? 'e.g. Jenius, BNI, BSI' : 'e.g. GoPay, OVO, DANA'}
            defaultValue={initialData?.institution_name ?? ''}
            required={type === 'bank'}
            className="h-11 rounded-lg"
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="account-display-name" className={labelClass}>Nama Akun</Label>
          <Input
            id="account-display-name"
            name="display_name"
            placeholder="e.g. Jenius Rupiah"
            defaultValue={initialData?.display_name ?? ''}
            required
            className="h-11 rounded-lg"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="account-last4" className={labelClass}>4 Digit Terakhir</Label>
          <Input
            id="account-last4"
            name="account_last4"
            placeholder="Opsional"
            defaultValue={initialData?.account_last4 ?? ''}
            maxLength={4}
            className="h-11 rounded-lg font-mono"
          />
          <p className="text-[11px] text-muted-foreground">Jangan masukkan nomor rekening penuh.</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="account-ownership" className={labelClass}>Kepemilikan</Label>
          <select
            id="account-ownership"
            value={ownership}
            onChange={(event) => {
              const next = event.target.value as Account['ownership']
              setOwnership(next)
              if (!initialData) setIncludeInNetWorth(next !== 'custodial')
            }}
            className={selectClass}
          >
            <option value="own">Milik sendiri</option>
            <option value="custodial">Titipan / amanah</option>
            <option value="shared">Bersama</option>
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="account-owner-label" className={labelClass}>Pemilik Dana</Label>
          <Input id="account-owner-label" name="owner_label" defaultValue={initialData?.owner_label ?? ''} className="h-11 rounded-lg" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="account-opening-balance" className={labelClass}>Saldo Awal</Label>
          <MoneyInput
            id="account-opening-balance"
            value={openingBalanceUnset ? '0' : openingBalance}
            onValueChange={setOpeningBalance}
            onErrorChange={setOpeningBalanceInvalid}
            allowNegative
            currency={currency.toUpperCase()}
            disabled={isPending || openingBalanceUnset}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="account-opening-date" className={labelClass}>Tanggal Saldo Awal</Label>
          <Input
            id="account-opening-date"
            name="opening_balance_at"
            type="datetime-local"
            defaultValue={toJakartaDateTimeInput(initialData?.opening_balance_at)}
            className="h-11 rounded-lg font-mono"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-5 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={openingBalanceUnset}
            onChange={(event) => {
              setOpeningBalanceUnset(event.target.checked)
              if (event.target.checked) setOpeningBalanceInvalid(false)
            }}
          />
          Saldo awal belum diisi (pakai saldo 0)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={includeInNetWorth}
            onChange={(event) => setIncludeInNetWorth(event.target.checked)}
          />
          Masuk net worth
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="is_default" defaultChecked={initialData?.is_default ?? false} />
          Akun default mata uang ini
        </label>
      </div>

      <input type="hidden" name="sort_order" value={initialData?.sort_order ?? 0} />

      <DialogFooter>
        <Button type="submit" disabled={isPending || (openingBalanceInvalid && !openingBalanceUnset)} className="bg-indigo-600 text-white hover:bg-indigo-700">
          {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {initialData ? 'Simpan' : 'Buat Akun'}
        </Button>
      </DialogFooter>
    </form>
  )
}
