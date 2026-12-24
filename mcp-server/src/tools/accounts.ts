import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ServerConfig } from '../config.js';
import { getSupabaseClient, ensureUserFilter, resolveTargetUserId } from '../db/client.js';
import { formatSuccessResponse, formatErrorResponse } from '../utils/errors.js';
import { fetchAccountBalances, resolveOwnedAccount } from '../utils/account-ownership.js';

const accountFields = {
  institution_name: z.string().min(1).nullable().optional().describe('Institution name, e.g. Jenius, BNI, GoPay. Required for bank accounts; ignored/null for cash.'),
  display_name: z.string().min(1).optional().describe('Account label, e.g. "Jenius Rupiah" or "BSI Dana Amanah"'),
  account_last4: z.string().regex(/^[0-9A-Za-z]{4}$/).nullable().optional().describe('Only the last 4 characters of the account number. Never send a full account number.'),
  currency: z.string().regex(/^[A-Za-z]{3}$/).optional().describe('ISO currency code, e.g. IDR or USD. Defaults to IDR.'),
  ownership: z.enum(['own', 'custodial', 'shared']).optional().describe('own, custodial (titipan/amanah), or shared'),
  owner_label: z.string().min(1).nullable().optional().describe('Beneficial owner label for custodial/shared accounts'),
  include_in_net_worth: z.boolean().optional().describe('Whether this account counts toward personal net worth. Custodial accounts default to false.'),
  opening_balance: z.number().finite().optional().describe('Opening balance at opening_balance_at'),
  opening_balance_at: z.string().optional().describe('ISO timestamp for the opening balance'),
  status: z.enum(['active', 'closed']).optional().describe('active or closed/archived'),
  is_default: z.boolean().optional().describe('Default account for its currency'),
  sort_order: z.number().int().optional().describe('Display sort order'),
  metadata: z.record(z.any()).optional().describe('Optional metadata object'),
};

function validateAccountState(account: Record<string, any>) {
  if (!String(account.display_name || '').trim()) throw new Error('display_name is required');
  if (account.type === 'bank' && !String(account.institution_name || '').trim()) {
    throw new Error('institution_name is required for bank accounts');
  }
  if (account.account_last4 && !/^[0-9A-Za-z]{4}$/.test(account.account_last4)) {
    throw new Error('account_last4 must be exactly 4 characters; never store a full account number');
  }
  if (!/^[A-Z]{3}$/.test(String(account.currency || ''))) {
    throw new Error('currency must be a 3-letter code');
  }
  if (account.opening_balance_at && Number.isNaN(new Date(account.opening_balance_at).getTime())) {
    throw new Error('opening_balance_at must be a valid ISO timestamp');
  }
}

function normalizeCreate(args: Record<string, any>, targetUserId: string) {
  const ownership = args.ownership ?? 'own';
  const payload: Record<string, any> = {
    user_id: targetUserId,
    type: args.type,
    institution_name: args.type === 'cash' ? null : args.institution_name?.trim() || null,
    display_name: args.display_name.trim(),
    account_last4: args.account_last4?.trim() || null,
    currency: (args.currency || 'IDR').toUpperCase(),
    ownership,
    owner_label: args.owner_label?.trim() || null,
    include_in_net_worth: args.include_in_net_worth ?? ownership !== 'custodial',
    opening_balance: args.opening_balance ?? 0,
    opening_balance_at: args.opening_balance_at || new Date().toISOString(),
    status: args.status ?? 'active',
    is_default: args.is_default ?? false,
    sort_order: args.sort_order ?? 0,
    metadata: args.metadata ?? {},
  };
  validateAccountState(payload);
  return payload;
}

const transferFields = {
  from_account_id: z.string().uuid().describe('Source account UUID (owned, active)'),
  to_account_id: z.string().uuid().describe('Destination account UUID (owned, active, same currency as source)'),
  amount: z.number().finite().positive().describe('Transfer amount, must be greater than zero'),
  fee: z.number().finite().nonnegative().optional().describe('Optional transfer fee charged on the source account. Recorded as a separate expense (Biaya Transfer), unlike the transfer legs. Defaults to 0.'),
  date: z.string().optional().describe('Transfer timestamp in ISO format. Defaults to now.'),
  description: z.string().optional().describe('Optional description shared by both legs'),
  user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
};

