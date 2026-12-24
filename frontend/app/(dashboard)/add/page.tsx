import { getCashFlowById } from '@/features/cash-flow/actions/cash_flow'
import { CashFlowForm } from '@/features/cash-flow/components/CashFlowForm'
import { ScanDialog } from '@/features/receipts/components/ScanDialog'
import { getAccounts, getAccountTransfer } from '@/features/accounts/actions/accounts'
import { TransferForm } from '@/features/accounts/components/TransferForm'

export default async function AddTransactionPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; scan?: string; mode?: string }>
}) {
  const { edit, scan, mode } = await searchParams

  let initialData: Awaited<ReturnType<typeof getCashFlowById>> = null
  if (edit) {
    initialData = await getCashFlowById(edit)
  }

  // Editing any leg of a transfer edits the whole transfer group, never one
  // leg on its own.
  const transferGroupId = initialData?.transfer_group_id ?? null
  const transferInitialData = transferGroupId
    ? await getAccountTransfer(transferGroupId)
    : null
  const isTransferMode = !scan && (mode === 'transfer' || transferGroupId !== null)

  const accounts = await getAccounts({ status: 'active' })

  const heading = scan
    ? 'Pindai Dokumen'
    : isTransferMode
      ? transferGroupId
        ? 'Edit Transfer Antar Akun'
        : 'Transfer Antar Akun'
      : edit
        ? 'Edit Arus Kas'
        : 'Entri Arus Kas Manual'

  return (
    <>
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-2xl font-poppins font-bold tracking-tight text-foreground">
          {heading}
        </h1>
      </div>

      <div className="grid gap-6 grid-cols-1">
        {scan ? (
          <ScanDialog scanContext={scan as 'BankStatement' | 'Receipt'} accounts={accounts} />
        ) : isTransferMode ? (
          transferGroupId && !transferInitialData ? (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-700">
              Transfer ini tidak dapat dimuat secara utuh, jadi tidak dapat diedit per transaksi.
              Periksa kembali dari daftar transaksi.
            </p>
          ) : (
            <TransferForm accounts={accounts} initialData={transferInitialData} />
          )
        ) : (
          <CashFlowForm initialData={initialData} accounts={accounts} />
        )}
      </div>
    </>
  )
}
