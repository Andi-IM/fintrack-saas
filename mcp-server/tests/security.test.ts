import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadConfig, type ServerConfig } from '../src/config.js';
import { resolveTargetUserId } from '../src/db/client.js';
import { registerAnalyticsTools } from '../src/tools/analytics.js';
import { registerCashFlowTools } from '../src/tools/cashflow.js';
import { registerCashWalletTools } from '../src/tools/cash-wallets.js';
import { registerAccountTools } from '../src/tools/accounts.js';
import { registerStatementTools } from '../src/tools/statements.js';
import { registerReceiptTools } from '../src/tools/receipts.js';
import { registerSystemTools } from '../src/tools/system.js';
import {
  detectMediaKind,
  readConfinedFile,
  requireMediaKind,
  resolveFileOnDisk,
} from '../src/utils/image-path.js';
import {
  isCanonicalUserStoragePath,
  removeOwnedStorageObject,
} from '../src/utils/storage-ownership.js';

type Row = Record<string, unknown>;
type FakeError = { message: string } | null;
interface FakeResult {
  data: unknown;
  error: FakeError;
  count?: number | null;
}

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const RECEIPT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RECEIPT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RECEIPT_ROOT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STMT_A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const STMT_A2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const STMT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const STMT_FOREIGN_CLAIM = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const STMT_ROOT_CLAIM = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-body'),
]);
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const INVALID_BYTES = Buffer.from('not-a-real-document');

class FakeQuery {
  private operation: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private filters: Array<{ op: 'eq' | 'ilike' | 'gte' | 'lte' | 'in'; column: string; value: unknown }> = [];
  private payload: Row | Row[] | null = null;
  private head = false;
  private limitCount: number | null = null;
  private rangeStart: number | null = null;
  private rangeEnd: number | null = null;

  constructor(private db: FakeSupabase, private tableName: string) {}

  select(_columns = '*', options?: { count?: string; head?: boolean }): FakeQuery {
    if (options?.head) this.head = true;
    return this;
  }
  insert(payload: Row | Row[]): FakeQuery {
    this.operation = 'insert';
    this.payload = payload;
    return this;
  }
  update(payload: Row): FakeQuery {
    this.operation = 'update';
    this.payload = payload;
    return this;
  }
  delete(): FakeQuery {
    this.operation = 'delete';
    return this;
  }
  eq(column: string, value: unknown): FakeQuery {
    this.filters.push({ op: 'eq', column, value });
    return this;
  }
  in(column: string, values: unknown[]): FakeQuery {
    this.filters.push({ op: 'in', column, value: values });
    return this;
  }
  ilike(column: string, pattern: string): FakeQuery {
    this.filters.push({ op: 'ilike', column, value: pattern });
    return this;
  }
  gte(column: string, value: unknown): FakeQuery {
    this.filters.push({ op: 'gte', column, value });
    return this;
  }
  lte(column: string, value: unknown): FakeQuery {
    this.filters.push({ op: 'lte', column, value });
    return this;
  }
  order(_column: string, _options?: unknown): FakeQuery {
    return this;
  }
  limit(count: number): FakeQuery {
    this.limitCount = count;
    return this;
  }
  range(start: number, end: number): FakeQuery {
    this.rangeStart = start;
    this.rangeEnd = end;
    return this;
  }
  async single(): Promise<FakeResult> {
    const result = await this.execute();
    if (result.error) return result;
    const rows = Array.isArray(result.data) ? (result.data as Row[]) : [];
    if (rows.length !== 1) {
      return { data: null, error: { message: `expected 1 row, got ${rows.length}` } };
    }
    return { data: rows[0], error: null };
  }
  async maybeSingle(): Promise<FakeResult> {
    const result = await this.execute();
    if (result.error) return result;
    const rows = Array.isArray(result.data) ? (result.data as Row[]) : [];
    if (rows.length > 1) return { data: null, error: { message: `expected at most 1 row, got ${rows.length}` } };
    return { data: rows[0] ?? null, error: null };
  }
  then(
    onFulfilled?: (value: FakeResult) => unknown,
    onRejected?: (reason: unknown) => unknown
  ): Promise<unknown> {
    return this.execute().then(onFulfilled, onRejected);
  }

  private matches(row: Row, filter: { op: string; column: string; value: unknown }): boolean {
    const field = row[filter.column];
    if (filter.op === 'eq') return field === filter.value;
    if (filter.op === 'in') return Array.isArray(filter.value) && filter.value.includes(field);
    if (filter.op === 'ilike') {
      const needle = String(filter.value).replace(/%/g, '').toLowerCase();
      return String(field ?? '').toLowerCase().includes(needle);
    }
    const left = field as number | string;
    const right = filter.value as number | string;
    if (filter.op === 'gte') return left >= right;
    return left <= right;
  }

  private async execute(): Promise<FakeResult> {
    const table = this.db.table(this.tableName);
    const filtered = table.filter((row) => this.filters.every((filter) => this.matches(row, filter)));

    if (this.operation === 'insert') {
      if (this.db.failInserts.has(this.tableName)) {
        return { data: null, error: { message: `forced insert failure for ${this.tableName}` } };
      }
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload as Row];
      const inserted: Row[] = incoming.map((row) => {
        const record: Row = { ...row };
        if (typeof record.id !== 'string' || !record.id) record.id = crypto.randomUUID();
        if (!record.created_at) record.created_at = new Date().toISOString();
        table.push(record);
        return { ...record };
      });
      return { data: inserted, error: null };
    }

    if (this.operation === 'update') {
      const updates = (this.payload ?? {}) as Row;
      for (const row of filtered) Object.assign(row, updates);
      return { data: filtered.map((row) => ({ ...row })), error: null };
    }

    if (this.operation === 'delete') {
      const ids = new Set(filtered.map((row) => row.id));
      const remaining = table.filter((row) => !ids.has(row.id));
      this.db.tables[this.tableName] = remaining;
      return { data: filtered.map((row) => ({ ...row })), error: null };
    }

    let rows = filtered.map((row) => ({ ...row }));
    const count = rows.length;
    if (this.rangeStart !== null && this.rangeEnd !== null) {
      rows = rows.slice(this.rangeStart, this.rangeEnd + 1);
    }
    if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
    if (this.head) return { data: null, error: null, count };
    return { data: rows, error: null, count };
  }
}

class FakeStorage {
  buckets = new Map<string, Map<string, { buffer: Buffer; contentType: string }>>();
  uploads: Array<{ bucket: string; path: string; size: number; contentType: string }> = [];
  removed: Array<{ bucket: string; paths: string[] }> = [];

  put(bucket: string, filePath: string, buffer: Buffer, contentType = 'application/octet-stream'): void {
    if (!this.buckets.has(bucket)) this.buckets.set(bucket, new Map());
    this.buckets.get(bucket)!.set(filePath, { buffer, contentType });
  }
  has(bucket: string, filePath: string): boolean {
    return this.buckets.get(bucket)?.has(filePath) ?? false;
  }
  get(bucket: string, filePath: string): { buffer: Buffer; contentType: string } | undefined {
    return this.buckets.get(bucket)?.get(filePath);
  }

  from(bucket: string) {
    const store = (): Map<string, { buffer: Buffer; contentType: string }> => {
      if (!this.buckets.has(bucket)) this.buckets.set(bucket, new Map());
      return this.buckets.get(bucket)!;
    };
    return {
      upload: async (filePath: string, body: Buffer, options?: { contentType?: string; upsert?: boolean }) => {
        const map = store();
        if (options?.upsert === false && map.has(filePath)) {
          return { data: null, error: { message: 'The resource already exists' } };
        }
        const contentType = options?.contentType ?? 'application/octet-stream';
        map.set(filePath, { buffer: Buffer.from(body), contentType });
        this.uploads.push({ bucket, path: filePath, size: body.length, contentType });
        return { data: { path: filePath }, error: null };
      },
      createSignedUrl: async (filePath: string, expiresIn: number) => {
        if (!store().has(filePath)) {
          return { data: null, error: { message: 'Object not found' } };
        }
        return {
          data: { signedUrl: `https://signed.invalid/${bucket}/${filePath}?expires=${expiresIn}` },
          error: null,
        };
      },
      exists: async (filePath: string) => {
        return { data: store().has(filePath), error: null };
      },
      remove: async (paths: string[]) => {
        this.removed.push({ bucket, paths: [...paths] });
        const map = store();
        const deleted: Array<{ name: string }> = [];
        for (const filePath of paths) {
          if (map.delete(filePath)) deleted.push({ name: filePath });
        }
        return { data: deleted, error: null };
      },
      list: async (prefix?: string, options?: { limit?: number }) => {
        const entries = [...store().keys()]
          .filter((key) => !prefix || key === prefix || key.startsWith(`${prefix}/`))
          .slice(0, options?.limit ?? 100)
          .map((name) => ({ name }));
        return { data: entries, error: null };
      },
    };
  }
}

