import type { PaymentPortion, RawRow } from '@/features/wallet-import/types'

export interface GopayIndexRow {
  idx: string
  rowNo: number
  fileName: string | null
  title: string
  nominal: number
  dateText: string | null
  timeText: string | null
  externalId: string | null
  orderId: string | null
  total: number | null
  coarseMethod: string | null
}

export interface ParsedPaymentMethod {
  raw: string | null
  cancelled: boolean
  flaggedReview: boolean
  instruction: 'method' | 'destination' | null
  method: string | null
  isCoins: boolean
  isSplit: boolean
  portions: PaymentPortion[]
  splitUnknown: boolean
}

const MONTHS: Record<string, number> = {
  jan: 1,
  januari: 1,
  feb: 2,
  februari: 2,
  mar: 3,
  maret: 3,
  apr: 4,
  april: 4,
  mei: 5,
  may: 5,
  jun: 6,
  juni: 6,
  jul: 7,
  juli: 7,
  agu: 8,
  agt: 8,
  ags: 8,
  agustus: 8,
  aug: 8,
  sep: 9,
  sept: 9,
  september: 9,
  okt: 10,
  oct: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  des: 12,
  dec: 12,
  desember: 12,
}

/** Parses Indonesian Rupiah/number text such as `-Rp101.500`, `Rp10.000` or `55.979`. */
export function parseRupiah(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  let text = String(value).trim()
  if (!text) return null

  const negative = /^-/.test(text) || /^rp\s*-/i.test(text)
  text = text.replace(/rp/gi, '').replace(/\s+/g, '').replace(/^[+-]/, '')

  if (text.includes('.') && text.includes(',')) {
    text = text.replace(/\./g, '').replace(',', '.')
  } else if (text.includes(',')) {
    text = /,\d{1,2}$/.test(text) ? text.replace(',', '.') : text.replace(/,/g, '')
  } else if (text.includes('.')) {
    if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
      text = text.replace(/\./g, '')
    }
  }

  if (!/^\d+(\.\d+)?$/.test(text)) return null
  const amount = Number(text)
  if (!Number.isFinite(amount)) return null
  return negative ? -amount : amount
}

/** Parses `22 Jul 2023` + `0:48` as Asia/Jakarta (UTC+7) into an ISO instant. */
export function parseJakartaDateTime(
  dateText: string | null | undefined,
  timeText: string | null | undefined
): string | null {
  const dateRaw = (dateText ?? '').trim()
  const timeRaw = (timeText ?? '').trim()
  if (!dateRaw || !timeRaw) return null

  const dateMatch = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(dateRaw)
  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(timeRaw)
  if (!dateMatch || !timeMatch) return null

  const day = Number(dateMatch[1])
  const month = MONTHS[dateMatch[2].toLowerCase()]
  const year = Number(dateMatch[3])
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])
  const second = timeMatch[3] ? Number(timeMatch[3]) : 0
  if (!month || hour > 23 || minute > 59 || second > 59) return null

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > daysInMonth) return null

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - 7 * 60 * 60 * 1000
  return new Date(utcMs).toISOString()
}

function cleanMethodName(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s*\(\s*(?:status\s*:?\s*)?perlu-tinjau\s*\)\s*$/i, '')
    .trim()
}

function parseRupiahPortion(text: string): PaymentPortion {
  const trimmed = text.trim()
  const parenthesized = /^(.+?)\s*\(\s*(?:rp\s*)?([\d.,]+)\s*\)$/i.exec(trimmed)
  if (parenthesized) {
    return {
      method: cleanMethodName(parenthesized[1]),
      amount: parseRupiah(parenthesized[2]) ?? 0,
    }
  }
  const trailing = /^(.+?)\s+(?:rp\s*)?([\d.,]+)$/i.exec(trimmed)
  if (trailing && /\brp\b|rp\s*\d/i.test(trimmed)) {
    return {
      method: cleanMethodName(trailing[1]),
      amount: parseRupiah(trailing[2]) ?? 0,
    }
  }
  const rpOnly = /^(.+?)\s+rp\s*([\d.,]+)$/i.exec(trimmed)
  if (rpOnly) {
    return {
      method: cleanMethodName(rpOnly[1]),
      amount: parseRupiah(rpOnly[2]) ?? 0,
    }
  }
  return { method: cleanMethodName(trimmed), amount: 0 }
}

