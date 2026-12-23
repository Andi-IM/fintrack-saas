import fs from 'node:fs';
import path from 'node:path';

export const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024;

export type MediaKind = 'pdf' | 'jpeg' | 'png' | 'webp';

export interface DetectedMedia {
  kind: MediaKind;
  mime: string;
  ext: string;
}

const MEDIA: Record<MediaKind, DetectedMedia> = {
  pdf: { kind: 'pdf', mime: 'application/pdf', ext: 'pdf' },
  jpeg: { kind: 'jpeg', mime: 'image/jpeg', ext: 'jpg' },
  png: { kind: 'png', mime: 'image/png', ext: 'png' },
  webp: { kind: 'webp', mime: 'image/webp', ext: 'webp' },
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function trimTrailingSeparators(value: string): string {
  const trimmed = value.replace(/[\\/]+$/, '');
  if (!trimmed) return value;
  if (/^[A-Za-z]:$/.test(trimmed)) return value;
  return trimmed;
}

function toPosix(value: string): string {
  return value.replace(/\\/g, '/');
}

function stripWindowsExtendedPrefix(value: string): string {
  if (value.startsWith('\\\\?\\UNC\\')) return `\\\\${value.slice(8)}`;
  if (value.startsWith('\\\\?\\')) return value.slice(4);
  return value;
}

function getConfiguredRoots(): { hostDir: string; containerDir: string; rootDir: string } {
  const hostDir = trimTrailingSeparators((process.env.MCP_HOST_IMAGE_DIR || '').trim());
  const containerDir = trimTrailingSeparators((process.env.MCP_CONTAINER_IMAGE_DIR || '').trim());
  return { hostDir, containerDir, rootDir: containerDir || hostDir };
}

/**
 * Maps a host filesystem path under MCP_HOST_IMAGE_DIR onto MCP_CONTAINER_IMAGE_DIR.
 * Only matches at a path segment boundary; returns the input unchanged otherwise.
 */
export function mapHostPathToContainer(hostPath: string): string {
  const { hostDir, containerDir } = getConfiguredRoots();
  if (!hostDir || !containerDir) return hostPath;
  const normalizedHost = toPosix(hostDir);
  const normalizedPath = toPosix(hostPath);
  if (normalizedPath === normalizedHost || normalizedPath.startsWith(`${normalizedHost}/`)) {
    return `${containerDir}${normalizedPath.slice(normalizedHost.length)}`;
  }
  return hostPath;
}

/**
 * Resolves an agent-supplied path to a real regular file inside the configured
 * image root (MCP_CONTAINER_IMAGE_DIR, else MCP_HOST_IMAGE_DIR). Returns null
 * when no root is configured, the path escapes the root, or the target is not
 * a regular file. Root-level path claims are never trusted.
 */
export function resolveFileOnDisk(candidatePath: string): string | null {
  if (typeof candidatePath !== 'string' || !candidatePath || candidatePath.includes('\0')) {
    return null;
  }
  const { hostDir, containerDir, rootDir } = getConfiguredRoots();
  if (!rootDir) return null;

  let realRoot: string;
  try {
    realRoot = stripWindowsExtendedPrefix(fs.realpathSync(path.resolve(rootDir)));
    if (!fs.statSync(realRoot).isDirectory()) return null;
  } catch {
    return null;
  }

  const normalizedCandidate = toPosix(candidatePath);
  let resolvedCandidate: string;
  if (hostDir && containerDir) {
    const normalizedHost = toPosix(hostDir);
    if (normalizedCandidate === normalizedHost || normalizedCandidate.startsWith(`${normalizedHost}/`)) {
      const relative = normalizedCandidate.slice(normalizedHost.length).replace(/^\/+/, '');
      resolvedCandidate = relative ? path.resolve(realRoot, relative) : realRoot;
    } else if (path.isAbsolute(candidatePath)) {
      resolvedCandidate = path.resolve(candidatePath);
    } else {
      resolvedCandidate = path.resolve(realRoot, candidatePath);
    }
  } else {
    resolvedCandidate = path.isAbsolute(candidatePath)
      ? path.resolve(candidatePath)
      : path.resolve(realRoot, candidatePath);
  }

  let realCandidate: string;
  try {
    realCandidate = stripWindowsExtendedPrefix(fs.realpathSync(resolvedCandidate));
  } catch {
    return null;
  }

  const relative = path.relative(realRoot, realCandidate);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    relative.startsWith('../') ||
    path.isAbsolute(relative)
  ) {
    return null;
  }

  try {
    if (!fs.statSync(realCandidate).isFile()) return null;
  } catch {
    return null;
  }
  return realCandidate;
}

