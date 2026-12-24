export interface OwnedAccount {
  id: string;
  user_id: string;
  type: 'cash' | 'bank' | 'ewallet';
  institution_name: string | null;
  display_name: string;
  account_last4: string | null;
  currency: string;
  ownership: 'own' | 'custodial' | 'shared';
  owner_label: string | null;
  include_in_net_worth: boolean;
  opening_balance: number;
  opening_balance_at: string;
  status: 'active' | 'closed';
  is_default: boolean;
  sort_order: number;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export async function resolveOwnedAccount(
  client: any,
  targetUserId: string,
  accountId: string,
  options?: { requireActive?: boolean; requireType?: OwnedAccount['type'] }
): Promise<OwnedAccount> {
  const { data, error } = await client
    .from('accounts')
    .select('*')
    .eq('id', accountId)
    .eq('user_id', targetUserId)
    .single();

  if (error || !data) {
    throw new Error(`Account not found or not owned by user: ${accountId}`);
  }
  if (options?.requireType && data.type !== options.requireType) {
    throw new Error(`Account ${accountId} must be a ${options.requireType} account`);
  }
  if (options?.requireActive && data.status !== 'active') {
    throw new Error(`Account is archived: ${accountId}`);
  }
  return data as OwnedAccount;
}

export interface AccountBalance {
  account_id: string;
  current_balance: number | null;
  balance_source: string | null;
  balance_as_of: string | null;
}

/**
 * Running balances from the account_balances view (migration 20261224000002):
 * bank = latest statement closing balance + manual cash flow after that
 * statement month; cash/ewallet = opening balance + ledger. Rows without an
 * account_id belong to no account and never appear here.
 */
export async function fetchAccountBalances(
  client: any,
  targetUserId: string,
  accountIds: string[]
): Promise<Map<string, AccountBalance>> {
  const balances = new Map<string, AccountBalance>();
  if (accountIds.length === 0) return balances;
  const { data, error } = await client
    .from('account_balances')
    .select('account_id, current_balance, balance_source, balance_as_of')
    .eq('user_id', targetUserId)
    .in('account_id', accountIds);
  if (error) throw error;
  for (const row of data || []) {
    balances.set(row.account_id, {
      account_id: row.account_id,
      current_balance: row.current_balance === null || row.current_balance === undefined
        ? null
        : Number(row.current_balance),
      balance_source: row.balance_source ?? null,
      balance_as_of: row.balance_as_of ?? null,
    });
  }
  return balances;
}

export const TRANSFER_MAIN_CATEGORY = 'Transfer Antar Akun';

/**
 * Internal transfer legs are excluded from income/expense analytics. The fee
 * leg shares the transfer_group_id but keeps a real expense category
 * ('Kebutuhan (Needs)' / 'Biaya Transfer'), so it stays counted. This mirrors
 * the predicate in get_cash_flow_summary / get_financial_analytics.
 */
export function isInternalTransferLeg(row: {
  transfer_group_id?: unknown;
  main_category?: unknown;
}): boolean {
  return Boolean(row.transfer_group_id) && row.main_category === TRANSFER_MAIN_CATEGORY;
}

export function statementBankName(account: OwnedAccount): string {
  return account.display_name;
}

export function cashFlowPaymentMethod(account: OwnedAccount): string {
  return account.display_name;
}