function parseSplitMethod(rest: string): { portions: PaymentPortion[]; splitUnknown: boolean } {
  let portions: PaymentPortion[] = []

  // Form: `Tabungan by Jago + GoPay Coins (Rp9.631 + 10)`
  const rupiahPlusCoins = /^(.+?)\s*\+\s*GoPay\s+Coins\s*\(\s*Rp\s*([\d.,]+)\s*\+\s*([\d.,]+)\s*\)$/i.exec(rest)
  if (rupiahPlusCoins) {
    portions = [
      {
        method: cleanMethodName(rupiahPlusCoins[1]),
        amount: parseRupiah(rupiahPlusCoins[2]) ?? 0,
      },
      { method: 'GoPay Coins', amount: parseRupiah(rupiahPlusCoins[3]) ?? 0 },
    ]
  } else {
    // Forms: `GoPay Coins (50) + Jago (Rp30.950)` and `GoPay Coins 2 + GoPay Saldo Rp19.998`
    const coinsFirst = /^GoPay\s+Coins(?:\s*\(\s*([\d.,]+)\s*\)|\s+([\d.,]+))?\s*\+\s*(.+)$/i.exec(rest)
    if (coinsFirst) {
      const coinRaw = coinsFirst[1] ?? coinsFirst[2] ?? null
      const coinAmount = coinRaw ? parseRupiah(coinRaw) ?? 0 : 0
      const rupiahPortion = parseRupiahPortion(coinsFirst[3])
      portions = [{ method: 'GoPay Coins', amount: coinAmount }, rupiahPortion]
    } else {
      // Form: `GoPay Coins + GoPay Saldo` (no portions exposed)
      const sides = rest.split(/\s*\+\s*/)
      portions = sides.map((side) => {
        const clean = cleanMethodName(side)
        if (/^GoPay\s+Coins$/i.test(clean)) {
          return { method: 'GoPay Coins', amount: 0 }
        }
        return parseRupiahPortion(side)
      })
    }
  }

  const splitUnknown =
    portions.length < 2 ||
    portions.some((portion) => !(portion.amount > 0))

  return { portions, splitUnknown }
}

export function parsePaymentMethod(rawMethod: string | null | undefined): ParsedPaymentMethod {
  const raw = rawMethod === null || rawMethod === undefined ? null : String(rawMethod).trim()
  const empty: ParsedPaymentMethod = {
    raw,
    cancelled: false,
    flaggedReview: false,
    instruction: null,
    method: null,
    isCoins: false,
    isSplit: false,
    portions: [],
    splitUnknown: false,
  }
  if (!raw) return empty

  const cancelled = /dibatalkan|di-refund/i.test(raw)
  const flaggedReview = /perlu-tinjau/i.test(raw)

  let body = raw
    .replace(/\s*\(\s*[^()]*?(?:dibatalkan|di-refund)[^()]*?\)\s*$/i, '')
    .replace(/\s*\(\s*perlu-tinjau\s*\)\s*$/i, '')
    .trim()

  let instruction: 'method' | 'destination' | null = null
  const methodPrefix = /^metode\s+pembayaran\s*:\s*/i.exec(body)
  const destinationPrefix = /^ditambahkan\s+ke\s*:\s*/i.exec(body)
  if (methodPrefix) {
    instruction = 'method'
    body = body.slice(methodPrefix[0].length).trim()
  } else if (destinationPrefix) {
    instruction = 'destination'
    body = body.slice(destinationPrefix[0].length).trim()
  } else if (/^heuristik\s*:/i.test(body)) {
    return {
      ...empty,
      cancelled,
      flaggedReview,
    }
  }

  // Drop a remaining trailing status wrapper, e.g. `(Status: ...)`, but keep
  // amount wrappers such as `(Rp19.998)` or `(2)` for the split parsers.
  body = body
    .replace(
      /\s*\(\s*(?:status\b[^()]*|(?:dibatalkan|di-refund|perlu-tinjau)\b[^()]*)\s*\)\s*$/i,
      ''
    )
    .trim()

  if (!body) return { ...empty, cancelled, flaggedReview, instruction }

  if (/\+/.test(body) && /coins/i.test(body)) {
    const { portions, splitUnknown } = parseSplitMethod(body)
    return {
      raw,
      cancelled,
      flaggedReview,
      instruction,
      method: null,
      isCoins: false,
      isSplit: true,
      portions,
      splitUnknown,
    }
  }

  const clean = cleanMethodName(body)
  if (/^gopay\s+coins$/i.test(clean)) {
    return {
      raw,
      cancelled,
      flaggedReview,
      instruction,
      method: 'GoPay Coins',
      isCoins: true,
      isSplit: false,
      portions: [],
      splitUnknown: false,
    }
  }

  return {
    raw,
    cancelled,
    flaggedReview,
    instruction,
    method: clean,
    isCoins: false,
    isSplit: false,
    portions: [],
    splitUnknown: false,
  }
}

