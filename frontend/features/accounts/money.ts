/** Formats an amount in its own currency; never mixes currencies into one total. */
export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency,
      maximumFractionDigits: currency === 'IDR' ? 0 : 2,
    }).format(amount)
  } catch {
    return `${currency} ${amount.toLocaleString('id-ID')}`
  }
}

/** Sums balances per currency, e.g. { IDR: 1500000, USD: 25 }. */
export function totalsByCurrency(
  entries: { currency: string; current_balance: number }[]
): [string, number][] {
  const totals = new Map<string, number>()
  for (const entry of entries) {
    totals.set(entry.currency, (totals.get(entry.currency) ?? 0) + Number(entry.current_balance))
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
}
