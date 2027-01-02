import { describe, expect, it } from 'vitest'
import {
  classifyGopayRow,
  type ClassifyResult,
} from '@/lib/wallet-import/classify'
import {
  mergeGopayRows,
  parseGopayIndexTsv,
  parseGopayMethodTsv,
  parseJakartaDateTime,
  parsePaymentMethod,
  parseRupiah,
} from '@/lib/wallet-import/parse-gopay'
import { evaluateBalanceImpact } from '@/lib/wallet-import/balance-impact'
import { findMatchCandidates } from '@/lib/wallet-import/match'
import { GOPAY_HISTORY_CUTOFF_ISO } from '@/lib/wallet-import/constants'
import {
  buildGopayFixture,
  testMappings,
  TEST_ACCOUNT_IDS,
} from './fixtures'

const fixture = buildGopayFixture()
const indexRows = parseGopayIndexTsv(fixture.indexTsv)
const methods = parseGopayMethodTsv(fixture.methodTsv)
const rawRows = mergeGopayRows(indexRows, methods)
const rowByNo = new Map(rawRows.map((row) => [row.rowNo, row]))
const mappings = testMappings()

function classifyRow(rowNo: number, overrides = {}, extraMappings = [] as typeof mappings) {
  return classifyGopayRow(rowByNo.get(rowNo)!, {
    mappings: [...mappings, ...extraMappings],
    overrides,
  })
}

describe('parse-gopay', () => {
  it('parses Rupiah formats and Jakarta dates (including one-digit hours)', () => {
    expect(parseRupiah('Rp10.000')).toBe(10_000)
    expect(parseRupiah('-Rp101.500')).toBe(-101_500)
    expect(parseRupiah('55.979')).toBe(55_979)
    expect(parseRupiah('')).toBeNull()
    expect(parseRupiah('bukan angka')).toBeNull()

    expect(parseJakartaDateTime('22 Jul 2023', '19:53')).toBe('2023-07-22T12:53:00.000Z')
    expect(parseJakartaDateTime('10 Agu 2023', '0:48')).toBe('2023-08-09T17:48:00.000Z')
    expect(parseJakartaDateTime('', '12:00')).toBeNull()
    expect(parseJakartaDateTime('22 Jul 2023', '')).toBeNull()
  })

  it('merges 342 TSV rows by idx and keeps the raw method text', () => {
    expect(indexRows).toHaveLength(342)
    expect(methods.size).toBe(342)
    expect(rawRows).toHaveLength(342)
    expect(rowByNo.get(39)?.method).toBe('Metode pembayaran: GoPay Coins + GoPay Saldo')
    expect(rowByNo.get(327)?.occurredAt).toBeNull()
    expect(rowByNo.get(327)?.externalId).toBeNull()
  })

  it('detects all four cancelled spellings', () => {
    const cancelledMethods = [
      'Metode pembayaran: GoPay Saldo (Dibatalkan, di-refund)',
      'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, di-refund)',
      'Metode pembayaran: GoPay Saldo (status Dibatalkan, di-refund)',
      'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, saldo di-refund)',
    ]
    for (const method of cancelledMethods) {
      const parsed = parsePaymentMethod(method)
      expect(parsed.cancelled).toBe(true)
      expect(parsed.method).toBe('GoPay Saldo')
    }
    expect(rawRows.filter((row) => row.cancelled)).toHaveLength(11)
  })

  it('parses all four split shapes', () => {
    const forms = [
      'Metode pembayaran: GoPay Coins (50) + Jago (Rp30.950)',
      'Metode pembayaran: GoPay Coins 2 + GoPay Saldo Rp19.998',
      'Metode pembayaran: Tabungan by Jago + GoPay Coins (Rp9.631 + 10)',
      'Metode pembayaran: GoPay Coins + GoPay Saldo',
    ]
    for (const form of forms) {
      expect(parsePaymentMethod(form).isSplit).toBe(true)
    }
    const first = parsePaymentMethod(forms[0])
    expect(first.portions).toEqual([
      { method: 'GoPay Coins', amount: 50 },
      { method: 'Jago', amount: 30_950 },
    ])
    const third = parsePaymentMethod(forms[2])
    expect(third.portions).toEqual([
      { method: 'Tabungan by Jago', amount: 9_631 },
      { method: 'GoPay Coins', amount: 10 },
    ])
    expect(parsePaymentMethod(forms[3]).splitUnknown).toBe(true)
  })
})

