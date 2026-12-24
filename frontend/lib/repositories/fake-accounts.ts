import { Account, AccountInput, AccountRepository, AccountType } from './types'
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

export class FakeAccountRepository implements AccountRepository {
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
}