function sameIdentity(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * Reads a confined local attachment by file descriptor, bounded to 10 MiB,
 * re-verifying realpath, identity and size across the open.
 */
export function readConfinedFile(candidatePath: string): Buffer {
  const { rootDir } = getConfiguredRoots();
  if (!rootDir) {
    throw new Error('Local file access is disabled: no image directory root is configured.');
  }
  const resolvedPath = resolveFileOnDisk(candidatePath);
  if (!resolvedPath) {
    throw new Error('Local file is unavailable or outside the configured image directory.');
  }

  const before = fs.statSync(resolvedPath);
  if (!before.isFile()) throw new Error('Local attachment must be a regular file.');
  if (before.size > MAX_LOCAL_FILE_BYTES) {
    throw new Error('Local attachment exceeds the 10 MiB size limit.');
  }

  const fd = fs.openSync(resolvedPath, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || !sameIdentity(before, opened) || opened.size !== before.size) {
      throw new Error('Local attachment changed while opening.');
    }
    if (opened.size > MAX_LOCAL_FILE_BYTES) {
      throw new Error('Local attachment exceeds the 10 MiB size limit.');
    }
    const resolvedAfterOpen = resolveFileOnDisk(candidatePath);
    if (resolvedAfterOpen !== resolvedPath) {
      throw new Error('Local attachment path changed while opening.');
    }
    const realAfterOpen = stripWindowsExtendedPrefix(fs.realpathSync(resolvedPath));
    if (realAfterOpen !== resolvedPath) {
      throw new Error('Local attachment path changed while opening.');
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const scratch = Buffer.alloc(64 * 1024);
    while (true) {
      const bytesRead = fs.readSync(fd, scratch, 0, scratch.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_LOCAL_FILE_BYTES) {
        throw new Error('Local attachment exceeds the 10 MiB size limit.');
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }

    const end = fs.fstatSync(fd);
    if (!sameIdentity(opened, end) || end.size !== opened.size) {
      throw new Error('Local attachment changed while reading.');
    }
    return Buffer.concat(chunks, total);
  } finally {
    fs.closeSync(fd);
  }
}

export function decodeBase64Attachment(input: string, label: string): Buffer {
  if (typeof input !== 'string') throw new Error(`${label} must be a base64 string.`);
  let rawInput = input;
  if (/^data:/i.test(rawInput)) {
    const comma = rawInput.indexOf(',');
    if (comma === -1) throw new Error(`${label} contains an invalid data URL.`);
    rawInput = rawInput.slice(comma + 1);
  }
  const raw = rawInput.replace(/\s+/g, '');
  if (!raw) throw new Error(`${label} contains no attachment data.`);
  const maxEncodedLength = Math.ceil(MAX_LOCAL_FILE_BYTES / 3) * 4;
  if (raw.length > maxEncodedLength) {
    throw new Error(`${label} exceeds the 10 MiB size limit.`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 === 1) {
    throw new Error(`${label} is not valid base64 data.`);
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) throw new Error(`${label} contains no attachment data.`);
  if (buffer.length > MAX_LOCAL_FILE_BYTES) {
    throw new Error(`${label} exceeds the 10 MiB size limit.`);
  }
  return buffer;
}

export function detectMediaKind(buffer: Buffer): DetectedMedia | null {
  if (buffer.length >= 5 && buffer.toString('latin1', 0, 5) === '%PDF-') return MEDIA.pdf;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return MEDIA.jpeg;
  if (buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return MEDIA.png;
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return MEDIA.webp;
  }
  return null;
}

export function requireMediaKind(buffer: Buffer, allowed: MediaKind[], label: string): DetectedMedia {
  const media = detectMediaKind(buffer);
  if (!media || !allowed.includes(media.kind)) {
    throw new Error(`${label} must be a valid ${allowed.map((kind) => kind.toUpperCase()).join('/')} file.`);
  }
  return media;
}
