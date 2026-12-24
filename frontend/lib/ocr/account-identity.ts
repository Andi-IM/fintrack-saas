/**
 * Generic account-identity extraction from raw statement text.
 *
 * Only the last four digits of an account number ever leave this module:
 * the full number is matched in memory, reduced to its last 4 digits, and
 * never stored, returned, or logged. Currency is only reported when the
 * statement labels it explicitly (Currency / Mata Uang / CCY).
 */

export interface AccountIdentity {
  accountLast4: string | null
  currency: string | null
}

// Label anchored so transaction references, dates, and amounts elsewhere in
// the statement are not mistaken for the account number. The value must sit
// on the same line as its label.
const ACCOUNT_NUMBER_PATTERN =
  /(?:no\.?[^\S\n]*(?:rekening|rek\.?)|nomor[^\S\n]+rekening|account[^\S\n]*(?:number|no\.?|#)|rekening[^\S\n]*(?:no\.?|nomor)|a\/c)[^\S\n]*[:#-]?[^\S\n]*([*xX•\d][*xX•\d. -]{2,})/gi

const CURRENCY_PATTERN =
  /(?:currency|mata[^\S\n]+uang|ccy)[^\S\n]*[:-]?[^\S\n]*([^\n]{0,40})/gi

function extractAccountLast4(rawText: string): string | null {
  const last4Values = new Set<string>()
  for (const match of rawText.matchAll(ACCOUNT_NUMBER_PATTERN)) {
    const digits = match[1].replace(/\D/g, '')
    // A masked number (****1234) yields exactly 4 digits; a full number
    // yields more. Fewer than 4 digits cannot identify an account.
    if (digits.length >= 4) last4Values.add(digits.slice(-4))
  }
  // Two different account numbers on one statement (e.g. source and
  // destination) are ambiguous: do not guess which one owns the statement.
  return last4Values.size === 1 ? [...last4Values][0] : null
}

function extractCurrency(rawText: string): string | null {
  const currencies = new Set<string>()
  for (const match of rawText.matchAll(CURRENCY_PATTERN)) {
    for (const code of match[1].matchAll(/\b(IDR|USD)\b/gi)) {
      currencies.add(code[1].toUpperCase())
    }
  }
  return currencies.size === 1 ? [...currencies][0] : null
}

export function extractAccountIdentity(
  rawText: string | null | undefined
): AccountIdentity {
  if (!rawText) return { accountLast4: null, currency: null }
  return {
    accountLast4: extractAccountLast4(rawText),
    currency: extractCurrency(rawText),
  }
}
