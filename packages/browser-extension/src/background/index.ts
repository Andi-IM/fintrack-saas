import { normalizeBibitPayload, normalizeRdnBalance, type BibitPayload } from '../shared/validation'
import {
  BIBIT_ORIGIN,
  CAPTURE_BIBIT_PAYLOAD,
  CAPTURE_TTL_MS,
  CONFIRM_BIBIT_SYNC,
  GET_PENDING_BIBIT_CAPTURE,
  SYNC_ENDPOINT,
  type PendingBibitCapture,
} from '../shared/capture'

export interface MessageSenderInfo {
  id?: string
  url?: string
  frameId?: number
  tab?: { id?: number }
}

interface CaptureMessage {
  type: typeof CAPTURE_BIBIT_PAYLOAD
  kind?: 'portfolio' | 'rdn'
  payload?: unknown
}

interface ConfirmMessage {
  type: typeof CONFIRM_BIBIT_SYNC
  captureId?: unknown
}

interface RdnRecord {
  balance: number
  expiresAt: number
}

const API_KEY_STORAGE = 'fintrack_api_key'
const API_KEY_PATTERN = /^ft_sync_[0-9a-f]{64}$/
const CAPTURE_ID_PATTERN = /^[0-9a-f-]{36}$/i

const captureKey = (tabId: number) => `bibit_capture:${tabId}`
const rdnKey = (tabId: number) => `bibit_rdn:${tabId}`
const consuming = new Set<number>()

function originOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

export function isTrustedExtensionSender(sender: MessageSenderInfo): boolean {
  return Boolean(chrome.runtime?.id && sender?.id === chrome.runtime.id)
}

export function isBibitContentSender(sender: MessageSenderInfo): boolean {
  return (
    isTrustedExtensionSender(sender) &&
    sender.frameId === 0 &&
    typeof sender.tab?.id === 'number' &&
    originOf(sender.url) === BIBIT_ORIGIN
  )
}

export function isPopupSender(sender: MessageSenderInfo): boolean {
  return (
    isTrustedExtensionSender(sender) &&
    !sender.tab &&
    sender.url === chrome.runtime.getURL('popup.html')
  )
}

async function getActiveBibitTabId(): Promise<number | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (typeof tab?.id !== 'number') return null
    if (originOf(tab.url) !== BIBIT_ORIGIN) return null
    return tab.id
  } catch {
    return null
  }
}

async function readCapture(tabId: number): Promise<PendingBibitCapture | null> {
  const key = captureKey(tabId)
  const raw = await chrome.storage.session.get(key)
  const record = raw?.[key] as PendingBibitCapture | undefined
  if (!record || typeof record.captureId !== 'string' || typeof record.expiresAt !== 'number') return null
  if (record.expiresAt <= Date.now()) {
    await chrome.storage.session.remove(key)
    return null
  }
  return record
}

async function readRdn(tabId: number): Promise<number | null> {
  const key = rdnKey(tabId)
  const raw = await chrome.storage.session.get(key)
  const record = raw?.[key] as RdnRecord | undefined
  if (!record || typeof record.balance !== 'number' || typeof record.expiresAt !== 'number') return null
  if (record.expiresAt <= Date.now()) {
    await chrome.storage.session.remove(key)
    return null
  }
  return record.balance
}

export async function handleCapture(
  sender: MessageSenderInfo,
  message: CaptureMessage,
): Promise<{ success: boolean }> {
  if (!isBibitContentSender(sender)) return { success: false }
  const tabId = sender.tab!.id as number

  if (message.kind === 'rdn') {
    const balance = normalizeRdnBalance(message.payload)
    if (balance === null) return { success: false }
    const expiresAt = Date.now() + CAPTURE_TTL_MS
    await chrome.storage.session.set({ [rdnKey(tabId)]: { balance, expiresAt } satisfies RdnRecord })
    const existing = await readCapture(tabId)
    if (existing) {
      const data: BibitPayload = {
        ...existing.data,
        data: { ...existing.data.data, trading_balance: balance },
      }
      await chrome.storage.session.set({
        [captureKey(tabId)]: {
          captureId: crypto.randomUUID(),
          data,
          expiresAt,
        } satisfies PendingBibitCapture,
      })
    }
    return { success: true }
  }

  const payload = normalizeBibitPayload(message.payload)
  if (!payload) return { success: false }
  const rdn = await readRdn(tabId)
  const data: BibitPayload =
    rdn !== null ? { ...payload, data: { ...payload.data, trading_balance: rdn } } : payload
  const record: PendingBibitCapture = {
    captureId: crypto.randomUUID(),
    data,
    expiresAt: Date.now() + CAPTURE_TTL_MS,
  }
  await chrome.storage.session.set({ [captureKey(tabId)]: record })
  return { success: true }
}