describe('classifyGopayRow on the 342-row dataset', () => {
  const results: { rowNo: number; result: ClassifyResult }[] = rawRows.map((row) => ({
    rowNo: row.rowNo,
    result: classifyGopayRow(row, { mappings }),
  }))
  const posted = results.filter((entry) => entry.result.status === 'posted')
  const evidence = results.filter((entry) => entry.result.status === 'evidence_only')
  const review = results.filter((entry) => entry.result.status === 'needs_review')

  it('yields 328 posted, 11 evidence_only, 3 needs_review', () => {
    expect(posted).toHaveLength(328)
    expect(evidence).toHaveLength(11)
    expect(review.map((entry) => entry.rowNo).sort((a, b) => a - b)).toEqual([39, 189, 327])
    expect(review.find((entry) => entry.rowNo === 39)?.result.reasons).toEqual([
      'coins_split_unknown',
    ])
    expect(review.find((entry) => entry.rowNo === 189)?.result.reasons).toEqual([
      'flagged_review',
    ])
    expect(review.find((entry) => entry.rowNo === 327)?.result.reasons).toEqual([
      'missing_date',
    ])
  })

  it('splits posted rows into 279 Rupiah, 42 coins-only and 7 combined', () => {
    const rupiahOnly = posted.filter(
      (entry) =>
        !entry.result.unitEntry &&
        entry.result.legs.length > 0 &&
        entry.result.legs.every((leg) => leg.unit === 'IDR')
    )
    const coinOnly = posted.filter(
      (entry) =>
        entry.result.unitEntry &&
        entry.result.legs.length === 1 &&
        entry.result.legs[0].key === 'coins'
    )
    const combined = posted.filter(
      (entry) =>
        entry.result.unitEntry &&
        entry.result.legs.some((leg) => leg.key === 'coins') &&
        entry.result.legs.some((leg) => leg.unit === 'IDR')
    )
    expect(rupiahOnly).toHaveLength(279)
    expect(coinOnly).toHaveLength(42)
    expect(combined).toHaveLength(7)
  })

  it('keeps 49 coin entries: credit 738.668 and debit 742.268', () => {
    const coinEntries = posted
      .map((entry) => entry.result.unitEntry)
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    expect(coinEntries).toHaveLength(49)
    const credits = coinEntries.filter((entry) => entry.amount > 0)
    const debits = coinEntries.filter((entry) => entry.amount < 0)
    expect(credits.reduce((sum, entry) => sum + entry.amount, 0)).toBe(738_668)
    expect(debits.reduce((sum, entry) => sum + entry.amount, 0)).toBe(-742_268)
    expect(credits).toHaveLength(35)
    expect(debits).toHaveLength(14)
  })

  it('keeps the special rows exact', () => {
    const split105 = classifyRow(105).legs
    expect(split105.find((leg) => leg.key === 'spend:1')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.jago,
      amount: 30_950,
      direction: 'out',
    })
    expect(classifyRow(105).unitEntry?.amount).toBe(-50)

    const split331 = classifyRow(331).legs
    expect(split331.find((leg) => leg.key === 'spend:1')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.tabungan,
      amount: 9_631,
    })
    expect(classifyRow(331).unitEntry?.amount).toBe(-10)

    const pln = classifyRow(183)
    expect(pln.legs).toHaveLength(1)
    expect(pln.legs[0]).toMatchObject({ amount: 20_400, direction: 'out', kind: 'spend' })

    const tarik = classifyRow(261)
    expect(tarik.legs).toHaveLength(3)
    expect(tarik.legs.find((leg) => leg.key === 'transfer_out')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.gopay,
      amount: 200_000,
    })
    expect(tarik.legs.find((leg) => leg.key === 'transfer_in')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.kas,
      amount: 200_000,
    })
    expect(tarik.legs.find((leg) => leg.key === 'fee')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.gopay,
      amount: 5_000,
      subCategory: 'Biaya Transfer',
    })

    const refund = classifyRow(74)
    expect(refund.legs).toHaveLength(1)
    expect(refund.legs[0]).toMatchObject({
      key: 'refund',
      kind: 'refund',
      direction: 'in',
      amount: 605,
      accountId: TEST_ACCOUNT_IDS.gopay,
    })

    expect(classifyRow(73).legs[0]).toMatchObject({ amount: 605, kind: 'spend' })
    expect(classifyRow(75).legs[0]).toMatchObject({ amount: 605, kind: 'spend' })
    const netExpense = [73, 74, 75].reduce((sum, rowNo) => {
      const leg = classifyRow(rowNo).legs[0]
      return sum + (leg.direction === 'in' ? -leg.amount : leg.amount)
    }, 0)
    expect(netExpense).toBe(605)
  })

  it('classifies person transfers as spend/income, and own names as transfer', () => {
    const sent = rawRows.find((row) => row.title === 'Ditransfer ke Rekan B')!
    expect(classifyGopayRow(sent, { mappings }).legs[0]).toMatchObject({
      key: 'spend:1',
      kind: 'spend',
      accountId: TEST_ACCOUNT_IDS.gopay,
      amount: 10_000,
    })
    const received = rawRows.find((row) => row.title === 'Diterima dari Rekan A')!
    expect(classifyGopayRow(received, { mappings }).legs[0]).toMatchObject({
      key: 'income',
      kind: 'income',
      amount: 25_000,
    })

    const ownMappings = [
      ...mappings,
      { kind: 'topup_source' as const, key: 'rekan b', accountId: TEST_ACCOUNT_IDS.jago },
    ]
    const ownSent = classifyGopayRow(sent, { mappings: ownMappings })
    expect(ownSent.legs).toHaveLength(2)
    expect(ownSent.legs.find((leg) => leg.key === 'transfer_out')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.gopay,
    })
    expect(ownSent.legs.find((leg) => leg.key === 'transfer_in')).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.jago,
    })
  })

  it('never treats top up as income; one-sided vs two-sided source mapping', () => {
    const topup = rawRows.find((row) => row.title === 'GoPay Top Up')!
    const oneSided = classifyGopayRow(topup, { mappings })
    expect(oneSided.legs).toHaveLength(1)
    expect(oneSided.legs[0]).toMatchObject({
      key: 'transfer_in',
      kind: 'transfer',
      accountId: TEST_ACCOUNT_IDS.gopay,
      mainCategory: 'Transfer Antar Akun',
      subCategory: 'Transfer Masuk',
    })
    const viaFlip = classifyGopayRow(topup, {
      mappings,
      overrides: { viaSource: 'Flip' },
    })
    expect(viaFlip.legs).toHaveLength(1)
    expect(viaFlip.legs[0].key).toBe('transfer_in')

    const twoSided = classifyGopayRow(topup, {
      mappings,
      overrides: { viaSource: 'Jago' },
    })
    expect(twoSided.legs).toHaveLength(2)
    expect(twoSided.legs.find((leg) => leg.key === 'transfer_out')?.accountId).toBe(
      TEST_ACCOUNT_IDS.jago
    )
    expect(twoSided.legs.find((leg) => leg.key === 'transfer_in')?.accountId).toBe(
      TEST_ACCOUNT_IDS.gopay
    )
  })

  it('applies merchant category mappings and override categories', () => {
    const merchant = rawRows.find((row) => row.title === 'Merchant 73')!
    const mapped = classifyGopayRow(merchant, {
      mappings: [
        ...mappings,
        { kind: 'merchant_category', key: 'merchant 73', mainCategory: 'Keinginan (Wants)', subCategory: 'Hiburan' },
      ],
    })
    expect(mapped.legs[0]).toMatchObject({
      mainCategory: 'Keinginan (Wants)',
      subCategory: 'Hiburan',
      mainCategoryExplicit: true,
    })
    const overridden = classifyGopayRow(merchant, {
      mappings,
      overrides: { mainCategory: 'Tabungan & Investasi', subCategory: 'Darurat' },
    })
    expect(overridden.legs[0]).toMatchObject({
      mainCategory: 'Tabungan & Investasi',
      subCategory: 'Darurat',
    })
  })

  it('resolves review rows through overrides', () => {
    const split = classifyRow(39, { rupiahAmount: 100_000 })
    expect(split.status).toBe('posted')
    expect(split.legs.find((leg) => leg.unit === 'IDR')).toMatchObject({ amount: 100_000 })
    expect(split.unitEntry).toMatchObject({ amount: -1_500 })

    const flagged = classifyRow(189, { accountId: TEST_ACCOUNT_IDS.visa })
    expect(flagged.status).toBe('posted')
    expect(flagged.legs[0]).toMatchObject({
      accountId: TEST_ACCOUNT_IDS.visa,
      amount: 16_550,
      kind: 'spend',
    })

    const topup = classifyRow(327, { occurredAt: '2026-12-29T09:00:00.000Z' })
    expect(topup.status).toBe('posted')
    expect(topup.legs).toHaveLength(1)
    expect(topup.legs[0]).toMatchObject({
      key: 'transfer_in',
      kind: 'transfer',
      accountId: TEST_ACCOUNT_IDS.tabungan,
      amount: 77_000,
    })
  })

  it('cancelled rows have no legs and no unit entry', () => {
    for (const entry of evidence) {
      expect(entry.result.legs).toEqual([])
      expect(entry.result.unitEntry).toBeNull()
    }
  })
})