class FakeSupabase {
  tables: Record<string, Row[]> = {
    cash_flow: [],
    cash_wallets: [],
    accounts: [],
    bank_statements: [],
    bank_statement_items: [],
    receipts: [],
    receipts_items: [],
  };
  storage = new FakeStorage();
  failInserts = new Set<string>();
  rpcHandlers = new Map<string, (params: Row) => FakeResult>();
  rpcCalls: Array<{ name: string; params: Row }> = [];

  table(name: string): Row[] {
    if (!this.tables[name]) this.tables[name] = [];
    return this.tables[name];
  }
  addRow(table: string, row: Row): Row {
    const record: Row = { id: typeof row.id === 'string' ? row.id : crypto.randomUUID(), ...row };
    if (!record.created_at) record.created_at = new Date().toISOString();
    this.table(table).push(record);
    return record;
  }
  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }
  async rpc(name: string, params: Row): Promise<FakeResult> {
    this.rpcCalls.push({ name, params });
    const handler = this.rpcHandlers.get(name);
    if (!handler) return { data: null, error: { message: `RPC ${name} not available` } };
    return handler(params);
  }
  get storageApi() {
    return { from: (bucket: string) => this.storage.from(bucket) };
  }
}

// The tools call config.supabaseClient, so API shape only needs storage.from.
function makeClient(fake: FakeSupabase): NonNullable<ServerConfig['supabaseClient']> {
  return {
    from: (table: string) => fake.from(table),
    rpc: (name: string, params: Row) => fake.rpc(name, params),
    storage: fake.storageApi,
  } as unknown as NonNullable<ServerConfig['supabaseClient']>;
}

function makeConfig(fake: FakeSupabase, userId = USER_A): ServerConfig {
  return {
    supabaseUrl: 'https://example.invalid',
    supabaseKey: 'opaque-service-secret',
    userId,
    isServiceRole: true,
    keyRole: null,
    supabaseClient: makeClient(fake),
  };
}

type ToolHandler = (args: Row) => Promise<unknown>;

function registerAll(fake: FakeSupabase, userId = USER_A) {
  const handlers = new Map<string, ToolHandler>();
  const server = {
    tool(name: string, _description: string, _schema: unknown, handler: ToolHandler) {
      handlers.set(name, handler);
    },
  } as unknown as McpServer;
  const config = makeConfig(fake, userId);
  registerSystemTools(server, config);
  registerCashFlowTools(server, config);
  registerCashWalletTools(server, config);
  registerAccountTools(server, config);
  registerStatementTools(server, config);
  registerReceiptTools(server, config);
  registerAnalyticsTools(server, config);
  return {
    handlers,
    async call(name: string, args: Row): Promise<ReturnType<typeof parseToolResult>> {
      const handler = handlers.get(name);
      assert.ok(handler, `tool ${name} not registered`);
      return parseToolResult(await handler(args));
    },
  };
}

function parseToolResult(result: unknown) {
  const typed = result as { content?: Array<{ text?: unknown }>; isError?: unknown };
  const text = typed.content?.[0]?.text;
  assert.equal(typeof text, 'string', 'tool result must contain JSON text');
  const parsed = JSON.parse(text as string) as { success?: unknown; data?: unknown; error?: unknown };
  const data =
    parsed.data && typeof parsed.data === 'object' ? (parsed.data as Row) : ({} as Row);
  const error = typeof parsed.error === 'string' ? parsed.error : null;
  return { success: parsed.success === true, data, error, isError: typed.isError === true };
}

function expectSuccess(result: { success: boolean; error: string | null }) {
  assert.equal(result.success, true, `expected success, got error: ${result.error}`);
}

function expectError(result: { success: boolean; error: string | null }, pattern?: RegExp) {
  assert.equal(result.success, false, 'expected tool failure');
  assert.equal(typeof result.error, 'string');
  if (pattern) assert.match(result.error as string, pattern);
}

function addAccount(fake: FakeSupabase, overrides: Row = {}): Row {
  return fake.addRow('accounts', {
    user_id: USER_A,
    type: 'bank',
    institution_name: 'BNI',
    display_name: 'BNI Utama',
    account_last4: null,
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 0,
    opening_balance_at: '2026-01-01T00:00:00.000Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    ...overrides,
  });
}

/**
 * Fake create_bank_statement_with_items mirroring migration 20261224000002:
 * account_id is mandatory and the statement row is inserted with it.
 */
function installStatementRpc(fake: FakeSupabase) {
  fake.rpcHandlers.set('create_bank_statement_with_items', (params) => {
    if (!params.p_account_id) {
      return { data: null, error: { message: 'account_id is required for new bank statements' } };
    }
    if (fake.failInserts.has('bank_statements')) {
      return { data: null, error: { message: 'forced insert failure for bank_statements' } };
    }
    const statement = fake.addRow('bank_statements', {
      user_id: params.p_user_id,
      account_id: params.p_account_id,
      bank_name: params.p_bank_name,
      statement_period: params.p_statement_period,
      opening_balance: params.p_opening_balance,
      closing_balance: params.p_closing_balance,
      file_path: params.p_file_path ?? null,
      total_items: params.p_total_items,
    });
    const items = Array.isArray(params.p_items) ? params.p_items : [];
    return {
      data: {
        statement_id: statement.id,
        account_id: params.p_account_id,
        total_items: items.length,
        items: items.map((item: Row) => ({ ...item, statement_id: statement.id })),
      },
      error: null,
    };
  });
}

/**
 * Fake transfer RPCs mirroring migration 20261224000002: two legs with
 * main_category 'Transfer Antar Akun' plus an optional fee expense leg,
 * all sharing one transfer_group_id.
 */
function installTransferRpcs(fake: FakeSupabase) {
  const writeLegs = (params: Row, groupId: string) => {
    const amount = Number(params.p_amount);
    const fee = Number(params.p_fee || 0);
    const date = params.p_date || new Date().toISOString();
    const description = params.p_description || 'Transfer antar akun';
    const outgoing = fake.addRow('cash_flow', {
      user_id: params.p_user_id,
      account_id: params.p_from_account_id,
      counterpart_account_id: params.p_to_account_id,
      transfer_group_id: groupId,
      date,
      income: 0,
      expense: amount,
      main_category: 'Transfer Antar Akun',
      sub_category: 'Transfer Keluar',
      description,
    });
    const incoming = fake.addRow('cash_flow', {
      user_id: params.p_user_id,
      account_id: params.p_to_account_id,
      counterpart_account_id: params.p_from_account_id,
      transfer_group_id: groupId,
      date,
      income: amount,
      expense: 0,
      main_category: 'Transfer Antar Akun',
      sub_category: 'Transfer Masuk',
      description,
    });
    let feeRow: Row | null = null;
    if (fee > 0) {
      feeRow = fake.addRow('cash_flow', {
        user_id: params.p_user_id,
        account_id: params.p_from_account_id,
        counterpart_account_id: params.p_to_account_id,
        transfer_group_id: groupId,
        date,
        income: 0,
        expense: fee,
        main_category: 'Kebutuhan (Needs)',
        sub_category: 'Biaya Transfer',
        description: 'Biaya transfer',
      });
    }
    return { outgoing, incoming, feeRow };
  };

  fake.rpcHandlers.set('create_account_transfer', (params) => {
    const groupId = crypto.randomUUID();
    const { outgoing, incoming, feeRow } = writeLegs(params, groupId);
    return {
      data: {
        transfer_group_id: groupId,
        outgoing_id: outgoing.id,
        incoming_id: incoming.id,
        fee_id: feeRow?.id ?? null,
        from_account_id: params.p_from_account_id,
        to_account_id: params.p_to_account_id,
        amount: Number(params.p_amount),
        fee: Number(params.p_fee || 0),
      },
      error: null,
    };
  });
  fake.rpcHandlers.set('update_account_transfer', (params) => {
    const groupId = String(params.p_transfer_group_id);
    const before = fake.table('cash_flow').length;
    fake.tables.cash_flow = fake
      .table('cash_flow')
      .filter((row) => !(row.transfer_group_id === groupId && row.user_id === params.p_user_id));
    if (fake.table('cash_flow').length === before) {
      return { data: null, error: { message: 'transfer group not found for this user' } };
    }
    writeLegs(params, groupId);
    return {
      data: {
        transfer_group_id: groupId,
        from_account_id: params.p_from_account_id,
        to_account_id: params.p_to_account_id,
        amount: Number(params.p_amount),
        fee: Number(params.p_fee || 0),
      },
      error: null,
    };
  });
  fake.rpcHandlers.set('delete_account_transfer', (params) => {
    const groupId = String(params.p_transfer_group_id);
    const before = fake.table('cash_flow').length;
    fake.tables.cash_flow = fake
      .table('cash_flow')
      .filter((row) => !(row.transfer_group_id === groupId && row.user_id === params.p_user_id));
    const deleted = before - fake.table('cash_flow').length;
    if (deleted === 0) {
      return { data: null, error: { message: 'transfer group not found for this user' } };
    }
    return { data: { transfer_group_id: groupId, deleted_rows: deleted }, error: null };
  });
}

