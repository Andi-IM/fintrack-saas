import { useState } from 'react'
import { AlertCircle, CheckCircle2, RefreshCw, Trash2 } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { MoneyInput, canonicalToNumber } from '@/components/ui/money-input'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { useSubmitScannedData } from '@/features/receipts/hooks/use-submit-scanned-data'
import { useBankStatementRescan } from '@/features/receipts/hooks/use-bank-statement-rescan'
import { isBankTransaction } from '../utils/scan-mapper'
import { cn } from '@/lib/utils'
import { formatDateForInput } from '@/lib/utils/date'
import { Account } from '@/lib/repositories/types'
import { AccountSelect } from '@/features/accounts/components/AccountSelect'
import { insertAccount } from '@/features/accounts/actions/accounts'
import { splitBankLabel, suggestAccount } from '../utils/account-suggestion'

// Money stays exact and blank stays null, never coerced to zero: balances
// default on the server, transaction amounts block save while blank.
function toMoneyValue(amount: number | undefined): string {
  return amount == null ? '' : String(amount)
}

function toMoneyNumber(canonical: string): number | null {
  return canonical === '' ? null : canonicalToNumber(canonical)
}

export function BankStatementReviewForm({ accounts = [] }: { accounts?: Account[] }) {
  const {
    scanResult,
    errorMessage,
    updateScanResultItem,
    deleteScanResultItem,
    updateScanResultField,
    resetScan,
  } = useScanStore()

  const { handleSaveScannedItems, saving, saveError } = useSubmitScannedData('BankStatement')
  const { handleReparseBankStatement, isRescanning, canReparseBankStatement } = useBankStatementRescan()

  // Accounts created inline during this review, merged into the prop list so
  // the new account is selectable (and selected) without a page reload.
  const [createdAccounts, setCreatedAccounts] = useState<Account[]>([])
  const [showCreateAccount, setShowCreateAccount] = useState(false)
  const [isCreatingAccount, setIsCreatingAccount] = useState(false)
  const [createAccountError, setCreateAccountError] = useState<string | null>(null)
  const [balanceInvalid, setBalanceInvalid] = useState({ openingBalance: false, closingBalance: false })
  const [itemAmountInvalid, setItemAmountInvalid] = useState<Record<number, boolean>>({})
  const hasItemAmountError = Object.values(itemAmountInvalid).some(Boolean)

  // Keeps the per-row error keyed to the right row after a delete shifts indexes.
  const removeItemAmountError = (index: number) =>
    setItemAmountInvalid((prev) => {
      const next: Record<number, boolean> = {}
      for (const [key, hasError] of Object.entries(prev)) {
        const rowIndex = Number(key)
        if (rowIndex === index) continue
        next[rowIndex > index ? rowIndex - 1 : rowIndex] = hasError
      }
      return next
    })
  type AccountDraft = {
    institution?: string
    displayName?: string
    last4?: string
    currency?: string
  }
  const [draftState, setDraftState] = useState<{ key: string; values: AccountDraft }>({
    key: '',
    values: {},
  })

  // A re-scan can change the OCR identity; keying the draft to it keeps
  // stale values from leaking into the next account creation.
  const identityKey = `${scanResult?.bank ?? ''}|${scanResult?.accountLast4 ?? ''}|${scanResult?.currency ?? ''}`
  const draft = draftState.key === identityKey ? draftState.values : {}
  const setDraft = (update: (prev: AccountDraft) => AccountDraft) =>
    setDraftState((prev) => ({
      key: identityKey,
      values: update(prev.key === identityKey ? prev.values : {}),
    }))

  if (!scanResult) return null

  const allAccounts = [
    ...accounts,
    ...createdAccounts.filter((created) => !accounts.some((account) => account.id === created.id)),
  ]
  const suggestion = suggestAccount(scanResult, allAccounts)
  const selectedAccountId = scanResult.accountId ?? null

  const bankLabel = splitBankLabel(scanResult.bank)
  const draftInstitution = draft.institution ?? bankLabel.institution
  const draftDisplayName = draft.displayName ?? bankLabel.display
  const draftLast4 = draft.last4 ?? scanResult.accountLast4 ?? ''
  const draftCurrency = draft.currency ?? scanResult.currency ?? 'IDR'

  const selectAccount = (account: Account) => {
    updateScanResultField('accountId', account.id)
    updateScanResultField('bank', account.display_name)
  }

  // Account creation is always an explicit user action here; a scan never
  // creates an account on its own.
  const handleCreateAccount = async () => {
    const institution = draftInstitution.trim()
    const displayName = draftDisplayName.trim()
    const last4 = draftLast4.trim()
    if (!institution || !displayName) {
      setCreateAccountError('Institusi dan nama akun wajib diisi.')
      return
    }
    if (last4 && !/^\d{4}$/.test(last4)) {
      setCreateAccountError('Isi hanya 4 digit terakhir nomor rekening, atau kosongkan.')
      return
    }
    setIsCreatingAccount(true)
    setCreateAccountError(null)
    try {
      const result = await insertAccount({
        type: 'bank',
        institution_name: institution,
        display_name: displayName,
        account_last4: last4 || null,
        currency: draftCurrency,
      })
      if (!result.success || !result.data) {
        setCreateAccountError(result.success ? 'Gagal membuat akun.' : result.error)
        return
      }
      setCreatedAccounts((prev) => [...prev, result.data as Account])
      setShowCreateAccount(false)
      selectAccount(result.data as Account)
    } catch {
      setCreateAccountError('Gagal membuat akun. Coba lagi.')
    } finally {
      setIsCreatingAccount(false)
    }
  }

  return (
    <div className="bg-card text-card-foreground border border-border rounded-xl p-0 overflow-hidden shadow-sm">
      <div className="bg-emerald-500/10 px-4 py-3 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 text-emerald-500" />
          <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">Extraction Successful - Review & Edit</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 border-emerald-500/30 bg-card text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10"
          onClick={handleReparseBankStatement}
          disabled={!canReparseBankStatement || isRescanning}
        >
          <RefreshCw className={cn('w-3.5 h-3.5 mr-1.5', isRescanning && 'animate-spin')} />
          {isRescanning ? 'Re-scanning' : 'Re-scan AI'}
        </Button>
      </div>
      <div className="p-4 space-y-4">
        {errorMessage && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            <AccountSelect
              id="statement-account"
              label="Akun Bank"
              accounts={allAccounts}
              value={scanResult.accountId}
              disabled={isRescanning}
              onChange={(account) => {
                updateScanResultField('accountId', account?.id ?? null)
                if (account) updateScanResultField('bank', account.display_name)
              }}
            />
            <p className="text-[11px] text-muted-foreground mt-1">Pilih rekening tujuan statement. Nama bank di bawah menjadi snapshot legacy.</p>
            {(scanResult.accountLast4 || scanResult.currency) && (
              <p className="text-[11px] text-muted-foreground mt-1">
                Terbaca dari statement:
                {scanResult.accountLast4 ? ` rekening •••• ${scanResult.accountLast4}` : ''}
                {scanResult.currency ? ` · mata uang ${scanResult.currency}` : ''}
              </p>
            )}
          </div>

          {suggestion.suggested && selectedAccountId !== suggestion.suggested.id && (
            <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2">
              <p className="text-xs text-indigo-900 dark:text-indigo-200">
                Saran akun: <strong>{suggestion.suggested.display_name}</strong>
                {suggestion.suggested.account_last4 ? ` •••• ${suggestion.suggested.account_last4}` : ''}
                {' — '}{suggestion.reason}
              </p>
              <Button
                type="button"
                size="sm"
                className="h-8 bg-indigo-600 hover:bg-indigo-700 text-white"
                onClick={() => selectAccount(suggestion.suggested as Account)}
                disabled={isRescanning}
              >
                Pakai akun ini
              </Button>
            </div>
          )}

          {!suggestion.suggested && !selectedAccountId && (
            <div className="col-span-2 rounded-lg border border-border bg-muted/50 px-3 py-2 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">{suggestion.reason}</p>
                {!showCreateAccount && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8"
                    onClick={() => setShowCreateAccount(true)}
                    disabled={isRescanning}
                  >
                    Buat akun bank baru
                  </Button>
                )}
              </div>
              {showCreateAccount && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="new-account-institution" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Institusi</label>
                      <Input
                        id="new-account-institution"
                        value={draftInstitution}
                        onChange={(e) => setDraft((prev) => ({ ...prev, institution: e.target.value }))}
                        className="h-8 text-xs font-bold"
                        disabled={isCreatingAccount || isRescanning}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="new-account-display-name" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Nama Akun</label>
                      <Input
                        id="new-account-display-name"
                        value={draftDisplayName}
                        onChange={(e) => setDraft((prev) => ({ ...prev, displayName: e.target.value }))}
                        className="h-8 text-xs font-bold"
                        disabled={isCreatingAccount || isRescanning}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="new-account-last4" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">4 Digit Terakhir</label>
                      <Input
                        id="new-account-last4"
                        value={draftLast4}
                        onChange={(e) => setDraft((prev) => ({ ...prev, last4: e.target.value.replace(/\D/g, '').slice(0, 4) }))}
                        className="h-8 text-xs font-bold font-mono"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={4}
                        pattern="[0-9]{4}"
                        placeholder="1234"
                        disabled={isCreatingAccount || isRescanning}
                      />
                    </div>
                    <div>
                      <label htmlFor="new-account-currency" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Mata Uang</label>
                      <select
                        id="new-account-currency"
                        aria-label="Mata Uang Akun Baru"
                        value={draftCurrency}
                        onChange={(e) => setDraft((prev) => ({ ...prev, currency: e.target.value }))}
                        className="h-8 w-full text-xs font-bold rounded-md border border-input bg-background text-foreground px-2 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                        disabled={isCreatingAccount || isRescanning}
                      >
                        <option value="IDR">IDR</option>
                        <option value="USD">USD</option>
                        {draftCurrency !== 'IDR' && draftCurrency !== 'USD' && (
                          <option value={draftCurrency}>{draftCurrency}</option>
                        )}
                      </select>
                    </div>
                  </div>
                  {createAccountError && (
                    <p role="alert" className="text-xs font-medium text-rose-700">{createAccountError}</p>
                  )}
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 bg-emerald-700 hover:bg-emerald-800 text-white"
                      onClick={handleCreateAccount}
                      disabled={isCreatingAccount || isRescanning}
                    >
                      {isCreatingAccount ? 'Membuat akun…' : 'Buat akun & pakai'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8"
                      onClick={() => setShowCreateAccount(false)}
                      disabled={isCreatingAccount}
                    >
                      Batal
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
          <div>
            <label htmlFor="bank-name" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Bank Name</label>
            <Input
              id="bank-name"
              aria-label="Bank Name"
              value={scanResult.bank || ''}
              onChange={(e) => updateScanResultField('bank', e.target.value)}
              className="h-8 text-xs font-bold"
              disabled={isRescanning}
            />
          </div>
          <div>
            <label htmlFor="statement-period" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1 text-right">Period</label>
            <Input
              id="statement-period"
              aria-label="Period"
              value={scanResult.statementPeriod || ''}
              onChange={(e) => updateScanResultField('statementPeriod', e.target.value)}
              className="h-8 text-xs font-bold text-right"
              disabled={isRescanning}
            />
          </div>
          <div>
            <label htmlFor="opening-balance" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Saldo Awal</label>
              <MoneyInput
              id="opening-balance"
              value={toMoneyValue(scanResult.openingBalance)}
              onValueChange={(value) => updateScanResultField('openingBalance', toMoneyNumber(value))}
              onErrorChange={(hasError) => setBalanceInvalid((prev) => ({ ...prev, openingBalance: hasError }))}
              allowNegative
              disabled={isRescanning}
            />
          </div>
          <div>
            <label htmlFor="closing-balance" className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1 text-right">Saldo Akhir</label>
            <MoneyInput
              id="closing-balance"
              value={toMoneyValue(scanResult.closingBalance)}
              onValueChange={(value) => updateScanResultField('closingBalance', toMoneyNumber(value))}
              onErrorChange={(hasError) => setBalanceInvalid((prev) => ({ ...prev, closingBalance: hasError }))}
              allowNegative
              disabled={isRescanning}
            />
          </div>
        </div>

        <div className="bg-muted/50 rounded-lg p-2 space-y-2 border border-border max-h-[220px] overflow-y-auto shadow-inner">
          {(scanResult.items || []).map((item, i) => isBankTransaction(item) && (
            <div key={i} className="bg-card text-card-foreground p-2 rounded border border-border shadow-sm space-y-2 transition-all hover:border-primary/40">
              <div className="flex gap-2 items-center">
                <Input
                  aria-label={`Nama transaksi bank ${i + 1}`}
                  value={item.name}
                  onChange={(e) => updateScanResultItem(i, 'name', e.target.value)}
                  className="h-7 text-[11px] font-bold flex-1"
                  disabled={isRescanning}
                />
                <select
                  aria-label="Transaction Type"
                  value={item.type}
                  onChange={(e) => updateScanResultItem(i, 'type', e.target.value)}
                  className={cn("h-7 w-20 text-[10px] font-bold rounded-md border border-input bg-background text-foreground px-1 focus:outline-none focus:ring-1 focus:ring-indigo-500", item.type === 'income' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400')}
                  disabled={isRescanning}
                >
                  <option value="income">INCOME</option>
                  <option value="expense">EXPENSE</option>
                </select>
              </div>
              <div className="flex gap-2 items-center">
                <Input
                  aria-label={`Tanggal transaksi bank ${i + 1}`}
                  type="datetime-local"
                  value={item.date ? formatDateForInput(item.date) : ''}
                  onChange={(e) => updateScanResultItem(i, 'date', e.target.value ? new Date(e.target.value).toISOString() : '')}
                  className="h-7 text-[10px] flex-1"
                  disabled={isRescanning}
                />
                <label htmlFor={`bank-item-amount-${i}`} className="sr-only">Nominal transaksi bank {i + 1}</label>
                <MoneyInput
                  id={`bank-item-amount-${i}`}
                  value={toMoneyValue(item.amount)}
                  onValueChange={(value) => updateScanResultItem(i, 'amount', toMoneyNumber(value))}
                  error={item.amount === 0 ? 'Nominal harus lebih dari 0.' : undefined}
                  onErrorChange={(hasError) => setItemAmountInvalid((prev) => ({ ...prev, [i]: hasError }))}
                  className="w-32"
                  disabled={isRescanning}
                />
                <button
                  onClick={() => {
                    removeItemAmountError(i)
                    deleteScanResultItem(i)
                  }}
                  className="p-1.5 text-muted-foreground hover:text-rose-500 hover:bg-rose-500/100/10 rounded transition-colors"
                  aria-label="Hapus transaksi ini"
                  disabled={isRescanning}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {saveError && (
          <p role="alert" className="text-xs font-medium text-rose-700">
            {saveError}
          </p>
        )}

        <div className="pt-2 flex gap-3">
          <Button variant="outline" className="flex-1 font-bold h-11 shadow-sm" onClick={resetScan} disabled={isRescanning || saving}>
            Discard
          </Button>
          <Button
            className="flex-1 bg-emerald-700 hover:bg-emerald-800 text-white font-bold h-11 shadow-md shadow-emerald-100"
            onClick={handleSaveScannedItems}
            disabled={
              isRescanning ||
              saving ||
              !selectedAccountId ||
              balanceInvalid.openingBalance ||
              balanceInvalid.closingBalance ||
              hasItemAmountError ||
              (scanResult.items ?? []).some((item) => isBankTransaction(item) && !((item.amount ?? 0) > 0))
            }
            aria-busy={saving}
          >
            {saving ? 'Saving…' : 'Confirm & Save'}
          </Button>
        </div>
        {!selectedAccountId && (
          <p className="text-xs font-medium text-amber-800">
            Pilih akun bank yang sudah ada atau buat akun baru dulu — statement tidak dapat disimpan tanpa akun.
          </p>
        )}
      </div>
    </div>
  )
}
