import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BackgroundModule from './index'
import type { MessageSenderInfo } from './index'
import type { PendingBibitCapture } from '../shared/capture'

const EXT_ID = 'test-extension-id'
const POPUP_URL = `chrome-extension://${EXT_ID}/popup.html`
const API_KEY = `ft_sync_${'a'.repeat(64)}`

const popupSender: MessageSenderInfo = { id: EXT_ID, url: POPUP_URL }
const contentSender: MessageSenderInfo = {
  id: EXT_ID,
  url: 'https://app.bibit.id/portfolio',
  frameId: 0,
  tab: { id: 7 },
}

function portfolioPayload(itemCount = 1) {
  return {
    message: 'Success retrieve your portfolio',
    data: {
      marketvalue: 559327.83,
      invested: 551477.03,
      profitloss: 7850.8,
      results: [
        {
          name: 'Pasar Uang',
          items: Array.from({ length: itemCount }, (_, index) => ({
            invested: 100,
            marketvalue: 110,
            profitloss: 10,
            product: { product_id: index + 1, symbol: `RD${index}`, name: `Fund ${index}` },
          })),
        },
      ],
    },
  }
}

interface StorageAreaMock {
  data: Map<string, unknown>
  setAccessLevel: (options: { accessLevel: string }) => Promise<void>
  get: (keys: string) => Promise<Record<string, unknown>>
  set: (items: Record<string, unknown>) => Promise<void>
  remove: (keys: string) => Promise<void>
}

function createArea(): StorageAreaMock {
  const data = new Map<string, unknown>()
  return {
    data,
    async setAccessLevel() {},
    async get(keys: string) {
      return data.has(keys) ? { [keys]: data.get(keys) } : {}
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) data.set(key, value)
    },
    async remove(keys: string) {
      data.delete(keys)
    },
  }
}

interface FetchResponseMock {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

interface FetchMock {
  calls: Array<[string, RequestInit]>
  response: FetchResponseMock
  mockResolvedValue: (response: FetchResponseMock) => void
}

type MessageListener = (
  message: unknown,
  sender: MessageSenderInfo,
  sendResponse: (res: unknown) => void,
) => boolean | void

let sessionArea: StorageAreaMock
let localArea: StorageAreaMock
let mainListener: MessageListener | undefined
let activeTab: { id: number; url?: string } | undefined
let fetchMock: FetchMock
let mod: typeof BackgroundModule

beforeEach(async () => {
  vi.resetModules()
  sessionArea = createArea()
  localArea = createArea()
  activeTab = { id: 7, url: 'https://app.bibit.id/portfolio' }
  mainListener = undefined

  const calls: Array<[string, RequestInit]> = []
  const fetchFn = async (url: string, init: RequestInit) => {
    calls.push([url, init])
    return fetchMock.response
  }
  fetchMock = {
    calls,
    response: { ok: true, status: 200, json: async () => ({ success: true }) },
    mockResolvedValue(response: FetchResponseMock) {
      fetchMock.response = response
    },
  }

  const chromeMock = {
    runtime: {
      id: EXT_ID,
      getURL: (path: string) => `chrome-extension://${EXT_ID}/${path}`,
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn((listener: MessageListener) => {
          mainListener = listener
        }),
      },
    },
    storage: { session: sessionArea, local: localArea },
    tabs: {
      query: vi.fn(async () => (activeTab ? [activeTab] : [])),
    },
  }

  Object.assign(globalThis, { chrome: chromeMock, fetch: fetchFn })
  // Dynamic import is required because the background module registers
  // listeners and reads globals once at module load.
  mod = await import('./index')
})

async function capturePortfolio(payload: unknown = portfolioPayload()): Promise<boolean> {
  const res = await mod.handleCapture(contentSender, {
    type: 'CAPTURE_BIBIT_PAYLOAD',
    kind: 'portfolio',
    payload,
  })
  return res.success
}

function getRecord(tabId = 7): PendingBibitCapture | undefined {
  return sessionArea.data.get(`bibit_capture:${tabId}`) as PendingBibitCapture | undefined
}