function jwtWithRole(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role })).toString('base64url');
  return `${header}.${payload}.signature`;
}

const CONFIG_KEYS = [
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'FINTRACK_USER_ID',
] as const;
const SAVED_CONFIG_ENV = new Map<string, string | undefined>(
  CONFIG_KEYS.map((key) => [key, process.env[key]])
);

function setConfigEnv(values: Partial<Record<(typeof CONFIG_KEYS)[number], string>>) {
  for (const key of CONFIG_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
}

function restoreConfigEnv() {
  for (const key of CONFIG_KEYS) {
    const value = SAVED_CONFIG_ENV.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('config requires a valid FINTRACK_USER_ID and detects opaque service role keys', () => {
  try {
    setConfigEnv({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'opaque-secret' });
    assert.throws(() => loadConfig(), /FINTRACK_USER_ID/);

    setConfigEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'opaque-secret',
      FINTRACK_USER_ID: 'not-a-uuid',
    });
    assert.throws(() => loadConfig(), /not a valid UUID/);

    setConfigEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'opaque-secret',
      FINTRACK_USER_ID: USER_A.toUpperCase(),
    });
    const opaque = loadConfig();
    assert.equal(opaque.isServiceRole, true);
    assert.equal(opaque.userId, USER_A);

    setConfigEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: jwtWithRole('anon'),
      FINTRACK_USER_ID: USER_A,
    });
    assert.throws(() => loadConfig(), /anon/i);

    setConfigEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'same-opaque',
      SUPABASE_ANON_KEY: 'same-opaque',
      FINTRACK_USER_ID: USER_A,
    });
    assert.throws(() => loadConfig(), /anon key/i);

    setConfigEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_example',
      FINTRACK_USER_ID: USER_A,
    });
    assert.throws(() => loadConfig(), /publishable\/anon key/i);

    setConfigEnv({
      SUPABASE_URL: 'not a url',
      SUPABASE_SERVICE_ROLE_KEY: 'opaque-secret',
      FINTRACK_USER_ID: USER_A,
    });
    assert.throws(() => loadConfig(), /SUPABASE_URL/);
  } finally {
    restoreConfigEnv();
  }
});

test('resolveTargetUserId always returns the fixed owner and rejects any differing override', () => {
  const config: ServerConfig = {
    supabaseUrl: 'https://example.invalid',
    supabaseKey: 'opaque',
    userId: USER_A,
    isServiceRole: true,
    keyRole: null,
  };
  assert.equal(resolveTargetUserId(config), USER_A);
  assert.equal(resolveTargetUserId(config, USER_A.toUpperCase()), USER_A);
  assert.throws(() => resolveTargetUserId(config, USER_B), /does not match/);
  assert.throws(() => resolveTargetUserId(config, 'not-a-uuid'), /does not match/);
  assert.throws(() => resolveTargetUserId(config, ''), /does not match/);
  assert.throws(() => resolveTargetUserId({ ...config, userId: '' }), /valid UUID/);
});

test('all tool operations are scoped to the configured owner and foreign user_id is rejected', async () => {
  const fake = new FakeSupabase();
  fake.rpcHandlers.set('get_financial_analytics', (params) => {
    assert.equal(params.p_user_id, USER_A);
    return { data: { total_income: 100, total_expense: 25, net_savings: 75, transaction_count: 2 }, error: null };
  });
  fake.rpcHandlers.set('get_cash_flow_summary', (params) => {
    assert.equal(params.p_user_id, USER_A);
    return { data: [{ total_income: 100, total_expense: 25, net_balance: 75, transaction_count: 2 }], error: null };
  });

  fake.addRow('cash_flow', {
    id: 'cf-a',
    user_id: USER_A,
    date: '2026-10-01',
    main_category: 'Food',
    description: 'A lunch',
    income: 0,
    expense: 25,
    payment_method: 'Cash',
  });
  fake.addRow('cash_flow', {
    id: 'cf-b',
    user_id: USER_B,
    date: '2026-10-01',
    main_category: 'Food',
    description: 'B lunch',
    income: 0,
    expense: 999,
    payment_method: 'Cash',
  });
  fake.addRow('bank_statements', { id: STMT_A1, user_id: USER_A, bank_name: 'BCA', file_path: null });
  fake.addRow('bank_statements', { id: STMT_B, user_id: USER_B, bank_name: 'BNI', file_path: null });
  fake.addRow('bank_statement_items', {
    id: 'item-a',
    statement_id: STMT_A1,
    date: '2026-10-01',
    description: 'Own mutation',
    amount: 10,
    type: 'expense',
  });
  fake.addRow('bank_statement_items', {
    id: 'item-b',
    statement_id: STMT_B,
    date: '2026-10-01',
    description: 'Foreign mutation',
    amount: 20,
    type: 'expense',
  });
  fake.addRow('receipts', {
    id: RECEIPT_B,
    user_id: USER_B,
    store_name: 'Foreign Store',
    total_price: 50,
    date: '2026-10-01',
    file_path: null,
  });

  const tools = registerAll(fake);

  const ownList = await tools.call('list_cash_flow', { page: 1, limit: 20, user_id: USER_A });
  expectSuccess(ownList);
  const entries = ownList.data.entries as Row[];
  assert.deepEqual(entries.map((row) => row.id), ['cf-a']);

  const foreignOverride = await tools.call('list_cash_flow', { page: 1, limit: 20, user_id: USER_B });
  expectError(foreignOverride, /does not match/);

  const foreignReceipts = await tools.call('list_receipts', { limit: 20, user_id: USER_B });
  expectError(foreignReceipts, /does not match/);

  const foreignMutations = await tools.call('get_statement_mutations', {
    statement_id: STMT_A1,
    limit: 50,
    user_id: USER_B,
  });
  expectError(foreignMutations, /does not match/);

  const crossParent = await tools.call('get_statement_mutations', {
    statement_id: STMT_B,
    limit: 50,
  });
  expectError(crossParent, /not found or not owned/);

  const ownMutations = await tools.call('get_statement_mutations', {
    statement_id: STMT_A1,
    limit: 50,
  });
  expectSuccess(ownMutations);
  assert.equal(ownMutations.data.count, 1);
  const items = ownMutations.data.items as Row[];
  assert.equal(items[0].description, 'Own mutation');

  const analytics = await tools.call('get_financial_analytics', { range: '1M', user_id: USER_A });
  expectSuccess(analytics);
  assert.equal(analytics.data.source, 'database_rpc');

  const analyticsForeign = await tools.call('get_financial_analytics', { range: '1M', user_id: USER_B });
  expectError(analyticsForeign, /does not match/);

  const summary = await tools.call('get_cash_flow_summary', { user_id: USER_A });
  expectSuccess(summary);
  assert.equal(summary.data.source, 'database_rpc');

  const connection = await tools.call('check_connection', { user_id: USER_A });
  expectSuccess(connection);
  const auth = connection.data.auth as Row;
  assert.equal(auth.userId, USER_A);

  const connectionForeign = await tools.call('check_connection', { user_id: USER_B });
  expectError(connectionForeign, /does not match/);
});

