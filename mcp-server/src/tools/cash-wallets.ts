import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ServerConfig } from '../config.js';
import { getSupabaseClient, ensureUserFilter, resolveTargetUserId } from '../db/client.js';
import { formatSuccessResponse, formatErrorResponse } from '../utils/errors.js';
import {
  fetchAccountBalances,
  resolveOwnedAccount,
  type AccountBalance,
  type OwnedAccount,
} from '../utils/account-ownership.js';

/**
 * Deprecated compatibility alias over unified accounts (type=cash).
 * cash_wallets is a view over accounts since migration 20261224000002; these
 * tools read/write accounts directly and take balances from account_balances.
 * The old balance derivation by payment_method name matching is gone: a
 * cash_flow row only moves a wallet balance through its account_id.
 * Wallet ids are account ids. Delete archives the account, never hard-deletes.
 */
function toWallet(account: OwnedAccount, balance?: AccountBalance) {
  return {
    id: account.id,
    account_id: account.id,
    user_id: account.user_id,
    name: account.display_name,
    currency: account.currency,
    opening_balance: account.opening_balance,
    metadata: account.metadata,
    created_at: account.created_at,
    updated_at: account.updated_at,
    current_balance: balance?.current_balance ?? null,
    balance_source: balance?.balance_source ?? null,
    balance_as_of: balance?.balance_as_of ?? null,
  };
}

async function resolveCashWallet(
  client: any,
  targetUserId: string,
  id: string
): Promise<OwnedAccount> {
  const account = await resolveOwnedAccount(client, targetUserId, id);
  if (account.type !== 'cash') {
    throw new Error(
      `Account ${id} is a ${account.type} account, not a cash wallet; use the *_account tools for it`
    );
  }
  return account;
}

function validateWalletFields(args: Record<string, any>) {
  if (args.name !== undefined && !String(args.name).trim()) {
    throw new Error('name is required');
  }
  if (
    args.opening_balance !== undefined &&
    (!Number.isFinite(Number(args.opening_balance)) || Number(args.opening_balance) < 0)
  ) {
    throw new Error('opening_balance cannot be negative');
  }
  if (args.currency !== undefined && !/^[A-Za-z]{3}$/.test(String(args.currency))) {
    throw new Error('currency must be a 3-letter code');
  }
}

export function registerCashWalletTools(server: McpServer, config: ServerConfig) {
  server.tool(
    'list_cash_wallets',
    'Deprecated alias: list active cash accounts (type=cash) with current_balance from account_balances. Prefer list_accounts with type=cash. Balances follow account_id, never payment_method name matching.',
    {
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        let query = client.from('accounts').select('*', { count: 'exact' });
        query = ensureUserFilter(query, config, args.user_id);
        query = query.eq('type', 'cash').eq('status', 'active');

        const { data, count, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;

        const accounts = (data || []) as OwnedAccount[];
        const balances = await fetchAccountBalances(
          client,
          targetUserId,
          accounts.map((account) => account.id)
        );

        return formatSuccessResponse({
          wallets: accounts.map((account) => toWallet(account, balances.get(account.id))),
          pagination: {
            totalCount: count ?? accounts.length,
            totalPages: 1,
            page: 1,
            limit: count ?? accounts.length,
          },
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'create_cash_wallet',
    'Deprecated alias: create a cash account (type=cash). Prefer create_account with type=cash; bank/e-wallet accounts must use create_account.',
    {
      name: z.string().min(1).describe('Wallet name (e.g., "Dompet Utama", "Cash Tunai", "Dompet Belanja")'),
      opening_balance: z.number().nonnegative().optional().describe('Initial cash amount held when creating the wallet. Defaults to 0.'),
      currency: z.string().optional().describe('Currency code (e.g., IDR, USD). Defaults to IDR.'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        validateWalletFields(args);

        const openingBalanceAt = new Date().toISOString();
        const { data, error } = await client
          .from('accounts')
          .insert({
            user_id: targetUserId,
            type: 'cash',
            institution_name: null,
            display_name: args.name.trim(),
            account_last4: null,
            currency: (args.currency || 'IDR').toUpperCase(),
            ownership: 'own',
            owner_label: null,
            include_in_net_worth: true,
            opening_balance: args.opening_balance ?? 0,
            opening_balance_at: openingBalanceAt,
            status: 'active',
            is_default: false,
            sort_order: 0,
            metadata: {},
          })
          .select()
          .single();
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Cash wallet created successfully',
          wallet: toWallet(data as OwnedAccount, {
            account_id: data.id,
            current_balance: Number(data.opening_balance || 0),
            balance_source: 'opening_plus_ledger',
            balance_as_of: data.opening_balance_at ?? openingBalanceAt,
          }),
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'update_cash_wallet',
    'Deprecated alias: update a cash account by account id. Prefer update_account. Non-cash accounts are rejected here.',
    {
      id: z.string().uuid().describe('UUID of the cash account (wallet) to update'),
      name: z.string().min(1).optional().describe('New wallet name'),
      opening_balance: z.number().nonnegative().optional().describe('New opening balance'),
      currency: z.string().optional().describe('New currency code'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        validateWalletFields(args);
        const existing = await resolveCashWallet(client, targetUserId, args.id);
        if (existing.status !== 'active') {
          throw new Error(`Cash wallet is archived: ${args.id}; use update_account to manage it`);
        }

        const updatePayload: Record<string, any> = {};
        if (args.name !== undefined) updatePayload.display_name = args.name.trim();
        if (args.opening_balance !== undefined) updatePayload.opening_balance = args.opening_balance;
        if (args.currency !== undefined) updatePayload.currency = args.currency.toUpperCase();

        if (Object.keys(updatePayload).length === 0) {
          throw new Error('No update fields provided. Specify at least one field to update.');
        }

        const { data: updated, error } = await client
          .from('accounts')
          .update(updatePayload)
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .select()
          .single();
        if (error) throw error;

        const balances = await fetchAccountBalances(client, targetUserId, [args.id]);
        return formatSuccessResponse({
          message: 'Cash wallet updated successfully',
          wallet: toWallet(updated as OwnedAccount, balances.get(args.id)),
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'delete_cash_wallet',
    'Deprecated alias: archive a cash account (status=closed) by account id. History and cash_flow entries are preserved; nothing is hard-deleted. Prefer archive_account.',
    {
      id: z.string().uuid().describe('UUID of the cash account (wallet) to archive'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        const existing = await resolveCashWallet(client, targetUserId, args.id);
        const balances = await fetchAccountBalances(client, targetUserId, [args.id]);

        if (existing.status === 'closed') {
          return formatSuccessResponse({
            message: 'Cash wallet already archived',
            deleted_id: args.id,
            archived: true,
            already_archived: true,
            wallet: toWallet(existing, balances.get(args.id)),
          });
        }

        const { data: archived, error } = await client
          .from('accounts')
          .update({ status: 'closed', is_default: false })
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .select()
          .single();
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Cash wallet archived successfully',
          deleted_id: args.id,
          archived: true,
          already_archived: false,
          wallet: toWallet(archived as OwnedAccount, balances.get(args.id)),
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );
}
