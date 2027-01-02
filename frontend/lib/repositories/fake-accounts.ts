import { Account, AccountInput, AccountType } from './types'
import type {
  AccountRepositoryWithBalance,
  AccountTransferInput,
  AccountTransferResult,
  AccountWithBalance,
  TransferLeg,
} from '@/features/accounts/types'
import { MOCK_USER_ID, readDB, writeDB } from './fs-mock-db'

function normalizeAccountInput(data: AccountInput): Required<Omit<AccountInput, 'metadata'>> & { metadata: Account['metadata'] } {
  const ownership = data.ownership ?? 'own'
  return {
    type: data.type,
    institution_name: data.type === 'cash' ? null : data.institution_name?.trim() || null,
    display_name: data.display_name.trim(),
    account_last4: data.account_last4?.trim() || null,
    currency: (data.currency || 'IDR').toUpperCase(),
    ownership,
    owner_label: data.owner_label?.trim() || null,
    include_in_net_worth: data.include_in_net_worth ?? ownership !== 'custodial',
    opening_balance: data.opening_balance ?? 0,
    opening_balance_at: data.opening_balance_at || new Date().toISOString(),
    status: data.status ?? 'active',
    is_default: data.is_default ?? false,
    sort_order: data.sort_order ?? 0,
    metadata: data.metadata ?? {},
  }
}

function validateAccount(account: Pick<Account, 'type' | 'institution_name' | 'display_name' | 'account_last4' | 'currency'>) {
  if (!account.display_name.trim()) throw new Error('Nama akun diperlukan')
  if (account.type === 'bank' && !account.institution_name?.trim()) {
    throw new Error('Nama institusi bank diperlukan')
  }
  if (account.account_last4 && !/^[0-9A-Za-z]{4}$/.test(account.account_last4)) {
    throw new Error('account_last4 harus tepat 4 karakter')
  }
  if (!/^[A-Z]{3}$/.test(account.currency)) {
    throw new Error('Mata uang harus kode 3 huruf')
  }
}

export class FakeAccountRepository implements AccountRepositoryWithBalance {
  async findAll(options?: { type?: AccountType; status?: Account['status'] | 'all'; currency?: string }): Promise<Account[]> {
    const db = readDB()
    return (db.accounts || [])
      .filter((account) => !options?.type || account.type === options.type)
      .filter((account) => !options?.status || options.status === 'all' || account.status === options.status)
      .filter((account) => !options?.currency || account.currency === options.currency.toUpperCase())
      .map((account) => ({ ...account }) as Account)
      .sort((a, b) => a.sort_order - b.sort_order || a.display_name.localeCompare(b.display_name))
  }

  async findById(id: string): Promise<Account | null> {
    const db = readDB()
    const account = (db.accounts || []).find((item) => item.id === id)
    return account ? ({ ...account } as Account) : null
  }

