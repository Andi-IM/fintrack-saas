import type { FileMeta } from '@/features/wallet-import/types'

export interface FixtureRowSpec {
  idx: string
  file: string
  judul: string
  nominal: string
  tanggal: string
  waktu: string
  id_transaksi: string
  order_id: string
  total: string
  jenis: string
  method: string
}

export const TEST_ACCOUNT_IDS = {
  gopay: '11111111-1111-4111-8111-111111111111',
  jago: '22222222-2222-4222-8222-222222222222',
  tabungan: '33333333-3333-4333-8333-333333333333',
  kas: '44444444-4444-4444-8444-444444444444',
  flip: '55555555-5555-4555-8555-555555555555',
  visa: '66666666-6666-4666-8666-666666666666',
  bni: '77777777-7777-4777-8777-777777777777',
} as const

function shaFor(idx: number): string {
  return idx.toString(16).padStart(64, '0')
}

function baseRow(overrides: Partial<FixtureRowSpec> & { idx: string }): FixtureRowSpec {
  const n = Number(overrides.idx)
  const pad = String(n).padStart(3, '0')
  return {
    idx: overrides.idx,
    file: overrides.file ?? `${pad}_evidence.png`,
    judul: overrides.judul ?? `Merchant ${n}`,
    nominal: overrides.nominal ?? '-Rp1.000',
    tanggal: overrides.tanggal ?? '15 Jan 2024',
    waktu: overrides.waktu ?? '10:00',
    id_transaksi:
      overrides.id_transaksi !== undefined ? overrides.id_transaksi : `EXT${pad}`,
    order_id: overrides.order_id ?? '',
    total: overrides.total ?? 'Rp1.000',
    jenis: overrides.jenis ?? 'gopay',
    method: overrides.method ?? 'Metode pembayaran: GoPay Saldo',
  }
}

/**
 * Deterministic 342-row synthetic dataset with the same structural shapes and
 * counts as the real GoPay package, without real personal/financial data:
 * 328 posted (279 Rupiah, 42 coins-only, 7 split), 11 cancelled, 3 review.
 * Coin ledger: 49 rows, credits 738,668, debits 742,268.
 */