describe('background capture validation', () => {
  it('rejects forged or non-Bibit senders and malformed payloads', async () => {
    const badSenders: MessageSenderInfo[] = [
      { ...contentSender, id: 'other-extension' },
      { ...contentSender, id: undefined },
      { ...contentSender, frameId: 1 },
      { ...contentSender, url: 'https://evil.example/portfolio' },
      { ...contentSender, url: 'https://app.bibit.id.evil.example/portfolio' },
      { ...contentSender, url: undefined },
      { ...contentSender, tab: undefined },
      { id: EXT_ID, url: 'https://app.bibit.id/portfolio', frameId: 0 },
    ]
    for (const sender of badSenders) {
      const res = await mod.handleCapture(sender, {
        type: 'CAPTURE_BIBIT_PAYLOAD',
        kind: 'portfolio',
        payload: portfolioPayload(),
      })
      expect(res.success).toBe(false)
    }

    const malformed = await mod.handleCapture(contentSender, {
      type: 'CAPTURE_BIBIT_PAYLOAD',
      kind: 'portfolio',
      payload: { data: { marketvalue: '100', invested: 1, profitloss: 0, results: [] } },
    })
    expect(malformed.success).toBe(false)

    const badRdn = await mod.handleCapture(contentSender, {
      type: 'CAPTURE_BIBIT_PAYLOAD',
      kind: 'rdn',
      payload: { data: { trading_balance: '98380' } },
    })
    expect(badRdn.success).toBe(false)

    expect(sessionArea.data.size).toBe(0)
  })

  it('stores bounded normalized capture with capture id and 5 minute expiry', async () => {
    const tooMany = await capturePortfolio(portfolioPayload(201))
    expect(tooMany).toBe(false)
    expect(getRecord()).toBeUndefined()

    const ok = await capturePortfolio()
    expect(ok).toBe(true)
    const record = getRecord()
    expect(record).toBeDefined()
    expect(record!.captureId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(record!.expiresAt).toBeGreaterThan(Date.now() + 290_000)
    expect(record!.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000)
    expect(record!.data.data.result).toHaveLength(1)
    expect(record!.data.data.result[0]).toMatchObject({ id: 1, symbol: 'RD0', name: 'Fund 0' })
  })

  it('merges RDN balance into captured portfolio', async () => {
    const rdn = await mod.handleCapture(contentSender, {
      type: 'CAPTURE_BIBIT_PAYLOAD',
      kind: 'rdn',
      payload: { data: { trading_balance: 98380 } },
    })
    expect(rdn.success).toBe(true)
    expect(getRecord()).toBeUndefined()

    await capturePortfolio()
    const first = getRecord()
    expect(first!.data.data.trading_balance).toBe(98380)

    await mod.handleCapture(contentSender, {
      type: 'CAPTURE_BIBIT_PAYLOAD',
      kind: 'rdn',
      payload: { data: { trading_balance: 120000 } },
    })
    const second = getRecord()
    expect(second!.data.data.trading_balance).toBe(120000)
    expect(second!.captureId).not.toBe(first!.captureId)
  })
})

describe('popup pending capture lookup', () => {
  it('returns capture only to the extension popup for an active Bibit tab', async () => {
    await capturePortfolio()
    const record = getRecord()!

    expect((await mod.handleGetPendingCapture(contentSender)).success).toBe(false)
    expect((await mod.handleGetPendingCapture({ ...popupSender, id: 'other' })).success).toBe(false)
    expect(
      (await mod.handleGetPendingCapture({ id: EXT_ID, url: `${POPUP_URL}#frag` })).success,
    ).toBe(false)

    const res = await mod.handleGetPendingCapture(popupSender)
    expect(res.success).toBe(true)
    expect(res.capture?.captureId).toBe(record.captureId)
    expect(res.capture?.data.data.marketvalue).toBe(559327.83)

    activeTab = { id: 7, url: 'https://evil.example/' }
    expect((await mod.handleGetPendingCapture(popupSender)).success).toBe(false)
    activeTab = undefined
    expect((await mod.handleGetPendingCapture(popupSender)).success).toBe(false)
  })
})

describe('popup confirm sync', () => {
  it('requires popup sender, active Bibit tab, matching id and stored api key', async () => {
    await capturePortfolio()
    const captureId = getRecord()!.captureId

    const wrongSender = await mod.handleConfirmSync(contentSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(wrongSender.success).toBe(false)
    expect(wrongSender.error).toBe('Unauthorized')
    expect(fetchMock.calls).toHaveLength(0)

    const missingKey = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(missingKey.success).toBe(false)
    expect(fetchMock.calls).toHaveLength(0)
    expect(getRecord()?.captureId).toBe(captureId)

    await localArea.set({ fintrack_api_key: 'not-a-valid-key' })
    const invalidKey = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(invalidKey.success).toBe(false)
    expect(fetchMock.calls).toHaveLength(0)

    await localArea.set({ fintrack_api_key: API_KEY })
    activeTab = { id: 7, url: 'https://evil.example/' }
    const badTab = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(badTab.success).toBe(false)
    expect(fetchMock.calls).toHaveLength(0)
  })

  it('posts the exact pending payload with only the stored api key and consumes it once', async () => {
    await capturePortfolio()
    await localArea.set({ fintrack_api_key: API_KEY })
    const captureId = getRecord()!.captureId

    const res = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(res).toEqual({ success: true })
    expect(fetchMock.calls).toHaveLength(1)
    const [url, init] = fetchMock.calls[0]
    expect(url).toBe('https://fintrek.web.id/api/investments/sync/bibit')
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY },
    })
    expect(JSON.parse(String(init.body)).data.marketvalue).toBe(559327.83)
    expect(getRecord()).toBeUndefined()

    const second = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(second.success).toBe(false)
    expect(second.stale).toBe(true)
    expect(fetchMock.calls).toHaveLength(1)
  })

  it('rejects stale replaced capture ids and keeps the new capture pending', async () => {
    await capturePortfolio()
    await localArea.set({ fintrack_api_key: API_KEY })
    const firstId = getRecord()!.captureId

    await capturePortfolio()
    const secondId = getRecord()!.captureId
    expect(secondId).not.toBe(firstId)

    const stale = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId: firstId,
    })
    expect(stale.success).toBe(false)
    expect(stale.stale).toBe(true)
    expect(fetchMock.calls).toHaveLength(0)
    expect(getRecord()?.captureId).toBe(secondId)

    const ok = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId: secondId,
    })
    expect(ok.success).toBe(true)
    expect(fetchMock.calls).toHaveLength(1)
  })

  it('rejects expired capture ids and malformed capture ids without posting', async () => {
    await capturePortfolio()
    await localArea.set({ fintrack_api_key: API_KEY })
    const record = getRecord()!
    record.expiresAt = Date.now() - 1

    const expired = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId: record.captureId,
    })
    expect(expired.success).toBe(false)
    expect(fetchMock.calls).toHaveLength(0)
    expect(getRecord()).toBeUndefined()

    const malformed = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId: 'x'.repeat(10000),
    })
    expect(malformed.success).toBe(false)
    expect(fetchMock.calls).toHaveLength(0)
  })

  it('allows only one concurrent confirmation to post', async () => {
    await capturePortfolio()
    await localArea.set({ fintrack_api_key: API_KEY })
    const captureId = getRecord()!.captureId

    const [first, second] = await Promise.all([
      mod.handleConfirmSync(popupSender, { type: 'CONFIRM_BIBIT_SYNC', captureId }),
      mod.handleConfirmSync(popupSender, { type: 'CONFIRM_BIBIT_SYNC', captureId }),
    ])
    const successes = [first, second].filter((res) => res.success)
    expect(successes).toHaveLength(1)
    expect(fetchMock.calls).toHaveLength(1)
  })

  it('returns sanitized failures without response bodies or credentials', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await capturePortfolio()
    await localArea.set({ fintrack_api_key: API_KEY })
    const captureId = getRecord()!.captureId
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ success: false, error: `internal secret ${API_KEY}` }),
    })

    const res = await mod.handleConfirmSync(popupSender, {
      type: 'CONFIRM_BIBIT_SYNC',
      captureId,
    })
    expect(res.success).toBe(false)
    expect(res.error).toBe('Sinkronisasi gagal.')
    expect(JSON.stringify(res)).not.toContain(API_KEY)
    expect(JSON.stringify(res)).not.toContain('internal secret')
    expect(logSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
  })
})

