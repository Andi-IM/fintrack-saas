import type { Account } from '@/lib/repositories/types'

/**
 * Pure account suggestion for a scanned bank statement.
 *
 * Matches active bank accounts by institution (normalized, so
 * "Bank JAGO - Kantong Utama" resolves to institution "Bank Jago" plus the
 * full display label), then narrows by last4 and currency when OCR found
 * them. A suggestion is only returned when exactly one account remains;
 * ambiguous matches return null with the reason instead of guessing.
 */

export interface StatementIdentity {
  bank?: string | null
  accountLast4?: string | null
  currency?: string | null
}

export interface AccountSuggestion {
  suggested: Account | null
  reason: string
}

// Canonical institution key -> display name, for the banks the OCR parsers
// emit plus their long-form names.
const INSTITUTION_ALIASES: Record<string, string> = {
  bni: 'bni',
  'bank negara indonesia': 'bni',
  bsi: 'bsi',
  'bank syariah indonesia': 'bsi',
  bca: 'bca',
  'bank central asia': 'bca',
  bri: 'bri',
  'bank rakyat indonesia': 'bri',
  jago: 'jago',
  'bank jago': 'jago',
  seabank: 'seabank',
  'sea bank': 'seabank',
  mandiri: 'mandiri',
  'bank mandiri': 'mandiri',
}

const INSTITUTION_DISPLAY: Record<string, string> = {
  bni: 'BNI',
  bsi: 'BSI',
  bca: 'BCA',
  bri: 'BRI',
  jago: 'Bank Jago',
  seabank: 'SeaBank',
  mandiri: 'Bank Mandiri',
}

function normalize(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function institutionKey(value: string | null | undefined): string {
  const normalized = normalize(value).replace(/^(pt|tbk)\s+|\s+(pt|tbk)$/g, '')
  return INSTITUTION_ALIASES[normalized] ?? normalized
}

/** Split a statement bank label into institution + full display label. */
export function splitBankLabel(bank: string | null | undefined): {
  institution: string
  display: string
} {
  const display = (bank ?? '').trim()
  const institutionPart = display.split(/\s+[-–—]\s+/)[0]?.trim() ?? ''
  const canonical = INSTITUTION_DISPLAY[institutionKey(institutionPart)]
  const institution =
    canonical ??
    institutionPart
      .toLowerCase()
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
  return { institution, display }
}

function matchesInstitution(account: Account, bankLabel: string): boolean {
  const wanted = institutionKey(splitBankLabel(bankLabel).institution)
  if (!wanted) return false
  if (institutionKey(account.institution_name) === wanted) return true
  // Legacy accounts may carry the institution only inside the display name
  // ("Bank JAGO - Kantong Utama" with no institution_name recorded).
  return institutionKey(splitBankLabel(account.display_name).institution) === wanted
}

export function suggestAccount(
  identity: StatementIdentity,
  accounts: Account[]
): AccountSuggestion {
  const bankLabel = identity.bank?.trim()
  if (!bankLabel) {
    return { suggested: null, reason: 'Nama bank hasil OCR kosong, pilih akun secara manual.' }
  }

  const bankAccounts = accounts.filter(
    (account) => account.type === 'bank' && account.status === 'active'
  )

  // An exact display-name match ("Bank JAGO - Kantong Utama") is stronger
  // than institution alone when several pockets share one institution.
  const exactDisplay = bankAccounts.filter(
    (account) => normalize(account.display_name) === normalize(bankLabel)
  )
  let pool = exactDisplay.length > 0
    ? exactDisplay
    : bankAccounts.filter((account) => matchesInstitution(account, bankLabel))

  const { institution } = splitBankLabel(bankLabel)
  if (pool.length === 0) {
    return {
      suggested: null,
      reason: `Tidak ada akun bank aktif untuk ${institution}. Buat akun baru atau pilih manual.`,
    }
  }

  const matchedBy: string[] = [
    exactDisplay.length > 0 ? `nama akun "${bankLabel}"` : `institusi ${institution}`,
  ]

  const last4 = identity.accountLast4?.trim()
  if (last4) {
    const exact = pool.filter((account) => account.account_last4 === last4)
    if (exact.length > 0) {
      pool = exact
      matchedBy.push(`4 digit terakhir ${last4}`)
    } else {
      // Accounts whose recorded last4 contradicts OCR are out; accounts
      // with no recorded last4 remain possible but unproven.
      pool = pool.filter((account) => !account.account_last4)
      if (pool.length === 0) {
        return {
          suggested: null,
          reason: `Akun ${institution} yang ada tidak cocok dengan 4 digit terakhir ${last4} dari statement.`,
        }
      }
    }
  }

  const currency = identity.currency?.trim().toUpperCase()
  if (currency) {
    pool = pool.filter((account) => account.currency.toUpperCase() === currency)
    if (pool.length === 0) {
      return {
        suggested: null,
        reason: `Tidak ada akun ${institution} bermata uang ${currency}.`,
      }
    }
    matchedBy.push(`mata uang ${currency}`)
  }

  if (pool.length > 1) {
    return {
      suggested: null,
      reason: `${pool.length} akun ${institution} cocok dan tidak ada pembeda yang cukup. Pilih akun secara manual.`,
    }
  }

  return {
    suggested: pool[0],
    reason: `Cocok berdasarkan ${matchedBy.join(', ')}.`,
  }
}