  async create(data: AccountInput): Promise<Account> {
    const db = readDB()
    db.accounts = db.accounts || []
    const normalized = normalizeAccountInput(data)
    validateAccount(normalized)
    const now = new Date().toISOString()
    const account: Account = {
      id: globalThis.crypto?.randomUUID?.() || `account-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      user_id: MOCK_USER_ID,
      ...normalized,
      created_at: now,
      updated_at: now,
    }
    if (account.is_default) {
      db.accounts = db.accounts.map((item) =>
        item.currency === account.currency ? { ...item, is_default: false } : item
      )
    }
    db.accounts.push(account)
    writeDB(db)
    return { ...account }
  }

  async update(id: string, data: Partial<AccountInput>): Promise<Account> {
    const db = readDB()
    db.accounts = db.accounts || []
    const index = db.accounts.findIndex((item) => item.id === id)
    if (index === -1) throw new Error(`Account with ID ${id} not found`)

    const existing = db.accounts[index] as Account
    const merged: Account = {
      ...existing,
      ...data,
      institution_name: (data.type ?? existing.type) === 'cash'
        ? null
        : data.institution_name !== undefined
          ? data.institution_name?.trim() || null
          : existing.institution_name,
      display_name: data.display_name?.trim() || existing.display_name,
      account_last4: data.account_last4 !== undefined ? data.account_last4?.trim() || null : existing.account_last4,
      currency: (data.currency || existing.currency).toUpperCase(),
      owner_label: data.owner_label !== undefined ? data.owner_label?.trim() || null : existing.owner_label,
      updated_at: new Date().toISOString(),
    }
    validateAccount(merged)

    if (merged.is_default) {
      db.accounts = db.accounts.map((item) =>
        item.id !== id && item.currency === merged.currency ? { ...item, is_default: false } : item
      )
    }
    db.accounts[index] = merged
    writeDB(db)
    return { ...merged }
  }

  async archive(id: string): Promise<Account> {
    return this.update(id, { status: 'closed', is_default: false })
  }

  async findAllWithBalance(options?: {
    type?: AccountType
    status?: Account['status'] | 'all'
    currency?: string
  }): Promise<AccountWithBalance[]> {
    const db = readDB()
    const accounts = await this.findAll(options)
    // The fake has no statement closing-balance logic: bank accounts use the
    // same opening_balance + ledger rule as cash/ewallet, unlike the
    // production account_balances view. Rows before opening_balance_at and
    // legacy rows with account_id NULL never count toward an account.
    return accounts.map((account) => {
      const openingAt = new Date(account.opening_balance_at).getTime()
      const ledgerNet = (db.cashFlows || [])
        .filter(
          (row) =>
            row.account_id === account.id &&
            new Date(row.date).getTime() >= openingAt
        )
        .reduce((sum, row) => sum + Number(row.income || 0) - Number(row.expense || 0), 0)
      return {
        ...account,
        current_balance: Number(account.opening_balance) + ledgerNet,
        balance_source: 'opening_plus_ledger' as const,
        balance_as_of: account.opening_balance_at,
      }
    })
  }

  async findTransferLegs(transferGroupId: string): Promise<TransferLeg[]> {
    const db = readDB()
    return (db.cashFlows || [])
      .filter((row) => row.transfer_group_id === transferGroupId)
      .map((row) => ({
        id: row.id,
        account_id: row.account_id,
        counterpart_account_id: row.counterpart_account_id,
        transfer_group_id: row.transfer_group_id,
        date: row.date,
        income: row.income,
        expense: row.expense,
        main_category: row.main_category,
        sub_category: row.sub_category,
        description: row.description,
      }))
  }

  async createTransfer(
    userId: string | null,
    input: AccountTransferInput
  ): Promise<AccountTransferResult> {
    const db = readDB()
    const ownerId = userId ?? MOCK_USER_ID
    const { from, to } = validateTransfer((db.accounts || []) as Account[], ownerId, input)
    const transferGroupId = newId('transfer')
    const legs = buildTransferLegs(ownerId, transferGroupId, from, to, input)
    db.cashFlows = [...(db.cashFlows || []), ...legs.rows]
    writeDB(db)
    return {
      transfer_group_id: transferGroupId,
      outgoing_id: legs.outgoingId,
      incoming_id: legs.incomingId,
      fee_id: legs.feeId,
      from_account_id: from.id,
      to_account_id: to.id,
      amount: input.amount,
      fee: input.fee ?? 0,
    }
  }

  async updateTransfer(
    userId: string | null,
    transferGroupId: string,
    input: AccountTransferInput
  ): Promise<AccountTransferResult> {
    const db = readDB()
    const ownerId = userId ?? MOCK_USER_ID
    const { from, to } = validateTransfer((db.accounts || []) as Account[], ownerId, input)
    const existing = (db.cashFlows || []).filter(
      (row) =>
        row.transfer_group_id === transferGroupId &&
        row.user_id === ownerId &&
        !row.source_item_id
    )
    if (existing.length === 0) {
      throw new Error('transfer group not found for this user')
    }
    const linkedImport = (db.walletImportLinks ?? []).some((link) =>
      existing.some((row) => row.id === link.cash_flow_id)
    )
    if (linkedImport) {
      throw new Error('transfer_managed_by_import')
    }
    const legs = buildTransferLegs(ownerId, transferGroupId, from, to, input)
    db.cashFlows = [
      ...(db.cashFlows || []).filter((row) => !existing.includes(row)),
      ...legs.rows,
    ]
    writeDB(db)
    return {
      transfer_group_id: transferGroupId,
      from_account_id: from.id,
      to_account_id: to.id,
      amount: input.amount,
      fee: input.fee ?? 0,
    }
  }

  async deleteTransfer(
    userId: string | null,
    transferGroupId: string
  ): Promise<AccountTransferResult> {
    const db = readDB()
    const ownerId = userId ?? MOCK_USER_ID
    const existing = (db.cashFlows || []).filter(
      (row) =>
        row.transfer_group_id === transferGroupId &&
        row.user_id === ownerId &&
        !row.source_item_id
    )
    if (existing.length === 0) {
      throw new Error('transfer group not found for this user')
    }
    const linkedExistingImport = (db.walletImportLinks ?? []).some(
      (link) =>
        link.linked_existing && existing.some((row) => row.id === link.cash_flow_id)
    )
    if (linkedExistingImport) {
      throw new Error('transfer_managed_by_import')
    }
    const deletedIds = new Set(existing.map((row) => row.id))
    db.cashFlows = (db.cashFlows || []).filter((row) => !deletedIds.has(row.id))
    if (db.walletImportLinks) {
      db.walletImportLinks = db.walletImportLinks.filter(
        (link) => !deletedIds.has(link.cash_flow_id)
      )
    }
    writeDB(db)
    return { transfer_group_id: transferGroupId, deleted_rows: existing.length }
  }
}

function newId(prefix: string): string {
  return globalThis.crypto?.randomUUID?.() || `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

/** Mirrors private.assert_transfer_accounts plus amount/fee checks in the RPCs. */
function validateTransfer(
  accounts: Account[],
  ownerId: string,
  input: AccountTransferInput
): { from: Account; to: Account } {
  if (!input.from_account_id || !input.to_account_id) {
    throw new Error('transfer requires from_account_id and to_account_id')
  }
  if (input.from_account_id === input.to_account_id) {
    throw new Error('transfer source and destination accounts must differ')
  }
  if (!(input.amount > 0)) throw new Error('transfer amount must be greater than zero')
  if ((input.fee ?? 0) < 0) throw new Error('transfer fee cannot be negative')

  const from = accounts.find((a) => a.id === input.from_account_id && a.user_id === ownerId)
  const to = accounts.find((a) => a.id === input.to_account_id && a.user_id === ownerId)
  if (!from || !to) throw new Error('transfer accounts must be owned by the transfer user')
  if (from.status !== 'active' || to.status !== 'active') {
    throw new Error('transfer accounts must be active')
  }
  if (from.currency !== to.currency) {
    throw new Error(
      'transfer accounts must share a currency; record cross-currency moves as separate entries with the applied rate'
    )
  }
  return { from: from as Account, to: to as Account }
}

/** Mirrors the cash_flow legs written by create/update_account_transfer. */
function buildTransferLegs(
  ownerId: string,
  transferGroupId: string,
  from: Account,
  to: Account,
  input: AccountTransferInput
) {
  const description =
    input.description?.trim() || `Transfer ${from.display_name} → ${to.display_name}`
  const base = {
    created_at: new Date().toISOString(),
    date: input.date,
    transaction_time: input.date,
    transfer_group_id: transferGroupId,
    receipt_id: null,
    source_item_id: null,
    user_id: ownerId,
  }
  const outgoingId = newId('cf')
  const incomingId = newId('cf')
  const feeId = (input.fee ?? 0) > 0 ? newId('cf') : null
  const rows = [
    {
      ...base,
      id: outgoingId,
      account_id: from.id,
      counterpart_account_id: to.id,
      income: 0,
      expense: input.amount,
      main_category: 'Transfer Antar Akun',
      sub_category: 'Transfer Keluar',
      description,
      payment_method: from.display_name,
    },
    {
      ...base,
      id: incomingId,
      account_id: to.id,
      counterpart_account_id: from.id,
      income: input.amount,
      expense: 0,
      main_category: 'Transfer Antar Akun',
      sub_category: 'Transfer Masuk',
      description,
      payment_method: to.display_name,
    },
    ...(feeId
      ? [
          {
            ...base,
            id: feeId,
            account_id: from.id,
            counterpart_account_id: to.id,
            income: 0,
            expense: input.fee ?? 0,
            main_category: 'Kebutuhan (Needs)',
            sub_category: 'Biaya Transfer',
            description: `Biaya transfer ${from.display_name} → ${to.display_name}`,
            payment_method: from.display_name,
          },
        ]
      : []),
  ]
  return { rows, outgoingId, incomingId, feeId }
}
