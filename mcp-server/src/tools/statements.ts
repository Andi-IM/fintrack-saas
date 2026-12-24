import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ServerConfig } from '../config.js';
import { getSupabaseClient, ensureUserFilter, resolveTargetUserId } from '../db/client.js';
import { formatSuccessResponse, formatErrorResponse } from '../utils/errors.js';
import {
  decodeBase64Attachment,
  readConfinedFile,
  requireMediaKind,
} from '../utils/image-path.js';
import {
  assertOwnedStorageObject,
  buildStorageObjectPath,
  removeOwnedStorageObject,
  removeUploadedObject,
  resolveOwnedRecordFilePath,
} from '../utils/storage-ownership.js';
import { resolveOwnedAccount, statementBankName } from '../utils/account-ownership.js';

function normalizeStatementPeriod(input: string): string {
  const trimmed = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    return `${trimmed}-01`;
  }
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}-01`;
  }
  return `${new Date().toISOString().slice(0, 7)}-01`;
}

export function registerStatementTools(server: McpServer, config: ServerConfig) {
  server.tool(
    'list_bank_statements',
    'List all uploaded bank statements with period, balances, and item counts.',
    {
      bank_name: z.string().optional().describe('Filter by legacy bank_name snapshot'),
      account_id: z.string().uuid().optional().describe('Filter by owned bank account UUID'),
      limit: z.number().int().min(1).max(100).default(20).describe('Max results to return'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        let query = client.from('bank_statements').select('*');

        query = ensureUserFilter(query, config, args.user_id);
        if (args.account_id) {
          const targetUserId = resolveTargetUserId(config, args.user_id);
          await resolveOwnedAccount(client, targetUserId, args.account_id, { requireType: 'bank' });
          query = query.eq('account_id', args.account_id);
        }

        if (args.bank_name) {
          query = query.ilike('bank_name', `%${args.bank_name}%`);
        }

        const { data, error } = await query
          .order('created_at', { ascending: false })
          .limit(args.limit);

        if (error) throw error;

        return formatSuccessResponse({
          statements: data || [],
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'get_statement_mutations',
    'Retrieve mutation line items parsed from a specific bank statement.',
    {
      statement_id: z.string().uuid().describe('The UUID of the bank statement'),
      type: z.enum(['CR', 'DB', 'income', 'expense']).optional().describe('Filter by CR/income or DB/expense'),
      search: z.string().optional().describe('Search keyword in mutation description'),
      limit: z.number().int().min(1).max(200).default(50).describe('Max items to fetch'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        const { data: parentStatement, error: parentErr } = await client
          .from('bank_statements')
          .select('id')
          .eq('id', args.statement_id)
          .eq('user_id', targetUserId)
          .single();

        if (parentErr || !parentStatement) {
          throw new Error(`Bank statement not found or not owned by user: ${args.statement_id}`);
        }

        let query = client
          .from('bank_statement_items')
          .select('*')
          .eq('statement_id', args.statement_id);

        if (args.type) {
          const mappedType = args.type === 'CR' ? 'income' : args.type === 'DB' ? 'expense' : args.type;
          query = query.eq('type', mappedType);
        }
        if (args.search) {
          query = query.ilike('description', `%${args.search}%`);
        }

        const { data, error } = await query
          .order('date', { ascending: true })
          .limit(args.limit);

        if (error) throw error;

        const formattedItems = (data || []).map((item: any) => ({
          ...item,
          transaction_time: item.date,
        }));

        return formatSuccessResponse({
          statement_id: args.statement_id,
          count: formattedItems.length,
          items: formattedItems,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'create_bank_statement',
    'Import a bank statement header and its mutation line items with optional PDF upload to Supabase Storage, synchronizing items to cash flow. account_id is required: select or create the owned active bank account first (one statement per account per period). bank_name is only an optional legacy snapshot.',
    {
      bank_name: z.string().min(1).optional().describe('Optional legacy bank name snapshot. Defaults to the account display_name when omitted.'),
      account_id: z.string().uuid().describe('Required owned active bank account UUID'),
      statement_period: z.string().describe('Statement period in YYYY-MM-DD or YYYY-MM format (e.g. "2026-07-01")'),
      opening_balance: z.number().default(0).describe('Opening / initial balance in IDR'),
      closing_balance: z.number().default(0).describe('Closing / final balance in IDR'),
      total_items: z.number().int().optional().describe('Total transaction items in the statement'),
      pdf_base64: z.string().optional().describe('Base64-encoded PDF document (max 10 MiB, validated by content) to upload to Supabase Storage'),
      file_base64: z.string().optional().describe('Alias for pdf_base64'),
      local_file_path: z.string().optional().describe('Local PDF path on disk to upload (confined to the configured image directory)'),
      file_path: z.string().optional().describe('Local PDF path on disk to upload (confined to the configured image directory). Use storage_path for an object already in Supabase Storage.'),
      file_name: z.string().optional().describe('Original filename hint (the stored extension is derived from the validated file content)'),
      storage_path: z.string().optional().describe('Existing Supabase Storage object key under the configured user folder (must already exist in the statements bucket)'),
      items: z
        .array(
          z.object({
            date: z.string().optional().describe('Transaction date (ISO UTC e.g. "2026-07-13T16:06:42+00:00" or "2026-07-13")'),
            transaction_time: z.string().optional().describe('Transaction timestamp with hour/minute precision (e.g. "2026-07-13T16:06:42Z")'),
            description: z.string().min(1).describe('Transaction description / counterparty'),
            amount: z.number().positive().describe('Transaction amount (must be positive number)'),
            type: z.enum(['income', 'expense', 'CR', 'DB']).describe('Direction: income / CR or expense / DB'),
            category: z.string().optional().describe('Optional category classification'),
            metadata: z.record(z.any()).optional().describe('Optional JSON metadata'),
            balance: z.number().optional().describe('Running balance after transaction'),
          })
        )
        .optional()
        .default([])
        .describe('List of mutation items parsed from the bank statement'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      const client = getSupabaseClient(config);
      let uploadedKey: string | null = null;
      let persisted = false;
      try {
        const targetUserId = resolveTargetUserId(config, args.user_id);
        if (!args.account_id) {
          throw new Error(
            'account_id is required for new bank statements; select or create the bank account during review'
          );
        }
        const account = await resolveOwnedAccount(client, targetUserId, args.account_id, {
          requireActive: true,
          requireType: 'bank',
        });
        const resolvedBankName = args.bank_name?.trim() || statementBankName(account);
        const normalizedPeriod = normalizeStatementPeriod(args.statement_period);
        const totalItemsCount = args.total_items ?? (args.items || []).length;

        let supabaseStoragePath: string | null = null;
        let signedFileUrl: string | null = null;

        // 1. Existing storage path must be canonical and present in the bucket
        if (args.storage_path) {
          await assertOwnedStorageObject(client, 'statements', targetUserId, args.storage_path);
          supabaseStoragePath = args.storage_path;
        }

        const candidateLocalPath = args.local_file_path || args.file_path;
        const base64Input = args.pdf_base64 || args.file_base64;

        // 2. Upload PDF file if Base64 is provided
        if (!supabaseStoragePath && base64Input && base64Input.trim().length > 0) {
          const fileBuffer = decodeBase64Attachment(base64Input, 'pdf_base64');
          const media = requireMediaKind(fileBuffer, ['pdf'], 'Bank statement attachment');
          const storagePath = buildStorageObjectPath(targetUserId, resolvedBankName, media);

          const { error: uploadError } = await client.storage
            .from('statements')
            .upload(storagePath, fileBuffer, {
              contentType: media.mime,
              upsert: false,
            });

          if (uploadError) {
            throw new Error(`Failed to upload bank statement PDF to Supabase Storage: ${uploadError.message}`);
          }

          uploadedKey = storagePath;
          supabaseStoragePath = storagePath;
        } else if (!supabaseStoragePath && candidateLocalPath) {
          const fileBuffer = readConfinedFile(candidateLocalPath);
          const media = requireMediaKind(fileBuffer, ['pdf'], 'Bank statement attachment');
          const storagePath = buildStorageObjectPath(targetUserId, resolvedBankName, media);

          const { error: uploadError } = await client.storage
            .from('statements')
            .upload(storagePath, fileBuffer, {
              contentType: media.mime,
              upsert: false,
            });

          if (uploadError) {
            throw new Error(`Failed to upload bank statement file to Supabase Storage: ${uploadError.message}`);
          }

          uploadedKey = storagePath;
          supabaseStoragePath = storagePath;
        }

        // Generate signed URL only for an owned, existing storage path
        if (supabaseStoragePath) {
          try {
            const { data: signedData } = await client.storage
              .from('statements')
              .createSignedUrl(supabaseStoragePath, 3600);
            if (signedData?.signedUrl) {
              signedFileUrl = signedData.signedUrl;
            }
          } catch {}
        }

        const preparedItems = (args.items || []).map((item) => ({
          ...item,
          date: item.transaction_time || item.date || new Date().toISOString(),
        }));

        // 3. PostgreSQL RPC create_bank_statement_with_items is the write path.
        // Only a missing function (MCP deployed before the migration) falls
        // back to the client-side insert below; real RPC errors such as a
        // duplicate account+period must surface, not be retried as an insert.
        const { data: rpcData, error: rpcErr } = await client.rpc('create_bank_statement_with_items', {
          p_user_id: targetUserId,
          p_bank_name: resolvedBankName,
          p_account_id: account.id,
          p_statement_period: normalizedPeriod,
          p_opening_balance: args.opening_balance ?? 0,
          p_closing_balance: args.closing_balance ?? 0,
          p_total_items: totalItemsCount,
          p_file_path: supabaseStoragePath,
          p_items: preparedItems,
        });

        if (rpcErr) {
          const code = String((rpcErr as any).code || '');
          const message = String((rpcErr as any).message || '');
          const functionMissing = code === 'PGRST202' || code === '42883' || /could not find the function|function .* does not exist/i.test(message);
          if (!functionMissing) throw rpcErr;
        } else if (rpcData && rpcData.statement_id) {
          persisted = true;
          return formatSuccessResponse({
            message: 'Bank statement and mutation items imported successfully via RPC',
            statement_id: rpcData.statement_id,
            account_id: rpcData.account_id ?? account.id,
            total_items: rpcData.total_items ?? totalItemsCount,
            file_path: supabaseStoragePath,
            signed_file_url: signedFileUrl,
            items: (rpcData.items || []).map((item: any) => ({ ...item, transaction_time: item.date })),
          });
        }

        // 4. Client-side insert fallback (RPC function missing only)
        const { data: statement, error: statementErr } = await client
          .from('bank_statements')
          .insert({
            user_id: targetUserId,
            account_id: account.id,
            bank_name: resolvedBankName,
            statement_period: normalizedPeriod,
            opening_balance: args.opening_balance ?? 0,
            closing_balance: args.closing_balance ?? 0,
            file_path: supabaseStoragePath,
            total_items: totalItemsCount,
          })
          .select()
          .single();

        if (statementErr) throw statementErr;
        persisted = true;

        const insertedItems: any[] = [];
        if (preparedItems.length > 0) {
          const mappedItems = preparedItems.map((item) => {
            const isIncome = item.type === 'income' || item.type === 'CR';
            return {
              statement_id: statement.id,
              date: item.date,
              description: item.description,
              amount: item.amount,
              type: isIncome ? 'income' : 'expense',
              category: item.category || (isIncome ? 'Pendapatan (Income)' : 'Kebutuhan (Needs)'),
              metadata: item.metadata || null,
              balance: item.balance ?? null,
            };
          });

          const CHUNK_SIZE = 100;
          for (let i = 0; i < mappedItems.length; i += CHUNK_SIZE) {
            const chunk = mappedItems.slice(i, i + CHUNK_SIZE);
            const { data: chunkData, error: itemsErr } = await client
              .from('bank_statement_items')
              .insert(chunk)
              .select();

            if (itemsErr) {
              try {
                await client
                  .from('bank_statements')
                  .delete()
                  .eq('id', statement.id)
                  .eq('user_id', targetUserId);
              } catch {}
              persisted = false;
              throw new Error(`Failed inserting mutation items chunk [${i}..${i + chunk.length}]: ${itemsErr.message}`);
            }
            if (chunkData) insertedItems.push(...chunkData);
          }
        }

        return formatSuccessResponse({
          message: 'Bank statement and mutation items imported successfully',
          statement_id: statement.id,
          account_id: statement.account_id ?? account.id,
          statement,
          total_items: insertedItems.length,
          file_path: supabaseStoragePath,
          signed_file_url: signedFileUrl,
          items: insertedItems.map((item) => ({ ...item, transaction_time: item.date })),
        });
      } catch (err) {
        if (uploadedKey && !persisted) {
          await removeUploadedObject(client, 'statements', uploadedKey);
        }
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'create_bank_statement_item',
    'Add mutation items to an existing bank statement, synchronizing them with cash flow.',
    {
      statement_id: z.string().uuid().describe('Target bank statement UUID'),
      items: z
        .array(
          z.object({
            date: z.string().optional().describe('Transaction date (ISO UTC e.g. "2026-07-13T16:06:42+00:00" or "2026-07-13")'),
            transaction_time: z.string().optional().describe('Transaction timestamp with hour/minute precision (e.g. "2026-07-13T16:06:42Z")'),
            description: z.string().min(1).describe('Transaction description / counterparty'),
            amount: z.number().positive().describe('Transaction amount (must be positive number)'),
            type: z.enum(['income', 'expense', 'CR', 'DB']).describe('Direction: income / CR or expense / DB'),
            category: z.string().optional().describe('Optional category classification'),
            metadata: z.record(z.any()).optional().describe('Optional JSON metadata'),
            balance: z.number().optional().describe('Running balance after transaction'),
          })
        )
        .min(1)
        .describe('List of mutation items to add'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // Verify statement exists and belongs to user
        const { data: stmt, error: stmtErr } = await client
          .from('bank_statements')
          .select('id, user_id, total_items')
          .eq('id', args.statement_id)
          .eq('user_id', targetUserId)
          .single();

        if (stmtErr || !stmt) {
          throw new Error(`Bank statement not found or not owned by user: ${args.statement_id}`);
        }

        const mappedItems = args.items.map((item) => {
          const isIncome = item.type === 'income' || item.type === 'CR';
          return {
            statement_id: args.statement_id,
            date: item.transaction_time || item.date || new Date().toISOString(),
            description: item.description,
            amount: item.amount,
            type: isIncome ? 'income' : 'expense',
            category: item.category || (isIncome ? 'Pendapatan (Income)' : 'Kebutuhan (Needs)'),
            metadata: item.metadata || null,
            balance: item.balance ?? null,
          };
        });

        const { data: insertedData, error: insErr } = await client
          .from('bank_statement_items')
          .insert(mappedItems)
          .select();

        if (insErr) throw insErr;

        // Update total_items count on parent bank statement
        const newTotal = (stmt.total_items || 0) + (insertedData || []).length;
        await client
          .from('bank_statements')
          .update({ total_items: newTotal })
          .eq('id', args.statement_id)
          .eq('user_id', targetUserId);

        return formatSuccessResponse({
          message: 'Bank statement mutation items added successfully',
          statement_id: args.statement_id,
          total_items: (insertedData || []).length,
          items: (insertedData || []).map((item) => ({ ...item, transaction_time: item.date })),
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'get_statement_file_url',
    'Generate a temporary signed URL to view or download a bank statement PDF from Supabase Storage.',
    {
      statement_id: z.string().uuid().optional().describe('UUID of the bank statement'),
      file_path: z.string().optional().describe('Storage file_path of the statement (if known)'),
      expires_in: z.number().int().min(60).max(86400).default(3600).describe('URL expiry time in seconds (default 3600 / 1 hour)'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        if (!args.statement_id && !args.file_path) {
          throw new Error('Either statement_id or file_path must be provided');
        }

        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);
        const targetFilePath = await resolveOwnedRecordFilePath(client, {
          table: 'bank_statements',
          userId: targetUserId,
          label: 'Bank statement',
          id: args.statement_id,
          filePath: args.file_path,
        });

        const { data: signedData, error: signError } = await client.storage
          .from('statements')
          .createSignedUrl(targetFilePath, args.expires_in);

        if (signError) throw signError;

        return formatSuccessResponse({
          statement_id: args.statement_id,
          file_path: targetFilePath,
          signed_url: signedData.signedUrl,
          expires_in: args.expires_in,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'update_bank_statement',
    'Update an existing bank statement header (account, statement period, opening balance, closing balance). account_id can move the statement to another owned bank account but can never be unlinked to null; bank_name is a legacy snapshot set from the account.',
    {
      id: z.string().uuid().describe('UUID of the bank statement to update'),
      bank_name: z.string().min(1).optional().describe('Legacy bank name snapshot. Only accepted together with account_id, and then the account display_name snapshot wins.'),
      account_id: z.string().uuid().optional().describe('Owned bank account UUID. Null/unlink is rejected: every statement must reference an account.'),
      statement_period: z.string().optional().describe('New statement period (YYYY-MM-DD or YYYY-MM)'),
      opening_balance: z.number().optional().describe('New opening balance'),
      closing_balance: z.number().optional().describe('New closing balance'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. Verify existence and ownership
        const { data: existing, error: existErr } = await client
          .from('bank_statements')
          .select('*')
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .single();

        if (existErr || !existing) {
          throw new Error(`Bank statement not found or not owned by user: ${args.id}`);
        }

        // 2. Prepare update payload. account_id is NOT NULL: it may move to
        // another owned bank account, never unlink to null.
        const updatePayload: Record<string, any> = {};
        if (args.account_id !== undefined) {
          if (args.account_id === null) {
            throw new Error(
              'account_id cannot be unlinked to null; every bank statement must reference an owned bank account'
            );
          }
          const account = await resolveOwnedAccount(client, targetUserId, args.account_id, {
            requireActive: existing.account_id !== args.account_id,
            requireType: 'bank',
          });
          updatePayload.account_id = account.id;
          updatePayload.bank_name = statementBankName(account);
        } else if (args.bank_name !== undefined) {
          if (existing.account_id) {
            throw new Error('bank_name is an account snapshot for linked statements; pass account_id to change the account (unlinking account_id is not allowed)');
          }
          updatePayload.bank_name = args.bank_name;
        }
        if (args.statement_period !== undefined) updatePayload.statement_period = normalizeStatementPeriod(args.statement_period);
        if (args.opening_balance !== undefined) updatePayload.opening_balance = args.opening_balance;
        if (args.closing_balance !== undefined) updatePayload.closing_balance = args.closing_balance;

        if (Object.keys(updatePayload).length === 0) {
          throw new Error('No update fields provided. Specify at least one field to update.');
        }

        const { data: updated, error: updateErr } = await client
          .from('bank_statements')
          .update(updatePayload)
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .select()
          .single();

        if (updateErr) throw updateErr;

        return formatSuccessResponse({
          message: 'Bank statement header updated successfully',
          statement: updated,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'delete_bank_statement',
    'Delete a bank statement, all of its mutation line items, associated cash flow records, and optional storage PDF file.',
    {
      id: z.string().uuid().describe('UUID of the bank statement to delete'),
      delete_file: z.boolean().default(true).describe('Also remove statement PDF file from Supabase Storage (default: true)'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. Verify existence and ownership
        const { data: statement, error: findErr } = await client
          .from('bank_statements')
          .select('id, user_id, bank_name, statement_period, file_path, total_items')
          .eq('id', args.id)
          .eq('user_id', targetUserId)
          .single();

        if (findErr || !statement) {
          throw new Error(`Bank statement not found or not owned by user: ${args.id}`);
        }

        // 2. Delete all items for this statement
        // Note: DB trigger sync_bank_statement_item_to_cash_flow() handles deleting linked cash_flow entries on DELETE!
        const { data: deletedItems, error: itemsDelErr } = await client
          .from('bank_statement_items')
          .delete()
          .eq('statement_id', args.id)
          .select('id, cash_flow_id');

        if (itemsDelErr) throw itemsDelErr;

        // 3. Delete the bank statement record
        const { error: stmtDelErr } = await client
          .from('bank_statements')
          .delete()
          .eq('id', args.id)
          .eq('user_id', targetUserId);

        if (stmtDelErr) throw stmtDelErr;

        // 4. Optionally remove PDF from storage (owned, non-shared objects only)
        let fileRemoved = false;
        let storageWarning: string | undefined;
        if (args.delete_file !== false && statement.file_path) {
          const removal = await removeOwnedStorageObject(client, {
            bucket: 'statements',
            table: 'bank_statements',
            userId: targetUserId,
            filePath: statement.file_path,
          });
          fileRemoved = removal.removed;
          storageWarning = removal.warning;
        }

        return formatSuccessResponse({
          message: 'Bank statement and all associated mutation items deleted successfully',
          deleted_statement_id: args.id,
          bank_name: statement.bank_name,
          statement_period: statement.statement_period,
          mutations_deleted_count: (deletedItems || []).length,
          file_removed_from_storage: fileRemoved,
          ...(storageWarning ? { storage_warning: storageWarning } : {}),
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'update_statement_mutation',
    'Update an existing bank statement mutation item (date, description, amount, type, category, balance). Changes automatically synchronize to linked cash flow.',
    {
      id: z.string().uuid().describe('UUID of the bank_statement_item to update'),
      date: z.string().optional().describe('New transaction date in ISO format'),
      transaction_time: z.string().optional().describe('New transaction time in ISO format (e.g. 2026-10-03T14:30:00Z) with hour/minute precision'),
      description: z.string().min(1).optional().describe('New description / counterparty'),
      amount: z.number().positive().optional().describe('New amount (must be positive number)'),
      type: z.enum(['income', 'expense', 'CR', 'DB']).optional().describe('Direction: income / CR or expense / DB'),
      category: z.string().optional().describe('New category classification'),
      balance: z.number().optional().describe('New running balance after transaction'),
      metadata: z.record(z.any()).optional().describe('New JSON metadata'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. Verify existence and ownership via inner join with bank_statements
        const { data: itemData, error: itemErr } = await client
          .from('bank_statement_items')
          .select('*, bank_statements!inner(user_id)')
          .eq('id', args.id)
          .single();

        if (itemErr || !itemData || (itemData as any).bank_statements?.user_id !== targetUserId) {
          throw new Error(`Bank statement mutation item not found or not owned by user: ${args.id}`);
        }

        // 2. Prepare update payload
        const updatePayload: Record<string, any> = {};
        const resolvedDate = args.transaction_time || args.date;
        if (resolvedDate !== undefined) updatePayload.date = resolvedDate;
        if (args.description !== undefined) updatePayload.description = args.description;
        if (args.amount !== undefined) updatePayload.amount = args.amount;
        if (args.type !== undefined) {
          updatePayload.type = (args.type === 'CR' || args.type === 'income') ? 'income' : 'expense';
        }
        if (args.category !== undefined) updatePayload.category = args.category;
        if (args.balance !== undefined) updatePayload.balance = args.balance;
        if (args.metadata !== undefined) updatePayload.metadata = args.metadata;

        if (Object.keys(updatePayload).length === 0) {
          throw new Error('No update fields provided. Specify at least one field to update.');
        }

        // Updating bank_statement_items will automatically trigger trg_sync_bank_statement_item_update
        // which synchronizes changes directly to the linked cash_flow entry!
        const { data: updatedItem, error: updateErr } = await client
          .from('bank_statement_items')
          .update(updatePayload)
          .eq('id', args.id)
          .select()
          .single();

        if (updateErr) throw updateErr;

        return formatSuccessResponse({
          message: 'Bank statement mutation item updated successfully and synchronized to cash flow',
          item: {
            ...updatedItem,
            transaction_time: updatedItem.date,
          },
          cash_flow_id: updatedItem.cash_flow_id,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );

  server.tool(
    'delete_statement_mutation',
    'Delete a specific bank statement mutation item. Associated cash flow record is automatically cleaned up and statement item count decremented.',
    {
      id: z.string().uuid().describe('UUID of the bank_statement_item to delete'),
      user_id: z.string().optional().describe('Optional assertion; must match the configured FINTRACK_USER_ID'),
    },
    async (args) => {
      try {
        const client = getSupabaseClient(config);
        const targetUserId = resolveTargetUserId(config, args.user_id);

        // 1. Verify existence and ownership
        const { data: itemData, error: itemErr } = await client
          .from('bank_statement_items')
          .select('id, statement_id, cash_flow_id, description, amount, bank_statements!inner(id, user_id, total_items)')
          .eq('id', args.id)
          .single();

        if (itemErr || !itemData || (itemData as any).bank_statements?.user_id !== targetUserId) {
          throw new Error(`Bank statement mutation item not found or not owned by user: ${args.id}`);
        }

        const parentStmt = (itemData as any).bank_statements;

        // 2. Delete mutation item
        // DB trigger sync_bank_statement_item_to_cash_flow() handles deleting linked cash_flow entry on DELETE!
        const { error: delErr } = await client
          .from('bank_statement_items')
          .delete()
          .eq('id', args.id);

        if (delErr) throw delErr;

        // 3. Decrement total_items on parent statement
        if (parentStmt && parentStmt.id) {
          const newTotal = Math.max(0, (parentStmt.total_items || 1) - 1);
          await client
            .from('bank_statements')
            .update({ total_items: newTotal })
            .eq('id', parentStmt.id)
            .eq('user_id', targetUserId);
        }

        return formatSuccessResponse({
          message: 'Bank statement mutation item deleted successfully and cash flow synchronized',
          deleted_item_id: args.id,
          statement_id: itemData.statement_id,
          cash_flow_id: itemData.cash_flow_id,
        });
      } catch (err) {
        return formatErrorResponse(err);
      }
    }
  );
}