test('receipt and statement storage paths require canonical owned objects or matching owned records', async () => {
  const fake = new FakeSupabase();
  fake.storage.put('receipts', `${USER_A}/shop/own.png`, PNG_BYTES, 'image/png');
  fake.storage.put('receipts', `${USER_B}/shop/foreign.png`, PNG_BYTES, 'image/png');
  fake.storage.put('receipts', 'guessed-root.png', PNG_BYTES, 'image/png');
  fake.addRow('receipts', {
    id: RECEIPT_A,
    user_id: USER_A,
    store_name: 'Own Store',
    total_price: 10,
    date: '2026-10-01',
    file_path: `${USER_A}/shop/own.png`,
  });
  fake.addRow('receipts', {
    id: RECEIPT_B,
    user_id: USER_B,
    store_name: 'Foreign Store',
    total_price: 10,
    date: '2026-10-01',
    file_path: `${USER_B}/shop/foreign.png`,
  });
  fake.addRow('receipts', {
    id: RECEIPT_ROOT,
    user_id: USER_A,
    store_name: 'Legacy Claim',
    total_price: 10,
    date: '2026-10-01',
    file_path: 'guessed-root.png',
  });
  fake.storage.put('statements', `${USER_A}/bank/shared.pdf`, PDF_BYTES, 'application/pdf');
  fake.storage.put('statements', `${USER_B}/bank/foreign.pdf`, PDF_BYTES, 'application/pdf');
  fake.storage.put('statements', 'root-statement.pdf', PDF_BYTES, 'application/pdf');
  fake.addRow('bank_statements', {
    id: STMT_A1,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-10-01',
    file_path: `${USER_A}/bank/shared.pdf`,
  });
  fake.addRow('bank_statements', {
    id: STMT_A2,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-09-01',
    file_path: `${USER_A}/bank/shared.pdf`,
  });
  fake.addRow('bank_statements', {
    id: STMT_B,
    user_id: USER_B,
    bank_name: 'BNI',
    statement_period: '2026-10-01',
    file_path: `${USER_B}/bank/foreign.pdf`,
  });
  fake.addRow('bank_statements', {
    id: STMT_FOREIGN_CLAIM,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-08-01',
    file_path: `${USER_B}/bank/foreign.pdf`,
  });
  fake.addRow('bank_statements', {
    id: STMT_ROOT_CLAIM,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-07-01',
    file_path: 'root-statement.pdf',
  });

  const tools = registerAll(fake);

  const ownReceiptUrl = await tools.call('get_receipt_image_url', {
    receipt_id: RECEIPT_A,
    expires_in: 3600,
  });
  expectSuccess(ownReceiptUrl);
  assert.equal(ownReceiptUrl.data.file_path, `${USER_A}/shop/own.png`);

  const foreignReceipt = await tools.call('get_receipt_image_url', {
    receipt_id: RECEIPT_B,
    expires_in: 3600,
  });
  expectError(foreignReceipt, /not found or not owned/);

  const rootReceipt = await tools.call('get_receipt_image_url', {
    receipt_id: RECEIPT_ROOT,
    expires_in: 3600,
  });
  expectError(rootReceipt, /not owned/);

  const guessedRoot = await tools.call('get_receipt_image_url', {
    file_path: 'some-other-root.png',
    expires_in: 3600,
  });
  expectError(guessedRoot, /not found or not owned/);

  const foreignPath = await tools.call('get_receipt_image_url', {
    file_path: `${USER_B}/shop/foreign.png`,
    expires_in: 3600,
  });
  expectError(foreignPath, /not found or not owned/);

  const mismatched = await tools.call('get_receipt_image_url', {
    receipt_id: RECEIPT_A,
    file_path: `${USER_A}/shop/other.png`,
    expires_in: 3600,
  });
  expectError(mismatched, /does not match/);

  const matched = await tools.call('get_receipt_image_url', {
    receipt_id: RECEIPT_A,
    file_path: `${USER_A}/shop/own.png`,
    expires_in: 3600,
  });
  expectSuccess(matched);

  const ownStatementUrl = await tools.call('get_statement_file_url', {
    statement_id: STMT_A1,
    expires_in: 3600,
  });
  expectSuccess(ownStatementUrl);
  assert.equal(ownStatementUrl.data.file_path, `${USER_A}/bank/shared.pdf`);

  const foreignStatement = await tools.call('get_statement_file_url', {
    statement_id: STMT_B,
    expires_in: 3600,
  });
  expectError(foreignStatement, /not found or not owned/);

  const foreignStatementClaim = await tools.call('get_statement_file_url', {
    statement_id: STMT_FOREIGN_CLAIM,
    expires_in: 3600,
  });
  expectError(foreignStatementClaim, /not owned/);

  const rootStatement = await tools.call('get_statement_file_url', {
    statement_id: STMT_ROOT_CLAIM,
    expires_in: 3600,
  });
  expectError(rootStatement, /not owned/);

  const mismatchStatement = await tools.call('get_statement_file_url', {
    statement_id: STMT_A1,
    file_path: `${USER_A}/bank/other.pdf`,
    expires_in: 3600,
  });
  expectError(mismatchStatement, /does not match/);

  // Canonical key helper mirrors the DB contract.
  assert.equal(isCanonicalUserStoragePath(USER_A, `${USER_A}/bank/shared.pdf`), true);
  assert.equal(isCanonicalUserStoragePath(USER_A, `${USER_B}/bank/shared.pdf`), false);
  assert.equal(isCanonicalUserStoragePath(USER_A, `${USER_A}/../${USER_B}/x.pdf`), false);
  assert.equal(isCanonicalUserStoragePath(USER_A, `${USER_A}/%2e%2e/x.pdf`), false);
  assert.equal(isCanonicalUserStoragePath(USER_A, USER_A + '/x' + String.fromCharCode(92) + 'x.pdf'), false);
  assert.equal(isCanonicalUserStoragePath(USER_A, `${USER_A}/`), false);
});

test('record deletion skips shared files and never removes foreign storage bytes', async () => {
  const fake = new FakeSupabase();
  fake.storage.put('statements', `${USER_A}/bank/shared.pdf`, PDF_BYTES, 'application/pdf');
  fake.storage.put('statements', `${USER_B}/bank/foreign.pdf`, PDF_BYTES, 'application/pdf');
  fake.addRow('bank_statements', {
    id: STMT_A1,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-10-01',
    file_path: `${USER_A}/bank/shared.pdf`,
    total_items: 0,
  });
  fake.addRow('bank_statements', {
    id: STMT_A2,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-09-01',
    file_path: `${USER_A}/bank/shared.pdf`,
    total_items: 0,
  });
  fake.addRow('bank_statements', {
    id: STMT_FOREIGN_CLAIM,
    user_id: USER_A,
    bank_name: 'BCA',
    statement_period: '2026-08-01',
    file_path: `${USER_B}/bank/foreign.pdf`,
    total_items: 0,
  });
  const tools = registerAll(fake);

  const firstDelete = await tools.call('delete_bank_statement', {
    id: STMT_A1,
    delete_file: true,
  });
  expectSuccess(firstDelete);
  assert.equal(firstDelete.data.file_removed_from_storage, false);
  assert.match(String(firstDelete.data.storage_warning), /another record/);
  assert.equal(fake.storage.has('statements', `${USER_A}/bank/shared.pdf`), true);

  const secondDelete = await tools.call('delete_bank_statement', {
    id: STMT_A2,
    delete_file: true,
  });
  expectSuccess(secondDelete);
  assert.equal(secondDelete.data.file_removed_from_storage, true);
  assert.equal(fake.storage.has('statements', `${USER_A}/bank/shared.pdf`), false);

  const foreignDelete = await tools.call('delete_bank_statement', {
    id: STMT_FOREIGN_CLAIM,
    delete_file: true,
  });
  expectSuccess(foreignDelete);
  assert.equal(foreignDelete.data.file_removed_from_storage, false);
  assert.match(String(foreignDelete.data.storage_warning), /not owned/);
  assert.equal(fake.storage.has('statements', `${USER_B}/bank/foreign.pdf`), true);
  assert.ok(!fake.storage.removed.flatMap((entry) => entry.paths).includes(`${USER_B}/bank/foreign.pdf`));

  fake.storage.put('receipts', `${USER_A}/shop/shared.png`, PNG_BYTES, 'image/png');
  fake.addRow('receipts', {
    id: RECEIPT_A,
    user_id: USER_A,
    store_name: 'A',
    total_price: 1,
    date: '2026-10-01',
    file_path: `${USER_A}/shop/shared.png`,
  });
  fake.addRow('receipts', {
    id: RECEIPT_ROOT,
    user_id: USER_A,
    store_name: 'B',
    total_price: 1,
    date: '2026-10-01',
    file_path: `${USER_A}/shop/shared.png`,
  });
  const receiptDelete = await tools.call('delete_receipt', {
    id: RECEIPT_A,
    delete_image: true,
    delete_cash_flow: false,
  });
  expectSuccess(receiptDelete);
  assert.equal(receiptDelete.data.image_removed_from_storage, false);
  assert.equal(fake.storage.has('receipts', `${USER_A}/shop/shared.png`), true);
});