export function buildGopayFixture(): {
  indexTsv: string
  methodTsv: string
  files: FileMeta[]
  rows: FixtureRowSpec[]
} {
  const slots: (FixtureRowSpec | null)[] = Array.from({ length: 342 }, () => null)
  const set = (idx: number, spec: Partial<FixtureRowSpec>) => {
    slots[idx - 1] = baseRow({ ...spec, idx: String(idx) })
  }

  // Review rows.
  set(39, {
    judul: 'GoPulsa - Token',
    nominal: '-Rp101.500',
    tanggal: '17 Mei 2024',
    waktu: '20:24',
    total: 'Rp101.500',
    method: 'Metode pembayaran: GoPay Coins + GoPay Saldo',
  })
  set(189, {
    judul: 'Merchant 189',
    nominal: '-Rp16.550',
    tanggal: '12 Okt 2024',
    waktu: '6:58',
    total: 'Rp16.550',
    method: 'Metode pembayaran: xx-9286 VISA (PERLU-TINJAU)',
  })
  set(327, {
    judul: 'Tabungan Top Up',
    nominal: 'Rp77.000',
    tanggal: '',
    waktu: '',
    id_transaksi: '',
    total: '',
    method: 'heuristik: judul Tabungan Top Up; field entitas tak terlihat (heuristik)',
  })

  // Cancelled variants (4 spellings, 11 rows total).
  const cancelledLayout: [number, string][] = [
    [46, 'Metode pembayaran: GoPay Saldo (Dibatalkan, di-refund)'],
    [208, 'Metode pembayaran: GoPay Saldo (Dibatalkan, di-refund)'],
    [232, 'Metode pembayaran: GoPay Saldo (Dibatalkan, di-refund)'],
    [234, 'Metode pembayaran: GoPay Saldo (Dibatalkan, di-refund)'],
    [241, 'Metode pembayaran: GoPay Saldo (Dibatalkan, di-refund)'],
    [79, 'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, di-refund)'],
    [111, 'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, di-refund)'],
    [112, 'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, di-refund)'],
    [113, 'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, di-refund)'],
    [203, 'Metode pembayaran: GoPay Saldo (status Dibatalkan, di-refund)'],
    [258, 'Metode pembayaran: GoPay Saldo (Status: Dibatalkan, saldo di-refund)'],
  ]
  for (const [idx, method] of cancelledLayout) {
    set(idx, {
      judul: `Merchant ${idx}`,
      nominal: '-Rp5.000',
      tanggal: '20 Mei 2024',
      waktu: '19:07',
      total: 'Rp5.000',
      method,
    })
  }

  // Seven real split shapes (mapped to generic merchant titles).
  set(105, {
    judul: 'Merchant 105',
    nominal: '-Rp31.000',
    tanggal: '04 Agu 2024',
    waktu: '11:39',
    total: 'Rp31.000',
    method: 'Metode pembayaran: GoPay Coins (50) + Jago (Rp30.950)',
  })
  set(176, {
    judul: 'Merchant 176',
    nominal: '-Rp10.500',
    tanggal: '30 Sep 2024',
    waktu: '17:49',
    total: 'Rp10.500',
    method: 'Metode pembayaran: GoPay Coins (10) + GoPay Saldo (Rp10.490)',
  })
  set(187, {
    judul: 'Merchant 187',
    nominal: '-Rp27.500',
    tanggal: '11 Okt 2024',
    waktu: '19:23',
    total: 'Rp27.500',
    method: 'Metode pembayaran: GoPay Coins (50) + GoPay Saldo (Rp27.450)',
  })
  set(217, {
    judul: 'Merchant 217',
    nominal: '-Rp20.000',
    tanggal: '30 Okt 2024',
    waktu: '20:31',
    total: 'Rp20.000',
    method: 'Metode pembayaran: GoPay Coins 2 + GoPay Saldo Rp19.998',
  })
  set(220, {
    judul: 'Merchant 220',
    nominal: '-Rp18.000',
    tanggal: '02 Nov 2024',
    waktu: '6:45',
    total: 'Rp18.000',
    method: 'Metode pembayaran: GoPay Coins 8 + GoPay Saldo Rp17.992',
  })
  set(227, {
    judul: 'Merchant 227',
    nominal: '-Rp20.000',
    tanggal: '06 Nov 2024',
    waktu: '22:02',
    total: 'Rp20.000',
    method: 'Metode pembayaran: GoPay Coins 13 + GoPay Saldo Rp19.987',
  })
  set(331, {
    judul: 'Merchant 331',
    nominal: '-Rp9.641',
    tanggal: '11 Okt 2026',
    waktu: '9:01',
    total: 'Rp9.641',
    method:
      'Metode pembayaran: Tabungan by Jago + GoPay Coins (Rp9.631 + 10)',
  })

  // Tarik tunai, PLN and refund cluster (073, 074, 075).
  set(261, {
    judul: 'Tarik tunai',
    nominal: '-Rp205.000',
    tanggal: '20 Nov 2024',
    waktu: '11:55',
    total: 'Rp200.000',
    method: 'Metode pembayaran: GoPay Saldo',
  })
  set(183, {
    judul: 'GoBills - PLN Token',
    nominal: '-Rp20.400',
    tanggal: '07 Okt 2024',
    waktu: '2:39',
    total: 'Rp21.600',
    method: 'Metode pembayaran: GoPay Saldo',
  })
  set(73, {
    judul: 'Merchant 73',
    nominal: '-Rp605',
    tanggal: '30 Jun 2024',
    waktu: '12:35',
    total: 'Rp605',
    method: 'Metode pembayaran: GoPay Saldo',
  })
  set(74, {
    judul: 'Pengembalian Dana',
    nominal: 'Rp605',
    tanggal: '30 Jun 2024',
    waktu: '12:37',
    total: 'Rp605',
    method: 'Ditambahkan ke: GoPay Saldo',
  })
  set(75, {
    judul: 'Merchant 75',
    nominal: '-Rp605',
    tanggal: '30 Jun 2024',
    waktu: '12:43',
    total: 'Rp605',
    method: 'Metode pembayaran: GoPay Saldo',
  })

  const remaining = () => {
    const free: number[] = []
    for (let i = 0; i < slots.length; i += 1) {
      if (!slots[i]) free.push(i + 1)
    }
    return free
  }
  const take = (count: number): number[] => remaining().slice(0, count)

  // 42 coins-only rows: 35 credits (738,668 total) and 7 debits (742,125 total).
  const coinCreditAmounts = [...Array(34).fill(20_000), 58_668]
  const coinDebitAmounts = [...Array(6).fill(100_000), 142_125]
  for (const idx of take(35)) {
    const amount = coinCreditAmounts.shift() as number
    set(idx, {
      judul: `Coin reward ${idx}`,
      nominal: String(amount),
      tanggal: '27 Okt 2025',
      waktu: '14:23',
      total: String(amount),
      jenis: 'gopay points',
      method: 'Ditambahkan ke: GoPay Coins',
    })
  }
  for (const idx of take(7)) {
    const amount = coinDebitAmounts.shift() as number
    set(idx, {
      judul: `Coin spend ${idx}`,
      nominal: `-${amount}`,
      tanggal: '10 Nov 2025',
      waktu: '9:00',
      total: String(amount),
      jenis: 'gopay points',
      method: 'Metode pembayaran: GoPay Coins',
    })
  }

  // 60 GoPay Top Up + 10 posted Tabungan Top Up (327 is the review row).
  for (const idx of take(60)) {
    set(idx, {
      judul: 'GoPay Top Up',
      nominal: 'Rp10.000',
      tanggal: '1 Feb 2024',
      waktu: '8:00',
      total: 'Rp10.000',
      method: 'Ditambahkan ke: GoPay Saldo',
    })
  }
  const tabunganIds = take(10)
  for (const [position, idx] of tabunganIds.entries()) {
    const noExternalId = position < 2
    set(idx, {
      judul: 'Tabungan Top Up',
      nominal: 'Rp10.000',
      tanggal: '2 Feb 2026',
      waktu: '9:00',
      total: 'Rp10.000',
      id_transaksi: noExternalId ? '' : `EXT${String(idx).padStart(3, '0')}`,
      method: 'Ditambahkan ke: Tabungan by Jago',
    })
  }

  // 5 incoming person transfers and 9 outgoing person transfers.
  for (const idx of take(5)) {
    set(idx, {
      judul: 'Diterima dari Rekan A',
      nominal: 'Rp25.000',
      tanggal: '5 Mar 2024',
      waktu: '10:00',
      total: 'Rp25.000',
      method: 'Ditambahkan ke: GoPay Saldo',
    })
  }
  for (const idx of take(9)) {
    set(idx, {
      judul: 'Ditransfer ke Rekan B',
      nominal: '-Rp10.000',
      tanggal: '6 Mar 2024',
      waktu: '10:00',
      total: 'Rp10.000',
      method: 'Metode pembayaran: GoPay Saldo',
    })
  }

  // Remaining generic expenses: 150 GoPay Saldo, 20 Jago, 20 Tabungan by Jago.
  const expenseMethods = [
    ...Array(150).fill('Metode pembayaran: GoPay Saldo'),
    ...Array(20).fill('Metode pembayaran: Jago'),
    ...Array(20).fill('Metode pembayaran: Tabungan by Jago'),
  ]
  for (const idx of take(190)) {
    const method = expenseMethods.shift() as string
    set(idx, {
      judul: `Merchant ${idx}`,
      nominal: '-Rp1.000',
      tanggal: '15 Jan 2024',
      waktu: '10:00',
      total: 'Rp1.000',
      method,
    })
  }

  const rows = slots.map((row, index) => {
    if (!row) throw new Error(`Fixture slot ${index + 1} is empty`)
    return row
  })

  const header =
    'idx\tfile\tjudul\tnominal\ttanggal\twaktu\tid_transaksi\torder_id\ttotal\tjenis_pembayaran'
  const methodHeader = 'idx\tbukti'
  const indexTsv = [
    header,
    ...rows.map((row) =>
      [
        row.idx,
        row.file,
        row.judul,
        row.nominal,
        row.tanggal,
        row.waktu,
        row.id_transaksi,
        row.order_id,
        row.total,
        row.jenis,
      ].join('\t')
    ),
  ].join('\n')
  const methodTsv = [
    methodHeader,
    ...rows.map((row) => `${row.idx}\t${row.method}`),
  ].join('\n')

  const files: FileMeta[] = rows.map((row) => ({
    name: row.file,
    sha256: shaFor(Number(row.idx)),
    size: 1024,
    mime: 'image/png',
  }))

  return { indexTsv, methodTsv, files, rows }
}

export function testMappings() {
  return [
    { kind: 'account' as const, key: 'gopay_saldo', accountId: TEST_ACCOUNT_IDS.gopay },
    { kind: 'account' as const, key: 'jago', accountId: TEST_ACCOUNT_IDS.jago },
    { kind: 'account' as const, key: 'tabungan_by_jago', accountId: TEST_ACCOUNT_IDS.tabungan },
    { kind: 'account' as const, key: 'kas', accountId: TEST_ACCOUNT_IDS.kas },
  ]
}
