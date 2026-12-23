import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ServerConfig, isValidUuid } from '../config.js';

let supabaseClient: SupabaseClient | null = null;

export { isValidUuid };

export function getSupabaseClient(config: ServerConfig): SupabaseClient {
  if (config.supabaseClient) {
    return config.supabaseClient;
  }
  if (!supabaseClient) {
    supabaseClient = createClient(config.supabaseUrl, config.supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return supabaseClient;
}

/**
 * Always returns the fixed configured owner UUID. A caller-supplied user_id is
 * accepted only as an assertion that must match the configured UUID; it can
 * never select a different tenant.
 */
export function resolveTargetUserId(config: ServerConfig, customUserId?: string): string {
  const configured = typeof config.userId === 'string' ? config.userId.trim().toLowerCase() : '';
  if (!configured || !isValidUuid(configured)) {
    throw new Error('FINTRACK_USER_ID is not configured with a valid UUID.');
  }
  if (customUserId !== undefined && customUserId !== null) {
    const requested = String(customUserId).trim();
    if (!requested || requested.toLowerCase() !== configured) {
      throw new Error('user_id does not match the configured FINTRACK_USER_ID scope.');
    }
  }
  return configured;
}

export function ensureUserFilter(
  query: any,
  config: ServerConfig,
  customUserId?: string
) {
  const targetUserId = resolveTargetUserId(config, customUserId);
  return query.eq('user_id', targetUserId);
}