test('create tools enforce existing-object and upload compensation rules', async () => {
  const fake = new FakeSupabase();
  fake.storage.put('receipts', `${USER_A}/shop/existing.png`, PNG_BYTES, 'image/png');
  fake.storage.put('receipts', `${USER_B}/shop/foreign.png`, PNG_BYTES, 'image/png');
  fake.storage.put('statements', `${USER_A}/bank/existing.pdf`, PDF_BYTES, 'application/pdf');
  fake.storage.put('statements', `${USER_B}/bank/foreign.pdf`, PDF_BYTES, 'application/pdf');
  const tools = registerAll(fake);

  const baseReceipt = {
    store_name: 'Shop',
    total_price: 100,
    type: 'shopping',
    sync_to_cash_flow: false,
  };

  const foreignReceiptPath = await tools.call('create_receipt', {
    ...baseReceipt,
    storage_path: `${USER_B}/shop/foreign.png`,
  });
  expectError(foreignReceiptPath, /canonical key/);

  const rootReceiptPath = await tools.call('create_receipt', {
    ...baseReceipt,
    storage_path: 'guessed-root.png',
  });
  expectError(rootReceiptPath, /canonical key/);

  const missingReceiptPath = await tools.call('create_receipt', {
    ...baseReceipt,
    storage_path: `${USER_A}/shop/missing.png`,
  });
  expectError(missingReceiptPath, /not found/);

  const existingReceipt = await tools.call('create_receipt', {
    ...baseReceipt,
    storage_path: `${USER_A}/shop/existing.png`,
  });
  expectSuccess(existingReceipt);
  assert.equal(fake.storage.has('receipts', `${USER_A}/shop/existing.png`), true);

  // Failed insert must leave the caller-provided existing object intact.
  const removedBefore = fake.storage.removed.length;
  fake.failInserts.add('receipts');
  const failedExisting = await tools.call('create_receipt', {
    ...baseReceipt,
    storage_path: `${USER_A}/shop/existing.png`,
  });
  expectError(failedExisting, /forced insert failure/);
  assert.equal(fake.storage.has('receipts', `${USER_A}/shop/existing.png`), true);
  assert.equal(fake.storage.removed.length, removedBefore);

  // Failed insert after a new upload compensates only the key created by this operation.
  const uploadsBefore = fake.storage.uploads.length;
  const failedNewUpload = await tools.call('create_receipt', {
    ...baseReceipt,
    image_base64: PNG_BYTES.toString('base64'),
  });
  expectError(failedNewUpload, /forced insert failure/);
  const newUpload = fake.storage.uploads[uploadsBefore];
  assert.ok(newUpload, 'expected one upload attempt');
  assert.ok(newUpload.path.startsWith(`${USER_A}/`));
  assert.equal(fake.storage.has('receipts', newUpload.path), false);
  assert.ok(fake.storage.removed.flatMap((entry) => entry.paths).includes(newUpload.path));
  assert.equal(fake.storage.has('receipts', `${USER_A}/shop/existing.png`), true);
  fake.failInserts.clear();

  const invalidMagic = await tools.call('create_receipt', {
    ...baseReceipt,
    image_base64: INVALID_BYTES.toString('base64'),
  });
  expectError(invalidMagic, /valid/);
  const uploadsAfterInvalid = fake.storage.uploads.length;

  const tooLarge = 'A'.repeat(Math.ceil((10 * 1024 * 1024) / 3) * 4 + 8);
  const oversizedBase64 = await tools.call('create_receipt', {
    ...baseReceipt,
    image_base64: tooLarge,
  });
  expectError(oversizedBase64, /10 MiB/);
  assert.equal(fake.storage.uploads.length, uploadsAfterInvalid);

  // Relative local-looking storage keys must not silently become attachment keys.
  const fallthrough = await tools.call('create_receipt', {
    ...baseReceipt,
    file_path: `${USER_A}/shop/existing.png`,
  });
  expectError(fallthrough, /disabled|unavailable|outside/);

  const createdReceipt = await tools.call('create_receipt', {
    ...baseReceipt,
    image_base64: PNG_BYTES.toString('base64'),
  });
  expectSuccess(createdReceipt);
  const receipt = createdReceipt.data.receipt as Row;
  assert.ok(typeof receipt.file_path === 'string' && receipt.file_path.startsWith(`${USER_A}/`));
  assert.equal(fake.storage.has('receipts', String(receipt.file_path)), true);

  const statementAccount = addAccount(fake, {
    institution_name: 'BCA',
    display_name: 'BCA Utama',
  });
  installStatementRpc(fake);
  const baseStatement = {
    account_id: statementAccount.id,
    bank_name: 'BCA',
    statement_period: '2026-10-01',
    opening_balance: 0,
    closing_balance: 0,
    items: [],
  };

  const foreignStatementPath = await tools.call('create_bank_statement', {
    ...baseStatement,
    storage_path: `${USER_B}/bank/foreign.pdf`,
  });
  expectError(foreignStatementPath, /canonical key/);

  const validStatementExisting = await tools.call('create_bank_statement', {
    ...baseStatement,
    storage_path: `${USER_A}/bank/existing.pdf`,
  });
  expectSuccess(validStatementExisting);
  assert.equal(fake.storage.has('statements', `${USER_A}/bank/existing.pdf`), true);

  const invalidStatementMagic = await tools.call('create_bank_statement', {
    ...baseStatement,
    pdf_base64: PNG_BYTES.toString('base64'),
  });
  expectError(invalidStatementMagic, /PDF/);

  const localFallthroughStatement = await tools.call('create_bank_statement', {
    ...baseStatement,
    file_path: `${USER_A}/bank/existing.pdf`,
  });
  expectError(localFallthroughStatement, /disabled|unavailable|outside/);

  fake.failInserts.add('bank_statements');
  const uploadsBeforeStatement = fake.storage.uploads.length;
  const failedStatement = await tools.call('create_bank_statement', {
    ...baseStatement,
    pdf_base64: PDF_BYTES.toString('base64'),
  });
  expectError(failedStatement, /forced insert failure/);
  const statementUpload = fake.storage.uploads[uploadsBeforeStatement];
  assert.ok(statementUpload?.path.startsWith(`${USER_A}/`));
  assert.equal(fake.storage.has('statements', statementUpload!.path), false);
  fake.failInserts.clear();

  const createdStatement = await tools.call('create_bank_statement', {
    ...baseStatement,
    pdf_base64: PDF_BYTES.toString('base64'),
  });
  expectSuccess(createdStatement);
  assert.ok(typeof createdStatement.data.file_path === 'string' && createdStatement.data.file_path.startsWith(`${USER_A}/`));
  assert.equal(fake.storage.has('statements', String(createdStatement.data.file_path)), true);
});