export function parseGopayIndexTsv(text: string): GopayIndexRow[] {
  const lines = text.split(/\r?\n/)
  const rows: GopayIndexRow[] = []
  let first = true
  for (const line of lines) {
    if (!line.trim()) continue
    const cells = line.split('\t')
    if (first) {
      first = false
      if (cells[0]?.trim().toLowerCase() === 'idx' || cells.includes('judul')) continue
    }
    // Trailing padding keeps short rows safe.
    const [
      idxRaw = '',
      file = '',
      judul = '',
      nominal = '',
      tanggal = '',
      waktu = '',
      idTransaksi = '',
      orderId = '',
      total = '',
      jenis = '',
    ] = cells
    const idx = idxRaw.trim()
    if (!idx && !judul.trim()) continue
    const numericIdx = Number(idx.replace(/\D/g, ''))
    rows.push({
      idx,
      rowNo: Number.isFinite(numericIdx) && numericIdx > 0 ? numericIdx : rows.length + 1,
      fileName: file.trim() || null,
      title: judul.trim(),
      nominal: parseRupiah(nominal) ?? 0,
      dateText: tanggal.trim() || null,
      timeText: waktu.trim() || null,
      externalId: idTransaksi.trim() || null,
      orderId: orderId.trim() || null,
      total: parseRupiah(total),
      coarseMethod: jenis.trim() || null,
    })
  }
  return rows
}

export function parseGopayMethodTsv(text: string): Map<string, string> {
  const methods = new Map<string, string>()
  const lines = text.split(/\r?\n/)
  let first = true
  for (const line of lines) {
    if (!line.trim()) continue
    const cells = line.split('\t')
    if (first) {
      first = false
      if (cells[0]?.trim().toLowerCase() === 'idx' || cells[1]?.trim().toLowerCase() === 'bukti') {
        continue
      }
    }
    const idx = cells[0]?.trim()
    if (!idx) continue
    const raw = cells.slice(1).join('\t').trim()
    methods.set(idx, raw)
  }
  return methods
}

export function mergeGopayRows(
  indexRows: GopayIndexRow[],
  methods: Map<string, string>
): RawRow[] {
  return indexRows.map((row) => {
    const rawMethod = methods.get(row.idx) ?? null
    const parsed = parsePaymentMethod(rawMethod)
    return {
      rowNo: row.rowNo,
      externalId: row.externalId,
      fileName: row.fileName,
      occurredAt: parseJakartaDateTime(row.dateText, row.timeText),
      title: row.title,
      nominal: row.nominal,
      total: row.total,
      method: rawMethod,
      portions: parsed.portions,
      cancelled: parsed.cancelled,
    }
  })
}