/**
 * Handler-side transfer validation. Zod guards the MCP boundary, but the
 * handler re-checks so direct callers cannot bypass ownership, currency, or
 * amount rules. The RPC enforces the same rules again in the database.
 */
async function validateTransfer(
  client: any,
  targetUserId: string,
  args: Record<string, any>
): Promise<{ amount: number; fee: number; date: string | null }> {
  if (!args.from_account_id || !args.to_account_id) {
    throw new Error('from_account_id and to_account_id are required for an account transfer');
  }
  if (args.from_account_id === args.to_account_id) {
    throw new Error('Transfer source and destination accounts must differ');
  }
  const amount = Number(args.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Transfer amount must be greater than zero');
  }
  const fee = args.fee === undefined || args.fee === null ? 0 : Number(args.fee);
  if (!Number.isFinite(fee) || fee < 0) {
    throw new Error('Transfer fee cannot be negative');
  }
  let date: string | null = null;
  if (args.date !== undefined && args.date !== null) {
    const parsed = new Date(args.date);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid transfer date format: "${args.date}". Must be a valid ISO date/time.`);
    }
    date = parsed.toISOString();
  }
  const from = await resolveOwnedAccount(client, targetUserId, args.from_account_id, {
    requireActive: true,
  });
  const to = await resolveOwnedAccount(client, targetUserId, args.to_account_id, {
    requireActive: true,
  });
  if (from.currency.toUpperCase() !== to.currency.toUpperCase()) {
    throw new Error(
      'Transfer accounts must share a currency; record cross-currency moves as separate entries with the applied rate'
    );
  }
  return { amount, fee, date };
}

export function registerAccountTools(server: McpServer, config: ServerConfig) {
  server.tool(
    'list_accounts',
    'List unified FinTrack accounts (cash, bank, and e-wallet) with current_balance, balance_source, and balance_as_of from account_balances. Bank balance = latest statement closing balance plus manual cash flow after that statement month; cash/e-wallet = opening balance plus ledger. Custodial accounts (include_in_net_worth=false) are listed but must not count toward personal net worth.',
    {
      type: z.enum(['cash', 'bank', 'ewallet']).optional().describe('Filter by account type'),
      status: z.enum(['active', 'closed', 'all']).optional().describe('Filter by status. Defaults to active.'),
      currency: z.string().regex(/^[A-Za-z]{3}$/).optional().describe('Filter by currency code'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        let query = client.from('accounts').select('*', { count: 'exact' });
        query = ensureUserFilter(query, config, args.user_id);
        if (args.type) query = query.eq('type', args.type);
        const status = args.status ?? 'active';
        if (status !== 'all') query = query.eq('status', status);
        if (args.currency) query = query.eq('currency', args.currency.toUpperCase());

        const { data, count, error } = await query
          .order('sort_order', { ascending: true })
          .order('display_name', { ascending: true });
        if (error) throw error;

        const targetUserId = resolveTargetUserId(config, args.user_id);
        const accounts = data || [];
        const balances = await fetchAccountBalances(
          client,
          targetUserId,
          accounts.map((account: any) => account.id)
        );

        return formatSuccessResponse({
          accounts: accounts.map((account: any) => {
            const balance = balances.get(account.id);
            return {
              ...account,
              current_balance: balance?.current_balance ?? null,
              balance_source: balance?.balance_source ?? null,
              balance_as_of: balance?.balance_as_of ?? null,
            };
          }),
          pagination: { totalCount: count ?? accounts.length },
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'create_account',
    'Create a cash, bank, or e-wallet account. Only account_last4 may be stored; never send a full account number. Custodial accounts default to include_in_net_worth=false.',
    {
      type: z.enum(['cash', 'bank', 'ewallet']).describe('Account type'),
      ...accountFields,
      display_name: z.string().min(1).describe('Account label, e.g. "Jenius Rupiah" or "BSI Dana Amanah"'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        const payload = normalizeCreate(args, targetUserId);

        const { data, error } = await client
          .from('accounts')
          .insert(payload)
          .select()
          .single();
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Account created successfully',
          account: data,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'update_account',
    'Update an owned account. Account type cannot be changed; archive and recreate instead. Renaming display_name does not rewrite historical bank_name/payment_method snapshots.',
    {
      id: z.string().uuid().describe('UUID of the account to update'),
      ...accountFields,
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        const existing = await resolveOwnedAccount(client, targetUserId, args.id);

        const updatePayload: Record<string, any> = {};
        for (const field of Object.keys(accountFields)) {
          if ((args as Record<string, any>)[field] !== undefined) {
            updatePayload[field] = (args as Record<string, any>)[field];
          }
        }
        if (Object.keys(updatePayload).length === 0) {
          throw new Error('No update fields provided. Specify at least one field to update.');
        }
        if (existing.type === 'cash') updatePayload.institution_name = null;
        else if (updatePayload.institution_name !== undefined) {
          updatePayload.institution_name = updatePayload.institution_name?.trim() || null;
        }
        if (updatePayload.display_name !== undefined) updatePayload.display_name = updatePayload.display_name.trim();
        if (updatePayload.account_last4 !== undefined) {
          updatePayload.account_last4 = updatePayload.account_last4?.trim() || null;
        }
        if (updatePayload.currency !== undefined) updatePayload.currency = updatePayload.currency.toUpperCase();
        if (updatePayload.owner_label !== undefined) {
          updatePayload.owner_label = updatePayload.owner_label?.trim() || null;
        }

        validateAccountState({ ...existing, ...updatePayload });

        const { data: updated, error } = await client
          .from('accounts')
          .update(updatePayload)
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .select()
          .single();
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Account updated successfully',
          account: updated,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'archive_account',
    'Archive an owned account by setting status=closed and is_default=false. History is preserved; the account is never deleted.',
    {
      id: z.string().uuid().describe('UUID of the account to archive'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        const existing = await resolveOwnedAccount(client, targetUserId, args.id);

        if (existing.status === 'closed') {
          return formatSuccessResponse({
            message: 'Account already archived',
            already_archived: true,
            account: existing,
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
          message: 'Account archived successfully',
          already_archived: false,
          account: archived,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'create_account_transfer',
    'Move money between two owned active accounts of the same currency, atomically via RPC: one outgoing and one incoming cash_flow leg sharing a transfer_group_id (main_category "Transfer Antar Akun"). Analytics and cash flow summaries exclude both legs, so a transfer is neither income nor expense. An optional fee is recorded as a separate expense (Biaya Transfer) on the source account and does count as expense. Cross-currency moves are rejected; record them as separate entries with the applied rate.',
    { ...transferFields },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        const { amount, fee, date } = await validateTransfer(client, targetUserId, args);

        const { data, error } = await client.rpc('create_account_transfer', {
          p_user_id: targetUserId,
          p_from_account_id: args.from_account_id,
          p_to_account_id: args.to_account_id,
          p_amount: amount,
          p_date: date,
          p_description: args.description?.trim() || null,
          p_fee: fee,
        });
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Account transfer created successfully',
          transfer: data,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'update_account_transfer',
    'Replace an existing transfer (identified by transfer_group_id) atomically via RPC with new source/destination/amount/fee/date/description. Both legs and the fee expense are rewritten together; leg row ids may change, transfer_group_id stays the same. Analytics exclude the legs; the fee remains a separate expense. Use this instead of editing transfer rows through update_cash_flow_entry.',
    {
      transfer_group_id: z.string().uuid().describe('UUID of the transfer group to replace'),
      ...transferFields,
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        if (!args.transfer_group_id) {
          throw new Error('transfer_group_id is required to update an account transfer');
        }
        const { amount, fee, date } = await validateTransfer(client, targetUserId, args);

        const { data, error } = await client.rpc('update_account_transfer', {
          p_user_id: targetUserId,
          p_transfer_group_id: args.transfer_group_id,
          p_from_account_id: args.from_account_id,
          p_to_account_id: args.to_account_id,
          p_amount: amount,
          p_date: date,
          p_description: args.description?.trim() || null,
          p_fee: fee,
        });
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Account transfer updated successfully',
          transfer: data,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'delete_account_transfer',
    'Delete a whole transfer by transfer_group_id atomically via RPC: both legs and the fee expense row are removed together. Use this instead of delete_cash_flow_entry on a single transfer leg.',
    {
      transfer_group_id: z.string().uuid().describe('UUID of the transfer group to delete'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        if (!args.transfer_group_id) {
          throw new Error('transfer_group_id is required to delete an account transfer');
        }

        const { data, error } = await client.rpc('delete_account_transfer', {
          p_user_id: targetUserId,
          p_transfer_group_id: args.transfer_group_id,
        });
        if (error) throw error;

        return formatSuccessResponse({
          message: 'Account transfer deleted successfully',
          transfer: data,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );
}
