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

export function statementBankName(account: OwnedAccount): string {
  return account.display_name;
}

export function cashFlowPaymentMethod(account: OwnedAccount): string {
  return account.display_name;
}
