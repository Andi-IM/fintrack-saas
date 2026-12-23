import type { BibitPayload } from './validation'

export interface PendingBibitCapture {
  captureId: string
  data: BibitPayload
  expiresAt: number
}

export const BIBIT_ORIGIN = 'https://app.bibit.id'
export const SYNC_ENDPOINT = 'https://fintrek.web.id/api/investments/sync/bibit'
export const CAPTURE_TTL_MS = 5 * 60 * 1000

export const CAPTURE_BIBIT_PAYLOAD = 'CAPTURE_BIBIT_PAYLOAD'
export const GET_PENDING_BIBIT_CAPTURE = 'GET_PENDING_BIBIT_CAPTURE'
export const CONFIRM_BIBIT_SYNC = 'CONFIRM_BIBIT_SYNC'