describe('message listener routing', () => {
  it('handles known messages and ignores unknown types or HTTP-only auth requests', async () => {
    expect(mainListener).toBeTypeOf('function')

    const authResponse = vi.fn()
    const authHandled = mainListener!({ type: 'GET_AUTH_TOKEN' }, contentSender, authResponse)
    expect(authHandled).toBe(false)
    expect(authResponse).not.toHaveBeenCalled()

    const { promise: capturePromise, resolve: resolveCapture } = Promise.withResolvers<unknown>()
    const handled = mainListener!(
      { type: 'CAPTURE_BIBIT_PAYLOAD', kind: 'portfolio', payload: portfolioPayload() },
      contentSender,
      resolveCapture,
    )
    expect(handled).toBe(true)
    expect(await capturePromise).toEqual({ success: true })
    expect(getRecord()).toBeDefined()

    const { promise: forgedPromise, resolve: resolveForged } = Promise.withResolvers<unknown>()
    const forgedHandled = mainListener!(
      { type: 'CAPTURE_BIBIT_PAYLOAD', kind: 'portfolio', payload: portfolioPayload() },
      { ...contentSender, id: 'other' },
      resolveForged,
    )
    expect(forgedHandled).toBe(true)
    expect(await forgedPromise).toEqual({ success: false })
  })
})
