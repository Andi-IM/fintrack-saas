import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { DetectedMedia } from './image-path.js';

function normalizeOwner(userId: string): string {
  return String(userId || '').trim().toLowerCase();
}

/**
 * Mirrors the database canonical storage key contract: <owner uuid>/<non-empty
 * relative path>, with no empty/dot segments, backslashes or percent escapes.
 * Legacy root-level objects are intentionally not accepted here.
 */
export function isCanonicalUserStoragePath(userId: string, filePath: string): boolean {
  if (typeof userId !== 'string' || typeof filePath !== 'string') return false;
  const owner = normalizeOwner(userId);
  if (!owner) return false;
  if (filePath.length <= owner.length + 1) return false;
  if (!filePath.startsWith(`${owner}/`)) return false;
  if (/[\\%\u0000-\u001f\u007f]/.test(filePath)) return false;
  if (filePath.includes('//') || filePath.endsWith('/')) return false;
  const segments = filePath.split('/');
  if (segments[0] !== owner) return false;
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

export function buildStorageObjectPath(userId: string, folderLabel: string, media: DetectedMedia): string {
  const owner = normalizeOwner(userId);
  const folder =
    String(folderLabel || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'file';
  const uniqueName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${media.ext}`;
  return `${owner}/${folder}/${uniqueName}`;
}

export async function assertOwnedStorageObject(
  client: SupabaseClient,
  bucket: string,
  userId: string,
  filePath: string
): Promise<void> {
  if (!isCanonicalUserStoragePath(userId, filePath)) {
    throw new Error('Storage path must be a canonical key under the configured user folder.');
  }
  let data: boolean | null = null;
  let error: unknown = null;
  try {
    const result = await client.storage.from(bucket).exists(filePath);
    data = result?.data ?? null;
    error = result?.error ?? null;
  } catch {
    throw new Error('Unable to verify the storage object.');
  }
  if (error || !data) {
    throw new Error(`Storage object was not found in the user's ${bucket} folder.`);
  }
}

function requireOwnedRecordPath(owner: string, filePath: unknown, label: string): string {
  if (typeof filePath !== 'string' || !filePath) {
    throw new Error(`${label} does not have an attached file.`);
  }
  if (!isCanonicalUserStoragePath(owner, filePath)) {
    throw new Error(`${label} storage path is not owned by the configured user.`);
  }
  return filePath;
}

/**
 * Resolves a stored object path from a same-owner database record. When both an
 * ID and a path are supplied they must agree. Never trusts a caller-supplied
 * path without a matching owned record.
 */
export async function resolveOwnedRecordFilePath(
  client: SupabaseClient,
  options: {
    table: string;
    userId: string;
    label: string;
    id?: string;
    filePath?: string;
  }
): Promise<string> {
  const owner = normalizeOwner(options.userId);
  if (!options.id && !options.filePath) {
    throw new Error('Either the record ID or file_path must be provided.');
  }

  if (options.id) {
    const { data, error } = await client
      .from(options.table)
      .select('id, file_path')
      .eq('user_id', owner)
      .eq('id', options.id)
      .single();
    if (error || !data) {
      throw new Error(`${options.label} not found or not owned by user: ${options.id}`);
    }
    if (options.filePath && data.file_path !== options.filePath) {
      throw new Error(`${options.label} file_path does not match the owned record.`);
    }
    return requireOwnedRecordPath(owner, data.file_path, options.label);
  }

  const { data, error } = await client
    .from(options.table)
    .select('id, file_path')
    .eq('user_id', owner)
    .eq('file_path', options.filePath)
    .limit(1);
  if (error) {
    throw new Error(`${options.label} not found or not owned by user.`);
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    throw new Error(`${options.label} not found or not owned by user for the supplied file_path.`);
  }
  return requireOwnedRecordPath(owner, row.file_path, options.label);
}

export async function removeUploadedObject(
  client: SupabaseClient,
  bucket: string,
  key: string | null
): Promise<void> {
  if (!key) return;
  try {
    await client.storage.from(bucket).remove([key]);
  } catch {
    // Best-effort compensation for a key newly uploaded by this operation.
  }
}

export async function removeOwnedStorageObject(
  client: SupabaseClient,
  options: {
    bucket: string;
    table: string;
    userId: string;
    filePath: string | null | undefined;
    recordId?: string;
  }
): Promise<{ removed: boolean; warning?: string }> {
  const filePath = options.filePath;
  if (!filePath) return { removed: false };
  const owner = normalizeOwner(options.userId);
  if (!isCanonicalUserStoragePath(owner, filePath)) {
    return {
      removed: false,
      warning: 'Storage object was not removed because its path is not owned by the configured user.',
    };
  }

  let references: Array<{ id?: unknown }> = [];
  try {
    const { data, error } = await client
      .from(options.table)
      .select('id')
      .eq('user_id', owner)
      .eq('file_path', filePath);
    if (error) {
      return {
        removed: false,
        warning: 'Storage object was not removed because its ownership references could not be verified.',
      };
    }
    references = Array.isArray(data) ? data : [];
  } catch {
    return {
      removed: false,
      warning: 'Storage object was not removed because its ownership references could not be verified.',
    };
  }

  if (references.some((row) => row && row.id !== options.recordId)) {
    return {
      removed: false,
      warning: 'Storage object was left in place because another record for the same user references the same file.',
    };
  }

  try {
    const { data, error } = await client.storage.from(options.bucket).remove([filePath]);
    if (error) {
      return { removed: false, warning: 'Storage object was not removed (not found or access denied).' };
    }
    if (Array.isArray(data) && data.length === 0) {
      return { removed: false, warning: 'Storage object was not found or access was denied; nothing was removed.' };
    }
    return { removed: true };
  } catch {
    return { removed: false, warning: 'Storage object was not removed (storage error).' };
  }
}
