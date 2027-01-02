import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ServerConfig } from '../config.js';
import { getSupabaseClient, ensureUserFilter, resolveTargetUserId } from '../db/client.js';
import { formatSuccessResponse, formatErrorResponse } from '../utils/errors.js';
import {
  TRANSFER_MAIN_CATEGORY,
  cashFlowPaymentMethod,
  isInternalTransferLeg,
  resolveOwnedAccount,
} from '../utils/account-ownership.js';

function assertNotTransferRow(row: { transfer_group_id?: unknown }, action: string) {
  if (row.transfer_group_id) {
    throw new Error(
      `This cash flow entry belongs to transfer group ${row.transfer_group_id}; ` +
        `${action} the whole transfer with update_account_transfer or delete_account_transfer instead`
    );
  }
}

export function registerCashFlowTools(server: McpServer, config: ServerConfig) {
  server.tool(
    'list_cash_flow',
    'List cash flow entries with precise transaction time, pagination, date filters, and search capabilities.',
    {
      page: z.number().int().min(1).default(1).describe('Page number, defaults to 1'),
      limit: z.number().int().min(1).max(100).default(20).describe('Items per page, max 100'),
      date_from: z.string().optional().describe('Filter start date in ISO format YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ'),
      date_to: z.string().optional().describe('Filter end date in ISO format YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ'),
      category: z.string().optional().describe('Filter by main category name'),
      payment_method: z.string().optional().describe('Filter by legacy payment method snapshot'),
      account_id: z.string().uuid().optional().describe('Filter by owned account UUID'),
      search: z.string().optional().describe('Search in description'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const offset = (args.page - 1) * args.limit;

        let query = client
          .from('cash_flow')
          .select('*', { count: 'exact' });

        query = ensureUserFilter(query, config, args.user_id);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        if (args.account_id) {
          await resolveOwnedAccount(client, targetUserId, args.account_id);
          query = query.eq('account_id', args.account_id);
        }

        if (args.date_from) {
          query = query.gte('date', args.date_from);
        }
        if (args.date_to) {
          // If YYYY-MM-DD format, extend to end of day to avoid excluding midday transactions
          const endBoundary = args.date_to.includes('T') ? args.date_to : `${args.date_to}T23:59:59.999Z`;
          query = query.lte('date', endBoundary);
        }
        if (args.category) {
          query = query.ilike('main_category', `%${args.category}%`);
        }
        if (args.payment_method) {
          query = query.eq('payment_method', args.payment_method);
        }
        if (args.search) {
          query = query.ilike('description', `%${args.search}%`);
        }

        const { data, count, error } = await query
          .order('date', { ascending: false })
          .range(offset, offset + args.limit - 1);

        if (error) throw error;

        const accountIds = [...new Set((data || []).map((row: any) => row.account_id).filter(Boolean))];
        const accountNames = new Map<string, string>();
        if (accountIds.length > 0) {
          const { data: accounts, error: accountsError } = await client
            .from('accounts')
            .select('id, display_name')
            .eq('user_id', targetUserId)
            .in('id', accountIds);
          if (accountsError) throw accountsError;
          for (const account of accounts || []) accountNames.set(account.id, account.display_name);
        }

        // Ensure transaction_time and created_at are explicitly surfaced with exact hour & minute
        const formattedEntries = (data || []).map((row: any) => ({
          ...row,
          account_display_name: row.account_id ? accountNames.get(row.account_id) ?? null : null,
          transaction_time: row.transaction_time || row.date,
          created_at: row.created_at || null,
        }));

        return formatSuccessResponse({
          entries: formattedEntries,
          pagination: {
            page: args.page,
            limit: args.limit,
            totalCount: count ?? 0,
            totalPages: Math.ceil((count ?? 0) / args.limit),
          },
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'create_cash_flow_entry',
    'Add a new income or expense cash flow transaction with full time precision. For moving money between accounts use create_account_transfer, not a manual "Transfer Antar Akun" entry.',
    {
      transaction_time: z
        .string()
        .optional()
        .describe('Exact transaction time in ISO format (e.g. "2026-10-03T14:30:00+07:00" or "2026-10-03T07:30:00Z"). Defaults to now() if omitted.'),
      date: z
        .string()
        .optional()
        .describe('Transaction date (YYYY-MM-DD or ISO timestamp). If provided without time, current time is preserved.'),
      main_category: z.string().min(1).describe('Primary category (e.g., Food, Salary, Utilities)'),
      sub_category: z.string().optional().describe('Optional sub-category'),
      description: z.string().optional().describe('Notes or description for transaction'),
      income: z.number().nonnegative().optional().describe('Income amount in IDR/currency, set 0 if expense'),
      expense: z.number().nonnegative().optional().describe('Expense amount in IDR/currency, set 0 if income'),
      payment_method: z.string().optional().describe('Legacy payment method snapshot. When account_id is provided, the account display_name snapshot wins.'),
      account_id: z.string().uuid().optional().describe('Owned cash/bank/e-wallet account UUID'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        if (args.main_category?.trim() === TRANSFER_MAIN_CATEGORY) {
          throw new Error(
            'Manual "Transfer Antar Akun" entries are not allowed; use create_account_transfer so both legs and the fee stay atomic and analytics exclude the legs'
          );
        }
        const now = new Date();
        const oneDayAhead = new Date(now.getTime() + 24 * 60 * 60 * 1000);

        let resolvedTime: Date;
        if (args.transaction_time) {
          resolvedTime = new Date(args.transaction_time);
          if (isNaN(resolvedTime.getTime())) {
            throw new Error(`Invalid transaction_time format: "${args.transaction_time}". Must be a valid ISO date/time.`);
          }
        } else if (args.date) {
          const dateTrimmed = args.date.trim();
          if (/^\d{4}-\d{2}-\d{2}$/.test(dateTrimmed)) {
            // Keep current hours/mins/secs of the day instead of midnight UTC
            const hours = String(now.getHours()).padStart(2, '0');
            const mins = String(now.getMinutes()).padStart(2, '0');
            const secs = String(now.getSeconds()).padStart(2, '0');
            resolvedTime = new Date(`${dateTrimmed}T${hours}:${mins}:${secs}`);
          } else {
            resolvedTime = new Date(dateTrimmed);
          }
          if (isNaN(resolvedTime.getTime())) {
            throw new Error(`Invalid date format: "${args.date}".`);
          }
        } else {
          resolvedTime = now;
        }

        // Validate future date constraint (<= now() + 1 day)
        if (resolvedTime.getTime() > oneDayAhead.getTime()) {
          throw new Error(`transaction_time cannot be more than 1 day in the future (received: ${resolvedTime.toISOString()})`);
        }

        const isoTimestamp = resolvedTime.toISOString();
        const account = args.account_id
          ? await resolveOwnedAccount(client, targetUserId, args.account_id, { requireActive: true })
          : null;

        const basePayload: any = {
          user_id: targetUserId,
          date: isoTimestamp,
          main_category: args.main_category,
          sub_category: args.sub_category ?? null,
          description: args.description ?? null,
          income: args.income ?? 0,
          expense: args.expense ?? 0,
          payment_method: account ? cashFlowPaymentMethod(account) : args.payment_method ?? null,
          account_id: account?.id ?? null,
        };

        // Try inserting with transaction_time first
        let data: any = null;
        const payloadWithTime = {
          ...basePayload,
          transaction_time: isoTimestamp,
        };

        const { data: resData, error: insertError } = await client
          .from('cash_flow')
          .insert(payloadWithTime)
          .select()
          .single();

        if (insertError) {
          // If transaction_time column is not yet present in DB migration, fallback to basePayload
          if (insertError.message.includes('transaction_time')) {
            const { data: fallbackData, error: fallbackError } = await client
              .from('cash_flow')
              .insert(basePayload)
              .select()
              .single();

            if (fallbackError) throw fallbackError;
            data = fallbackData;
          } else {
            throw insertError;
          }
        } else {
          data = resData;
        }

        return formatSuccessResponse({
          message: 'Cash flow entry created successfully with exact transaction time',
          entry: {
            ...data,
            transaction_time: data.transaction_time || data.date,
          },
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'get_cash_flow_summary',
    'Calculate aggregated total income, total expense, and net balance over a given date range without 1000-row limits. Internal transfer legs are excluded; the transfer fee remains an expense.',
    {
      date_from: z.string().optional().describe('Start date YYYY-MM-DD'),
      date_to: z.string().optional().describe('End date YYYY-MM-DD'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. First Attempt: PostgreSQL RPC public.get_cash_flow_summary
        // Computes directly inside Postgres (SUM, COUNT), bypassing 1000-row REST limits
        try {
          const { data: rpcData, error: rpcError } = await client.rpc('get_cash_flow_summary', {
            p_user_id: targetUserId,
            p_date_from: args.date_from ?? null,
            p_date_to: args.date_to ?? null,
          });

          if (!rpcError && Array.isArray(rpcData) && rpcData.length > 0) {
            const summaryRow = rpcData[0];
            return formatSuccessResponse({
              totalIncome: Number(summaryRow.total_income || 0),
              totalExpense: Number(summaryRow.total_expense || 0),
              netBalance: Number(summaryRow.net_balance || 0),
              transactionCount: Number(summaryRow.transaction_count || 0),
              period: {
                from: args.date_from || 'Beginning of records',
                to: args.date_to || 'Latest',
              },
              source: 'database_rpc',
            });
          }
        } catch {
          // If RPC is not found or fails, proceed to resilient client pagination fallback
        }

        // 2. Fallback: Full Pagination Loop (chunks of 1000)
        // Ensures users with >1000 records (e.g. 1,213 rows) are NEVER truncated
        const CHUNK_SIZE = 1000;
        let offset = 0;
        let totalIncome = 0;
        let totalExpense = 0;
        let totalCount = 0;
        let hasMore = true;

        while (hasMore) {
          let query = client
            .from('cash_flow')
            .select('income, expense, main_category, transfer_group_id')
            .eq('user_id', targetUserId)
            .order('id', { ascending: true })
            .range(offset, offset + CHUNK_SIZE - 1);

          if (args.date_from) {
            query = query.gte('date', args.date_from);
          }
          if (args.date_to) {
            query = query.lte('date', args.date_to);
          }

          const { data, error } = await query;
          if (error) throw error;

          const batch = data || [];
          for (const row of batch) {
            // Same exclusion as the RPC: transfer legs are neither income
            // nor expense; the fee leg keeps its expense category and counts.
            if (isInternalTransferLeg(row)) continue;
            totalCount += 1;
            totalIncome += Number(row.income || 0);
            totalExpense += Number(row.expense || 0);
          }

          if (batch.length < CHUNK_SIZE) {
            hasMore = false;
          } else {
            offset += CHUNK_SIZE;
          }
        }

        return formatSuccessResponse({
          totalIncome,
          totalExpense,
          netBalance: totalIncome - totalExpense,
          transactionCount: totalCount,
          period: {
            from: args.date_from || 'Beginning of records',
            to: args.date_to || 'Latest',
          },
          source: 'paginated_query',
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'update_cash_flow_entry',
    'Update an existing cash flow transaction entry (amount, category, description, payment method, or transaction time). Transfer rows are rejected: use update_account_transfer for the whole transfer group.',
    {
      id: z.string().uuid().describe('UUID of the cash_flow entry to update'),
      transaction_time: z
        .string()
        .optional()
        .describe('New transaction time in ISO format (e.g. "2026-10-03T14:30:00+07:00")'),
      date: z
        .string()
        .optional()
        .describe('New transaction date (YYYY-MM-DD or ISO timestamp)'),
      main_category: z.string().min(1).optional().describe('New primary category'),
      sub_category: z.string().nullable().optional().describe('New sub-category or null to clear'),
      description: z.string().nullable().optional().describe('New description or null to clear'),
      income: z.number().nonnegative().optional().describe('New income amount'),
      expense: z.number().nonnegative().optional().describe('New expense amount'),
      payment_method: z.string().nullable().optional().describe('New legacy payment method snapshot or null to clear. Ignored when account_id sets a snapshot.'),
      account_id: z.string().uuid().nullable().optional().describe('Owned account UUID, or null to unlink while keeping the historical payment_method snapshot'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. Verify existence and ownership
        const { data: existing, error: existErr } = await client
          .from('cash_flow')
          .select('id, user_id, date, transaction_time, account_id, payment_method, transfer_group_id, expense')
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .single();

        if (existErr || !existing) {
          throw new Error(`Cash flow entry not found or not owned by user: ${args.id}`);
        }
        assertNotTransferRow(existing, 'update');
        if (Number(existing.expense) < 0) {
          throw new Error(
            'Pengembalian dana tidak dapat diedit lewat formulir arus kas manual. Kelola dari catatan impor atau hapus transaksi.'
          );
        }
        if (args.main_category?.trim() === TRANSFER_MAIN_CATEGORY) {
          throw new Error(
            'Manual "Transfer Antar Akun" entries are not allowed; use create_account_transfer so both legs and the fee stay atomic and analytics exclude the legs'
          );
        }

        // 2. Prepare update payload
        const updatePayload: Record<string, any> = {};

        if (args.main_category !== undefined) updatePayload.main_category = args.main_category;
        if (args.sub_category !== undefined) updatePayload.sub_category = args.sub_category;
        if (args.description !== undefined) updatePayload.description = args.description;
        if (args.income !== undefined) updatePayload.income = args.income;
        if (args.expense !== undefined) updatePayload.expense = args.expense;
        if (args.payment_method !== undefined) updatePayload.payment_method = args.payment_method;
        if (args.account_id !== undefined) {
          if (args.account_id === null) {
            updatePayload.account_id = null;
          } else {
            const account = await resolveOwnedAccount(client, targetUserId, args.account_id, {
              requireActive: existing.account_id !== args.account_id,
            });
            updatePayload.account_id = account.id;
            updatePayload.payment_method = cashFlowPaymentMethod(account);
          }
        } else if (args.payment_method !== undefined && existing.account_id) {
          throw new Error('payment_method is an account snapshot for linked entries; pass account_id to change the account or account_id=null to unlink first');
        }

        if (args.transaction_time !== undefined || args.date !== undefined) {
          const rawTime = args.transaction_time || args.date;
          const resolvedTime = new Date(rawTime!);
          if (isNaN(resolvedTime.getTime())) {
            throw new Error(`Invalid date/time format: "${rawTime}". Must be a valid ISO date/time.`);
          }

          const oneDayAhead = new Date(Date.now() + 24 * 60 * 60 * 1000);
          if (resolvedTime.getTime() > oneDayAhead.getTime()) {
            throw new Error(`Transaction time cannot be more than 1 day in the future (received: ${resolvedTime.toISOString()})`);
          }

          const isoStr = resolvedTime.toISOString();
          updatePayload.transaction_time = isoStr;
          updatePayload.date = isoStr;
        }

        if (Object.keys(updatePayload).length === 0) {
          throw new Error('No update fields provided. Specify at least one field to update.');
        }

        const { data: updated, error: updateErr } = await client
          .from('cash_flow')
          .update(updatePayload)
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .select()
          .single();

        if (updateErr) throw updateErr;

        return formatSuccessResponse({
          message: 'Cash flow entry updated successfully',
          entry: {
            ...updated,
            transaction_time: updated.transaction_time || updated.date,
          },
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'delete_cash_flow_entry',
    'Delete a specific cash flow transaction entry by UUID. Transfer rows are rejected: use delete_account_transfer for the whole transfer group.',
    {
      id: z.string().uuid().describe('UUID of the cash_flow entry to delete'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. Verify existence and ownership
        const { data: existing, error: existErr } = await client
          .from('cash_flow')
          .select('id, user_id, description, income, expense, date, transfer_group_id')
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .single();

        if (existErr || !existing) {
          throw new Error(`Cash flow entry not found or not owned by user: ${args.id}`);
        }
        assertNotTransferRow(existing, 'delete');

        // 2. Perform deletion
        const { error: delErr } = await client
          .from('cash_flow')
          .delete()
          .eq('id', args.id)
          .eq('user_id', targetUserId);

        if (delErr) throw delErr;

        return formatSuccessResponse({
          message: 'Cash flow entry deleted successfully',
          deleted_id: args.id,
          entry: existing,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );
}

