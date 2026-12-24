import type { Account, AccountRepository, AccountType } from '@/lib/repositories/types'

/**
 * Balance/transfer contracts for the accounts feature.
 *
 * These live here instead of lib/repositories/types.ts while that file is
 * owned by the coordinator of the accounts-completion work; the repository
 * implementations import them type-only.
 */

export type BalanceSource = 'latest_statement' | 'opening_plus_ledger'

export type AccountWithBalance = Account & {
  current_balance: number
  balance_source: BalanceSource
  balance_as_of: string | null
}

export interface AccountTransferInput {
  from_account_id: string
  to_account_id: string
  amount: number
  /** ISO timestamp of the transfer. */
  date: string
  description?: string | null
  /** Optional fee expense on the source account; defaults to 0. */
  fee?: number
}

/** Shape returned by the create/update/delete_account_transfer RPCs (jsonb). */
export interface AccountTransferResult {
  transfer_group_id: string
  outgoing_id?: string
  incoming_id?: string
  fee_id?: string | null
  from_account_id?: string
  to_account_id?: string
  amount?: number
  fee?: number
  deleted_rows?: number
}

/** One cash_flow row belonging to a transfer group. */
export interface TransferLeg {
  id: string
  account_id: string | null
  counterpart_account_id: string | null
  transfer_group_id: string | null
  date: string
  income: number | null
  expense: number | null
  main_category: string
  sub_category: string | null
  description: string | null
}

export interface AccountRepositoryWithBalance extends AccountRepository {
  findAllWithBalance(options?: {
    type?: AccountType
    status?: Account['status'] | 'all'
    currency?: string
  }): Promise<AccountWithBalance[]>
  findTransferLegs(transferGroupId: string): Promise<TransferLeg[]>
  /**
   * userId comes from the server-action session. It is null only in the
   * fake/testing repository, which substitutes its mock user; the Supabase
   * repository rejects a null userId.
   */
  createTransfer(userId: string | null, input: AccountTransferInput): Promise<AccountTransferResult>
  updateTransfer(
    userId: string | null,
    transferGroupId: string,
    input: AccountTransferInput
  ): Promise<AccountTransferResult>
  deleteTransfer(userId: string | null, transferGroupId: string): Promise<AccountTransferResult>
}

/**
 * Rebuilds the editable transfer from its cash_flow legs. The fee leg
 * (sub_category 'Biaya Transfer') carries the fee, never the principal, so
 * editing from any single leg — including the fee leg — stays correct.
 * Returns null when the legs do not describe a complete transfer.
 */
export function reconstructTransfer(
  legs: TransferLeg[]
): (AccountTransferInput & { transfer_group_id: string }) | null {
  const principal = legs.filter((leg) => leg.main_category === 'Transfer Antar Akun')
  const outgoing = principal.find((leg) => Number(leg.expense) > 0)
  const incoming = principal.find((leg) => Number(leg.income) > 0)
  const feeLeg = legs.find((leg) => leg.sub_category === 'Biaya Transfer')

  const fromAccountId = outgoing?.account_id ?? feeLeg?.account_id ?? incoming?.counterpart_account_id
  const toAccountId = outgoing?.counterpart_account_id ?? incoming?.account_id ?? feeLeg?.counterpart_account_id
  const amount = outgoing ? Number(outgoing.expense) : incoming ? Number(incoming.income) : 0
  const transferGroupId = (outgoing ?? incoming ?? feeLeg)?.transfer_group_id
  const date = (outgoing ?? incoming ?? feeLeg)?.date

  if (!fromAccountId || !toAccountId || !transferGroupId || !date || !(amount > 0)) return null

  return {
    transfer_group_id: transferGroupId,
    from_account_id: fromAccountId,
    to_account_id: toAccountId,
    amount,
    date,
    description: (outgoing ?? incoming)?.description ?? null,
    fee: feeLeg ? Number(feeLeg.expense) || 0 : 0,
  }
}
