'use client'

import { Account } from '@/lib/repositories/types'

export function AccountSelect({
  id,
  label = 'Akun',
  accounts,
  value,
  onChange,
  emptyLabel = 'Tanpa akun (legacy)',
  disabled = false,
}: {
  id: string
  label?: string
  accounts: Account[]
  value?: string | null
  onChange: (account: Account | null) => void
  emptyLabel?: string
  disabled?: boolean
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">
        {label}
      </label>
      <select
        id={id}
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => {
          const accountId = event.target.value || null
          onChange(accounts.find((account) => account.id === accountId) ?? null)
        }}
        disabled={disabled}
        className="h-8 w-full text-xs font-bold rounded-md border border-input bg-background text-foreground px-2 focus:outline-none focus:ring-1 focus:ring-indigo-500"
      >
        <option value="">{emptyLabel}</option>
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
    </div>
  )
}