describe('balance-impact', () => {
  const accounts = [
    {
      id: TEST_ACCOUNT_IDS.gopay,
      name: 'GoPay Saldo',
      balanceAsOf: GOPAY_HISTORY_CUTOFF_ISO,
      currentBalance: 1_193,
    },
    {
      id: TEST_ACCOUNT_IDS.jago,
      name: 'Jago',
      balanceAsOf: GOPAY_HISTORY_CUTOFF_ISO,
      currentBalance: 0,
    },
  ]
  const historical = rawRows.find((row) => row.rowNo === 73)!
  const result = classifyGopayRow(historical, { mappings })

  it('historical entries before the opening date do not change the balance', () => {
    const balance = evaluateBalanceImpact({
      items: [{ outcome: 'post', legs: result.legs, unitEntry: null }],
      accounts,
      unitAccount: {
        id: null,
        name: 'GoPay Coins',
        openingBalanceAt: GOPAY_HISTORY_CUTOFF_ISO,
        currentBalance: 0,
      },
    })
    expect(balance.balanceImpact).toEqual([])
    expect(balance.historyBlocked).toBe(false)
  })

  it('blocks a pre-cutoff entry that affects the current balance', () => {
    const balance = evaluateBalanceImpact({
      items: [{ outcome: 'post', legs: result.legs, unitEntry: null }],
      accounts: [
        { ...accounts[0], balanceAsOf: '2024-01-01T00:00:00.000Z', currentBalance: 1_000 },
      ],
      unitAccount: null,
    })
    expect(balance.historyBlocked).toBe(true)
    expect(balance.warnings.map((warning) => warning.code)).toContain('history_changes_balance')
    expect(balance.balanceImpact[0]).toMatchObject({ delta: -605, projected: 395 })
  })

  it('warns when the projected balance is negative', () => {
    const balance = evaluateBalanceImpact({
      items: [{ outcome: 'post', legs: result.legs, unitEntry: null }],
      accounts: [
        { ...accounts[0], balanceAsOf: '2024-01-01T00:00:00.000Z', currentBalance: 100 },
      ],
      unitAccount: null,
    })
    expect(balance.warnings.map((warning) => warning.code)).toContain('negative_balance')
  })

  it('counts a 1 Jan 2027 transaction and coin entries after the cutoff', () => {
    const futureLeg = {
      key: 'spend:1',
      accountId: TEST_ACCOUNT_IDS.gopay,
      direction: 'out' as const,
      amount: 500,
      date: '2027-01-01T10:00:00.000Z',
      unit: 'IDR' as const,
    }
    const balance = evaluateBalanceImpact({
      items: [
        {
          outcome: 'post',
          legs: [futureLeg],
          unitEntry: { amount: 25, occurredAt: '2027-01-02T10:00:00.000Z' },
        },
      ],
      accounts,
      unitAccount: {
        id: 'unit-1',
        name: 'GoPay Coins',
        openingBalanceAt: GOPAY_HISTORY_CUTOFF_ISO,
        currentBalance: 0,
      },
    })
    expect(balance.historyBlocked).toBe(false)
    expect(balance.balanceImpact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: TEST_ACCOUNT_IDS.gopay, delta: -500, projected: 693 }),
        expect.objectContaining({ accountId: 'unit-1', unit: 'GOPAY_COIN', delta: 25, projected: 25 }),
      ])
    )
  })
})

describe('match candidates', () => {
  const statementRows = [
    {
      id: 'cf-1',
      account_id: TEST_ACCOUNT_IDS.jago,
      income: 0,
      expense: 30_950,
      date: '2024-08-05T05:00:00.000Z',
      description: 'Transfer',
      source_item_id: 'item-1',
    },
  ]
  it('matches same account, direction, amount and Jakarta date within one day', () => {
    const split = classifyRow(105)
    const rupiahLeg = split.legs.find((leg) => leg.key === 'spend:1')!
    const candidates = findMatchCandidates(rupiahLeg, statementRows)
    expect(candidates.map((candidate) => candidate.cashFlowId)).toEqual(['cf-1'])
    expect(
      findMatchCandidates({ ...rupiahLeg, date: '2024-08-03T05:00:00.000Z' }, statementRows)
    ).toEqual([])
    expect(findMatchCandidates({ ...split.legs.find((leg) => leg.key === 'coins')! }, statementRows)).toEqual([])
    const refund = classifyRow(74)
    expect(findMatchCandidates(refund.legs[0], statementRows)).toEqual([])
  })
})