export async function handleGetPendingCapture(
  sender: MessageSenderInfo,
): Promise<{ success: boolean; capture?: { captureId: string; data: BibitPayload } }> {
  if (!isPopupSender(sender)) return { success: false }
  const tabId = await getActiveBibitTabId()
  if (tabId === null) return { success: false }
  const record = await readCapture(tabId)
  if (!record) return { success: false }
  return {
    success: true,
    capture: { captureId: record.captureId, data: record.data },
  }
}

export async function handleConfirmSync(
  sender: MessageSenderInfo,
  message: ConfirmMessage,
): Promise<{ success: boolean; error?: string; stale?: boolean }> {
  if (!isPopupSender(sender)) return { success: false, error: 'Unauthorized' }
  const captureId = message.captureId
  if (typeof captureId !== 'string' || !CAPTURE_ID_PATTERN.test(captureId)) {
    return { success: false, error: 'Permintaan tidak valid.' }
  }

  const tabId = await getActiveBibitTabId()
  if (tabId === null) {
    return { success: false, error: 'Buka halaman portofolio Bibit di tab aktif terlebih dahulu.' }
  }
  if (consuming.has(tabId)) {
    return { success: false, error: 'Sinkronisasi sedang berjalan.' }
  }
  consuming.add(tabId)
  try {
    const record = await readCapture(tabId)
    if (!record || record.captureId !== captureId) {
      return {
        success: false,
        stale: true,
        error: 'Data Bibit sudah berubah atau kedaluwarsa. Tinjau ulang sebelum sinkronisasi.',
      }
    }

    const stored = await chrome.storage.local.get(API_KEY_STORAGE)
    const apiKey = typeof stored?.[API_KEY_STORAGE] === 'string' ? stored[API_KEY_STORAGE].trim() : ''
    if (!API_KEY_PATTERN.test(apiKey)) {
      return {
        success: false,
        error: 'FinTrack Sync Key belum diatur. Buat key di FinTrack Web lalu simpan di popup extension.',
      }
    }

    await chrome.storage.session.remove(captureKey(tabId))

    let response: Response
    try {
      response = await fetch(SYNC_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify(record.data),
      })
    } catch {
      return { success: false, error: 'Gagal menghubungi FinTrack.' }
    }

    const body = (await response.json().catch(() => null)) as { success?: unknown } | null
    if (!response.ok || body?.success !== true) {
      if (response.status === 401 || response.status === 403) {
        return { success: false, error: 'FinTrack Sync Key ditolak. Periksa key di popup extension.' }
      }
      if (response.status === 429) {
        return { success: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' }
      }
      return { success: false, error: 'Sinkronisasi gagal.' }
    }
    return { success: true }
  } finally {
    consuming.delete(tabId)
  }
}

async function restrictStorageToTrustedContexts(): Promise<void> {
  for (const area of [chrome.storage?.session, chrome.storage?.local]) {
    try {
      await area?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
    } catch {
      // Older browsers may not support access levels
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void restrictStorageToTrustedContexts()
})

chrome.runtime.onStartup.addListener(() => {
  void restrictStorageToTrustedContexts()
})

chrome.runtime.onMessage.addListener((message: unknown, sender: MessageSenderInfo, sendResponse) => {
  const type =
    message !== null && typeof message === 'object' && 'type' in message ? message.type : undefined
  if (type === CAPTURE_BIBIT_PAYLOAD) {
    void handleCapture(sender, message as CaptureMessage)
      .then(sendResponse)
      .catch(() => sendResponse({ success: false }))
    return true
  }
  if (type === GET_PENDING_BIBIT_CAPTURE) {
    void handleGetPendingCapture(sender)
      .then(sendResponse)
      .catch(() => sendResponse({ success: false }))
    return true
  }
  if (type === CONFIRM_BIBIT_SYNC) {
    void handleConfirmSync(sender, message as ConfirmMessage)
      .then(sendResponse)
      .catch(() => sendResponse({ success: false, error: 'Sinkronisasi gagal.' }))
    return true
  }
  return false
})

void restrictStorageToTrustedContexts()
