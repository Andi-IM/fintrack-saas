import { getAccounts } from '@/features/accounts/actions/accounts'
import { listWalletImportRecords } from '@/features/wallet-import/actions/wallet-import'
import { WalletImportScreen } from '@/features/wallet-import/components/WalletImportScreen'
import { WalletImportRecordsPanel } from '@/features/wallet-import/components/WalletImportRecordsPanel'

export default async function ImportPage({
  searchParams,
}: {
  searchParams: Promise<{ record?: string }>
}) {
  const { record } = await searchParams
  const [accounts, recordsResponse] = await Promise.all([
    getAccounts({ status: 'active' }),
    listWalletImportRecords({}),
  ])
  const initialRecords = recordsResponse.success ? recordsResponse.data?.items ?? [] : []
  const initialNextCursor = recordsResponse.success ? recordsResponse.data?.nextCursor ?? null : null

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-poppins font-bold tracking-tight text-foreground">
          Impor Bukti GoPay
        </h1>
        <p className="text-sm text-muted-foreground">
          Impor massal TSV dan screenshot bukti GoPay. Pratinjau tidak menyimpan apa pun sebelum
          dikonfirmasi.
        </p>
      </div>

      {!recordsResponse.success && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
          Gagal memuat catatan impor: {recordsResponse.error}
        </p>
      )}

      <WalletImportScreen accounts={accounts} />

      <WalletImportRecordsPanel
        initialRecords={initialRecords}
        initialNextCursor={initialNextCursor}
        accounts={accounts}
        initialSelectedId={record ?? null}
      />
    </div>
  )
}