test('local file confinement rejects escapes, oversized files, directories and invalid content', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fintrack-mcp-security-'));
  const root = path.join(base, 'images');
  const sibling = path.join(base, 'sibling');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, 'nested'));
  fs.mkdirSync(sibling);
  fs.writeFileSync(path.join(root, 'receipt.png'), PNG_BYTES);
  fs.writeFileSync(path.join(root, 'nested', 'statement.pdf'), PDF_BYTES);
  fs.writeFileSync(path.join(root, 'invalid.png'), INVALID_BYTES);
  fs.writeFileSync(path.join(sibling, 'secret.png'), PNG_BYTES);
  fs.writeFileSync(path.join(root, 'oversized.png'), Buffer.concat([PNG_BYTES, Buffer.alloc(10 * 1024 * 1024)]));
  fs.mkdirSync(path.join(root, 'directory.png'));

  const symlinkPath = path.join(root, 'escape.png');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(path.join(sibling, 'secret.png'), symlinkPath, 'file');
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }

  const previousContainer = process.env.MCP_CONTAINER_IMAGE_DIR;
  const previousHost = process.env.MCP_HOST_IMAGE_DIR;
  try {
    delete process.env.MCP_HOST_IMAGE_DIR;
    process.env.MCP_CONTAINER_IMAGE_DIR = root;

    const okAbsolute = resolveFileOnDisk(path.join(root, 'receipt.png'));
    assert.equal(okAbsolute, fs.realpathSync(path.join(root, 'receipt.png')));
    const okRelative = resolveFileOnDisk('receipt.png');
    assert.equal(okRelative, fs.realpathSync(path.join(root, 'receipt.png')));

    assert.equal(resolveFileOnDisk(path.join(sibling, 'secret.png')), null);
    assert.equal(resolveFileOnDisk(path.join(root, '..', 'sibling', 'secret.png')), null);
    assert.equal(resolveFileOnDisk('../sibling/secret.png'), null);
    assert.equal(resolveFileOnDisk(path.join(root, 'directory.png')), null);
    assert.equal(resolveFileOnDisk(root), null);
    if (symlinkCreated) assert.equal(resolveFileOnDisk(symlinkPath), null);

    assert.throws(() => readConfinedFile(path.join(root, 'oversized.png')), /10 MiB/);
    assert.equal(detectMediaKind(readConfinedFile(path.join(root, 'invalid.png'))), null);
    assert.throws(() => requireMediaKind(INVALID_BYTES, ['png'], 'Receipt attachment'), /valid/);
    assert.equal(requireMediaKind(PNG_BYTES, ['png'], 'Receipt attachment').mime, 'image/png');
    assert.equal(requireMediaKind(PDF_BYTES, ['pdf'], 'Bank statement attachment').ext, 'pdf');

    // Host path mapping matches only at a segment boundary.
    const fakeHostDir = path.join(base, 'host-cache', 'images');
    process.env.MCP_HOST_IMAGE_DIR = fakeHostDir;
    assert.equal(resolveFileOnDisk(path.join(fakeHostDir, 'receipt.png')), fs.realpathSync(path.join(root, 'receipt.png')));
    assert.equal(resolveFileOnDisk(`${fakeHostDir}-evil/receipt.png`), null);
    assert.equal(resolveFileOnDisk(path.join(fakeHostDir, '..', 'sibling', 'secret.png')), null);

    // Missing root disables local reads.
    delete process.env.MCP_CONTAINER_IMAGE_DIR;
    delete process.env.MCP_HOST_IMAGE_DIR;
    assert.equal(resolveFileOnDisk(path.join(root, 'receipt.png')), null);
    assert.throws(() => readConfinedFile(path.join(root, 'receipt.png')), /disabled/);

    // Tool-level local attachment handling.
    const fake = new FakeSupabase();
    const tools = registerAll(fake);
    const noRootReceipt = await tools.call('create_receipt', {
      store_name: 'Shop',
      total_price: 10,
      type: 'shopping',
      sync_to_cash_flow: false,
      local_file_path: path.join(root, 'receipt.png'),
    });
    expectError(noRootReceipt, /disabled/);

    process.env.MCP_CONTAINER_IMAGE_DIR = root;
    const uploadedReceipt = await tools.call('create_receipt', {
      store_name: 'Shop',
      total_price: 10,
      type: 'shopping',
      sync_to_cash_flow: false,
      local_file_path: path.join(root, 'receipt.png'),
    });
    expectSuccess(uploadedReceipt);

    const statementAccount = addAccount(fake, {
      institution_name: 'BCA',
      display_name: 'BCA Utama',
    });
    installStatementRpc(fake);
    const uploadedStatement = await tools.call('create_bank_statement', {
      account_id: statementAccount.id,
      bank_name: 'BCA',
      statement_period: '2026-10-01',
      opening_balance: 0,
      closing_balance: 0,
      items: [],
      local_file_path: path.join(root, 'nested', 'statement.pdf'),
    });
    expectSuccess(uploadedStatement);

    const uploadsBeforeRejected = fake.storage.uploads.length;
    const siblingReceipt = await tools.call('create_receipt', {
      store_name: 'Shop',
      total_price: 10,
      type: 'shopping',
      sync_to_cash_flow: false,
      local_file_path: path.join(sibling, 'secret.png'),
    });
    expectError(siblingReceipt);

    const invalidLocal = await tools.call('create_receipt', {
      store_name: 'Shop',
      total_price: 10,
      type: 'shopping',
      sync_to_cash_flow: false,
      local_file_path: path.join(root, 'invalid.png'),
    });
    expectError(invalidLocal, /valid/);

    const directoryReceipt = await tools.call('create_receipt', {
      store_name: 'Shop',
      total_price: 10,
      type: 'shopping',
      sync_to_cash_flow: false,
      local_file_path: path.join(root, 'directory.png'),
    });
    expectError(directoryReceipt);
    assert.equal(fake.storage.uploads.length, uploadsBeforeRejected);
  } finally {
    if (previousContainer === undefined) delete process.env.MCP_CONTAINER_IMAGE_DIR;
    else process.env.MCP_CONTAINER_IMAGE_DIR = previousContainer;
    if (previousHost === undefined) delete process.env.MCP_HOST_IMAGE_DIR;
    else process.env.MCP_HOST_IMAGE_DIR = previousHost;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('shared storage removal helper handles denied paths without storage calls', async () => {
  const fake = new FakeSupabase();
  fake.storage.put('receipts', `${USER_B}/shop/foreign.png`, PNG_BYTES, 'image/png');
  const client = {
    from: (table: string) => fake.from(table),
    storage: fake.storageApi,
  } as unknown as Parameters<typeof removeOwnedStorageObject>[0];

  const denied = await removeOwnedStorageObject(client, {
    bucket: 'receipts',
    table: 'receipts',
    userId: USER_A,
    filePath: `${USER_B}/shop/foreign.png`,
  });
  assert.equal(denied.removed, false);
  assert.match(String(denied.warning), /not owned/);
  assert.equal(fake.storage.removed.length, 0);
  assert.equal(fake.storage.has('receipts', `${USER_B}/shop/foreign.png`), true);
});

test('account tools enforce ownership and custodial defaults', async () => {
  const fake = new FakeSupabase();
  const tools = registerAll(fake);

  const created = await tools.call('create_account', {
    type: 'bank',
    institution_name: 'BSI',
    display_name: 'BSI Dana Amanah',
    ownership: 'custodial',
    owner_label: 'Bunda',
  });
  expectSuccess(created);
  const account = (created.data as Row).account as Row;
  assert.equal(account.include_in_net_worth, false);
  assert.equal(account.user_id, USER_A);

  const foreign = fake.addRow('accounts', {
    user_id: USER_B,
    type: 'bank',
    institution_name: 'BNI',
    display_name: 'BNI Foreign',
    currency: 'IDR',
    ownership: 'own',
    include_in_net_worth: true,
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
  });

  const listed = await tools.call('list_accounts', { status: 'all' });
  expectSuccess(listed);
  assert.equal(((listed.data as Row).accounts as Row[]).length, 1);

  expectError(await tools.call('update_account', {
    id: foreign.id,
    display_name: 'Hijacked',
  }), /not found or not owned/);
  expectError(await tools.call('archive_account', { id: foreign.id }), /not found or not owned/);
  expectError(await tools.call('create_account', {
    type: 'bank',
    display_name: 'No Institution',
  }), /institution_name is required/);
  expectError(await tools.call('create_account', {
    type: 'bank',
    institution_name: 'Jenius',
    display_name: 'Jenius Rupiah',
    account_last4: '1234567890',
  }), /account_last4/);

  const archived = await tools.call('archive_account', { id: account.id });
  expectSuccess(archived);
  assert.equal(((archived.data as Row).account as Row).status, 'closed');
  const archivedAgain = await tools.call('archive_account', { id: account.id });
  expectSuccess(archivedAgain);
  assert.equal((archivedAgain.data as Row).already_archived, true);
});

test('cash flow and statement tools link owned accounts and reject foreign accounts', async () => {
  const fake = new FakeSupabase();
  const tools = registerAll(fake);
  const jenius = fake.addRow('accounts', {
    user_id: USER_A,
    type: 'bank',
    institution_name: 'Jenius',
    display_name: 'Jenius Rupiah',
    account_last4: null,
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 0,
    opening_balance_at: '2026-01-01T00:00:00.000Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
  });
  const foreign = fake.addRow('accounts', {
    ...jenius,
    id: crypto.randomUUID(),
    user_id: USER_B,
    display_name: 'Foreign Bank',
  });

  const createdFlow = await tools.call('create_cash_flow_entry', {
    main_category: 'Food',
    expense: 25000,
    payment_method: 'Jenius',
    account_id: jenius.id,
  });
  expectSuccess(createdFlow);
  const entry = (createdFlow.data as Row).entry as Row;
  assert.equal(entry.account_id, jenius.id);
  assert.equal(entry.payment_method, 'Jenius Rupiah');

  const listedFlow = await tools.call('list_cash_flow', {
    page: 1,
    limit: 20,
    account_id: jenius.id,
  });
  expectSuccess(listedFlow);
  assert.equal(((listedFlow.data as Row).entries as Row[])[0].account_display_name, 'Jenius Rupiah');

  expectError(await tools.call('create_cash_flow_entry', {
    main_category: 'Food',
    expense: 1000,
    account_id: foreign.id,
  }), /not found or not owned/);
  expectError(await tools.call('list_cash_flow', {
    page: 1,
    limit: 20,
    account_id: foreign.id,
  }), /not found or not owned/);

  installStatementRpc(fake);
  const createdStatement = await tools.call('create_bank_statement', {
    account_id: jenius.id,
    statement_period: '2026-11-01',
    opening_balance: 100,
    closing_balance: 200,
    items: [],
  });
  expectSuccess(createdStatement);
  assert.equal((createdStatement.data as Row).account_id, jenius.id);
  assert.equal(fake.rpcCalls.at(-1)?.params.p_bank_name, 'Jenius Rupiah');
  assert.equal(fake.rpcCalls.at(-1)?.params.p_account_id, jenius.id);

  const uploadsBefore = fake.storage.uploads.length;
  expectError(await tools.call('create_bank_statement', {
    account_id: foreign.id,
    statement_period: '2026-11-01',
    opening_balance: 0,
    closing_balance: 0,
    items: [],
    pdf_base64: PDF_BYTES.toString('base64'),
  }), /not found or not owned/);
  assert.equal(fake.storage.uploads.length, uploadsBefore);

  fake.addRow('bank_statements', {
    id: STMT_A2,
    user_id: USER_A,
    account_id: jenius.id,
    bank_name: 'Jenius Rupiah',
    statement_period: '2026-11-01',
    opening_balance: 100,
    closing_balance: 200,
    file_path: null,
    total_items: 0,
  });
  const listedStatements = await tools.call('list_bank_statements', {
    account_id: jenius.id,
    limit: 20,
  });
  expectSuccess(listedStatements);
  const statements = (listedStatements.data as Row).statements as Row[];
  // The RPC-created statement plus the manually seeded one, both linked.
  assert.equal(statements.length, 2);
  assert.ok(statements.every((row) => row.account_id === jenius.id));
});

test('account transfer tools write two legs plus fee via RPC and validate ownership, currency, and amounts', async () => {
  const fake = new FakeSupabase();
  installTransferRpcs(fake);
  const tools = registerAll(fake);
  const bank = addAccount(fake, { display_name: 'BNI Utama' });
  const wallet = addAccount(fake, {
    type: 'cash',
    institution_name: null,
    display_name: 'Dompet Utama',
  });
  const usd = addAccount(fake, {
    institution_name: 'Jenius',
    display_name: 'Jenius USD',
    currency: 'USD',
  });
  const archived = addAccount(fake, { display_name: 'BNI Lama', status: 'closed' });
  const foreign = addAccount(fake, { user_id: USER_B, display_name: 'Foreign Bank' });

  const created = await tools.call('create_account_transfer', {
    from_account_id: bank.id,
    to_account_id: wallet.id,
    amount: 500000,
    fee: 2500,
    date: '2026-12-24T08:00:00+07:00',
    description: 'Tarik tunai',
  });
  expectSuccess(created);
  const transfer = (created.data as Row).transfer as Row;
  const groupId = transfer.transfer_group_id as string;
  assert.equal(fake.rpcCalls.at(-1)?.name, 'create_account_transfer');
  assert.equal(fake.rpcCalls.at(-1)?.params.p_user_id, USER_A);
  assert.equal(fake.rpcCalls.at(-1)?.params.p_amount, 500000);
  assert.equal(fake.rpcCalls.at(-1)?.params.p_fee, 2500);

  const groupRows = fake.table('cash_flow').filter((row) => row.transfer_group_id === groupId);
  assert.equal(groupRows.length, 3);
  const legs = groupRows.filter((row) => row.main_category === 'Transfer Antar Akun');
  assert.equal(legs.length, 2);
  assert.equal(legs.find((row) => row.account_id === bank.id)?.expense, 500000);
  assert.equal(legs.find((row) => row.account_id === wallet.id)?.income, 500000);
  const feeRow = groupRows.find((row) => row.sub_category === 'Biaya Transfer');
  assert.equal(feeRow?.expense, 2500);
  assert.equal(feeRow?.main_category, 'Kebutuhan (Needs)');

  // Single-row edits/deletes of transfer rows are rejected with directions
  // to the transfer tools, including the fee leg.
  expectError(await tools.call('update_cash_flow_entry', {
    id: legs[0].id,
    expense: 1,
  }), /update_account_transfer/);
  expectError(await tools.call('delete_cash_flow_entry', {
    id: feeRow?.id,
  }), /delete_account_transfer/);
  expectError(await tools.call('create_cash_flow_entry', {
    main_category: 'Transfer Antar Akun',
    expense: 1000,
    account_id: bank.id,
  }), /create_account_transfer/);
  assert.equal(fake.table('cash_flow').length, 3);

  // Validation happens in the handler before any RPC call.
  const rpcCallsBefore = fake.rpcCalls.length;
  expectError(await tools.call('create_account_transfer', {
    from_account_id: bank.id, to_account_id: wallet.id, amount: 0,
  }), /greater than zero/);
  expectError(await tools.call('create_account_transfer', {
    from_account_id: bank.id, to_account_id: wallet.id, amount: 1000, fee: -1,
  }), /fee cannot be negative/);
  expectError(await tools.call('create_account_transfer', {
    from_account_id: bank.id, to_account_id: bank.id, amount: 1000,
  }), /must differ/);
  expectError(await tools.call('create_account_transfer', {
    from_account_id: bank.id, to_account_id: usd.id, amount: 1000,
  }), /share a currency/);
  expectError(await tools.call('create_account_transfer', {
    from_account_id: archived.id, to_account_id: wallet.id, amount: 1000,
  }), /archived/);
  expectError(await tools.call('create_account_transfer', {
    from_account_id: foreign.id, to_account_id: wallet.id, amount: 1000,
  }), /not found or not owned/);
  assert.equal(fake.rpcCalls.length, rpcCallsBefore);

  const updated = await tools.call('update_account_transfer', {
    transfer_group_id: groupId,
    from_account_id: bank.id,
    to_account_id: wallet.id,
    amount: 600000,
    fee: 0,
  });
  expectSuccess(updated);
  const updatedRows = fake.table('cash_flow').filter((row) => row.transfer_group_id === groupId);
  assert.equal(updatedRows.length, 2);
  assert.equal(updatedRows.find((row) => row.account_id === wallet.id)?.income, 600000);

  const deleted = await tools.call('delete_account_transfer', {
    transfer_group_id: groupId,
  });
  expectSuccess(deleted);
  assert.equal(((deleted.data as Row).transfer as Row).deleted_rows, 2);
  assert.equal(fake.table('cash_flow').length, 0);
  expectError(await tools.call('delete_account_transfer', {
    transfer_group_id: groupId,
  }), /not found/);
});

test('list_accounts merges current_balance, balance_source, and balance_as_of from account_balances', async () => {
  const fake = new FakeSupabase();
  const tools = registerAll(fake);
  const bank = addAccount(fake, { display_name: 'BNI Utama' });
  const custodial = addAccount(fake, {
    institution_name: 'BSI',
    display_name: 'BSI Dana Amanah',
    ownership: 'custodial',
    include_in_net_worth: false,
  });
  fake.addRow('account_balances', {
    account_id: bank.id,
    user_id: USER_A,
    current_balance: 1234567,
    balance_source: 'latest_statement',
    balance_as_of: '2026-12-01T00:00:00.000Z',
  });
  fake.addRow('account_balances', {
    account_id: custodial.id,
    user_id: USER_A,
    current_balance: 500000,
    balance_source: 'latest_statement',
    balance_as_of: '2026-12-01T00:00:00.000Z',
  });
  // A foreign balance row for the same account id must never leak in.
  fake.addRow('account_balances', {
    account_id: bank.id,
    user_id: USER_B,
    current_balance: 999,
    balance_source: 'opening_plus_ledger',
    balance_as_of: '2026-01-01T00:00:00.000Z',
  });

  const listed = await tools.call('list_accounts', {});
  expectSuccess(listed);
  const accounts = (listed.data as Row).accounts as Row[];
  assert.equal(accounts.length, 2);
  const listedBank = accounts.find((row) => row.id === bank.id);
  assert.equal(listedBank?.current_balance, 1234567);
  assert.equal(listedBank?.balance_source, 'latest_statement');
  assert.equal(listedBank?.balance_as_of, '2026-12-01T00:00:00.000Z');
  const listedCustodial = accounts.find((row) => row.id === custodial.id);
  assert.equal(listedCustodial?.current_balance, 500000);
  assert.equal(listedCustodial?.include_in_net_worth, false);
});

test('create_bank_statement requires account_id and update_bank_statement cannot unlink it', async () => {
  const fake = new FakeSupabase();
  installStatementRpc(fake);
  const tools = registerAll(fake);
  const bank = addAccount(fake, { display_name: 'BNI Utama' });

  const rpcCallsBefore = fake.rpcCalls.length;
  expectError(await tools.call('create_bank_statement', {
    bank_name: 'BNI',
    statement_period: '2026-11-01',
    opening_balance: 0,
    closing_balance: 0,
    items: [],
    pdf_base64: PDF_BYTES.toString('base64'),
  }), /account_id is required/);
  assert.equal(fake.rpcCalls.length, rpcCallsBefore);
  assert.equal(fake.storage.uploads.length, 0);
  assert.equal(fake.table('bank_statements').length, 0);

  // bank_name stays accepted as an optional legacy snapshot.
  const created = await tools.call('create_bank_statement', {
    account_id: bank.id,
    bank_name: 'BNI Legacy Snapshot',
    statement_period: '2026-11-01',
    opening_balance: 100,
    closing_balance: 200,
    items: [],
  });
  expectSuccess(created);
  assert.equal((created.data as Row).account_id, bank.id);
  assert.equal(fake.rpcCalls.at(-1)?.params.p_bank_name, 'BNI Legacy Snapshot');
  assert.equal(fake.rpcCalls.at(-1)?.params.p_account_id, bank.id);
  const statementId = (created.data as Row).statement_id;

  expectError(await tools.call('update_bank_statement', {
    id: statementId,
    account_id: null,
  }), /cannot be unlinked/);
  expectError(await tools.call('update_bank_statement', {
    id: statementId,
    bank_name: 'Renamed Snapshot',
  }), /account snapshot/);
  const stored = fake.table('bank_statements').find((row) => row.id === statementId);
  assert.equal(stored?.account_id, bank.id);
  assert.equal(stored?.bank_name, 'BNI Legacy Snapshot');
});

test('analytics and cash flow summary fallbacks exclude transfer legs but keep the fee expense', async () => {
  const fake = new FakeSupabase();
  // No RPC handlers: both tools must use the paginated fallback.
  const tools = registerAll(fake);
  const groupId = crypto.randomUUID();
  fake.addRow('cash_flow', {
    user_id: USER_A, date: '2026-12-01', main_category: 'Pendapatan (Income)',
    income: 1000000, expense: 0, payment_method: 'BNI Utama', transfer_group_id: null,
  });
  fake.addRow('cash_flow', {
    user_id: USER_A, date: '2026-12-02', main_category: 'Kebutuhan (Needs)',
    income: 0, expense: 200000, payment_method: 'BNI Utama', transfer_group_id: null,
  });
  fake.addRow('cash_flow', {
    user_id: USER_A, date: '2026-12-03', main_category: 'Transfer Antar Akun',
    sub_category: 'Transfer Keluar', income: 0, expense: 500000,
    payment_method: 'BNI Utama', transfer_group_id: groupId,
  });
  fake.addRow('cash_flow', {
    user_id: USER_A, date: '2026-12-03', main_category: 'Transfer Antar Akun',
    sub_category: 'Transfer Masuk', income: 500000, expense: 0,
    payment_method: 'Dompet Utama', transfer_group_id: groupId,
  });
  fake.addRow('cash_flow', {
    user_id: USER_A, date: '2026-12-03', main_category: 'Kebutuhan (Needs)',
    sub_category: 'Biaya Transfer', income: 0, expense: 2500,
    payment_method: 'BNI Utama', transfer_group_id: groupId,
  });

  const analytics = await tools.call('get_financial_analytics', { range: 'ALL' });
  expectSuccess(analytics);
  assert.equal(analytics.data.source, 'paginated_query');
  assert.equal(analytics.data.totalIncome, 1000000);
  assert.equal(analytics.data.totalExpense, 202500);
  assert.equal(analytics.data.transactionCount, 3);
  const breakdown = analytics.data.categoryBreakdown as Record<string, Row>;
  assert.equal(breakdown['Transfer Antar Akun'], undefined);
  assert.equal(breakdown['Kebutuhan (Needs)'].expense, 202500);

  const summary = await tools.call('get_cash_flow_summary', {});
  expectSuccess(summary);
  assert.equal(summary.data.source, 'paginated_query');
  assert.equal(summary.data.totalIncome, 1000000);
  assert.equal(summary.data.totalExpense, 202500);
  assert.equal(summary.data.netBalance, 797500);
  assert.equal(summary.data.transactionCount, 3);
});

test('cash wallet tools are a deprecated alias over cash accounts with account_balances', async () => {
  const fake = new FakeSupabase();
  const tools = registerAll(fake);
  const bank = addAccount(fake, { display_name: 'BNI Utama' });
  const foreignCash = addAccount(fake, {
    user_id: USER_B,
    type: 'cash',
    institution_name: null,
    display_name: 'Foreign Cash',
  });

  const created = await tools.call('create_cash_wallet', {
    name: 'Dompet Utama',
    opening_balance: 100000,
  });
  expectSuccess(created);
  const wallet = (created.data as Row).wallet as Row;
  assert.equal(wallet.current_balance, 100000);
  assert.equal(wallet.account_id, wallet.id);
  const accountRow = fake.table('accounts').find((row) => row.id === wallet.id);
  assert.equal(accountRow?.type, 'cash');
  assert.equal(accountRow?.display_name, 'Dompet Utama');
  assert.equal(fake.table('cash_wallets').length, 0);

  // Balance comes from account_balances, not payment_method name matching:
  // this legacy-named expense must not move the listed balance.
  fake.addRow('cash_flow', {
    user_id: USER_A, date: '2026-12-03', main_category: 'Kebutuhan (Needs)',
    income: 0, expense: 99999, payment_method: 'Dompet Utama', account_id: null,
  });
  fake.addRow('account_balances', {
    account_id: wallet.id,
    user_id: USER_A,
    current_balance: 75000,
    balance_source: 'opening_plus_ledger',
    balance_as_of: '2026-12-01T00:00:00.000Z',
  });

  const listed = await tools.call('list_cash_wallets', {});
  expectSuccess(listed);
  const wallets = (listed.data as Row).wallets as Row[];
  assert.equal(wallets.length, 1);
  assert.equal(wallets[0].id, wallet.id);
  assert.equal(wallets[0].current_balance, 75000);
  assert.equal(wallets[0].balance_source, 'opening_plus_ledger');

  const updated = await tools.call('update_cash_wallet', {
    id: wallet.id,
    name: 'Dompet Belanja',
  });
  expectSuccess(updated);
  assert.equal(((updated.data as Row).wallet as Row).name, 'Dompet Belanja');
  assert.equal(fake.table('accounts').find((row) => row.id === wallet.id)?.display_name, 'Dompet Belanja');

  expectError(await tools.call('update_cash_wallet', {
    id: bank.id, name: 'Hijacked',
  }), /not a cash wallet/);
  expectError(await tools.call('delete_cash_wallet', {
    id: foreignCash.id,
  }), /not found or not owned/);

  const deleted = await tools.call('delete_cash_wallet', { id: wallet.id });
  expectSuccess(deleted);
  assert.equal((deleted.data as Row).archived, true);
  assert.equal((deleted.data as Row).deleted_id, wallet.id);
  // Archived, not hard-deleted: the account row and its history remain.
  assert.equal(fake.table('accounts').find((row) => row.id === wallet.id)?.status, 'closed');
  const listedAfter = await tools.call('list_cash_wallets', {});
  expectSuccess(listedAfter);
  assert.equal(((listedAfter.data as Row).wallets as Row[]).length, 0);
  const deletedAgain = await tools.call('delete_cash_wallet', { id: wallet.id });
  expectSuccess(deletedAgain);
  assert.equal((deletedAgain.data as Row).already_archived, true);
});

test('update_cash_flow_entry rejects a refund row and leaves it unchanged', async () => {
  const fake = new FakeSupabase();
  const tools = registerAll(fake);
  const refund = fake.addRow('cash_flow', {
    user_id: USER_A,
    date: '2026-12-24T08:00:00.000Z',
    main_category: 'Kebutuhan (Needs)',
    description: 'Refund kopi',
    income: 0,
    expense: -605,
    transfer_group_id: null,
  });
  const before = { ...refund };

  expectError(
    await tools.call('update_cash_flow_entry', { id: refund.id, expense: 605, description: 'Diubah' }),
    /Pengembalian dana tidak dapat diedit/,
  );
  assert.deepEqual(fake.table('cash_flow'), [before]);
});
