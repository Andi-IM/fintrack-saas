// Content script running in ISOLATED world on https://app.bibit.id/*
// Receives intercepted Bibit payloads from bibit-interceptor.ts, validates them
// and forwards them to the background worker. It never handles credentials or
// performs authenticated writes itself.

import { normalizeBibitPayload, normalizeRdnBalance, type BibitPayload } from '../shared/validation'
import { BIBIT_ORIGIN, CAPTURE_BIBIT_PAYLOAD } from '../shared/capture'

let toastElement: HTMLElement | null = null
let latestRdnBalance: number | null = null

function formatRupiah(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount)
}

function sendToBackground(kind: 'portfolio' | 'rdn', payload: unknown): void {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return
    chrome.runtime
      .sendMessage({ type: CAPTURE_BIBIT_PAYLOAD, kind, payload })
      .catch(() => {})
  } catch {
    // Extension was reloaded; the page needs a refresh to reconnect.
  }
}

function createButton(text: string, styles: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = text
  button.style.cssText = styles
  return button
}

function showToast(payload: BibitPayload) {
  if (toastElement) {
    toastElement.remove()
  }

  const marketValue = payload.data?.marketvalue ?? 0
  const profitLoss = payload.data?.profitloss ?? 0
  const isPositive = profitLoss >= 0

  toastElement = document.createElement('div')
  toastElement.id = 'fintrack-bibit-sync-toast'
  toastElement.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    z-index: 2147483647;
    background: #0f172a;
    color: #ffffff;
    border: 1px solid rgba(99, 102, 241, 0.4);
    border-radius: 12px;
    padding: 16px;
    width: 320px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 13px;
  `

  const header = document.createElement('div')
  header.style.cssText = 'display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;'

  const titleBox = document.createElement('div')
  const title = document.createElement('div')
  title.style.cssText = 'font-weight: 700; font-size: 13px; color: #f8fafc;'
  title.textContent = 'FinTrack Sync'
  const subtitle = document.createElement('div')
  subtitle.style.cssText = 'font-size: 11px; color: #94a3b8;'
  subtitle.textContent = 'Portofolio Bibit Terdeteksi'
  titleBox.append(title, subtitle)

  const closeButton = createButton('\u00d7', 'background: none; border: none; color: #64748b; cursor: pointer; font-size: 16px; padding: 0 4px; line-height: 1;')
  closeButton.id = 'fintrack-toast-close'
  closeButton.addEventListener('click', () => {
    toastElement?.remove()
    toastElement = null
  })
  header.append(titleBox, closeButton)

  const valueBox = document.createElement('div')
  valueBox.style.cssText = 'margin: 12px 0; padding: 10px; background: rgba(255, 255, 255, 0.05); border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.08);'
  const valueLabel = document.createElement('div')
  valueLabel.style.cssText = 'font-size: 11px; color: #94a3b8;'
  valueLabel.textContent = 'Nilai Portofolio:'
  const value = document.createElement('div')
  value.style.cssText = 'font-size: 16px; font-weight: 800; color: #ffffff; font-variant-numeric: tabular-nums;'
  value.textContent = formatRupiah(marketValue)
  const profit = document.createElement('div')
  profit.style.cssText = `font-size: 11px; font-weight: 600; color: ${isPositive ? '#34d399' : '#f87171'}; margin-top: 2px;`
  profit.textContent = `${isPositive ? '+' : ''}${formatRupiah(profitLoss)}`
  valueBox.append(valueLabel, value, profit)

  const hint = document.createElement('div')
  hint.style.cssText = 'font-size: 11px; color: #cbd5e1;'
  hint.textContent = 'Buka popup ekstensi FinTrack di toolbar untuk meninjau dan menyinkronkan data ke FinTrack.'

  toastElement.append(header, valueBox, hint)
  document.body.appendChild(toastElement)
}

// Listen for captured payload from main-world interceptor.
window.addEventListener('message', (event) => {
  if (event.source !== window) return
  if (event.origin !== BIBIT_ORIGIN) return
  if (!event.data || typeof event.data !== 'object') return
  if (event.data.type !== 'FINTRACK_BIBIT_PORTFOLIO_CAPTURED') return

  if (event.data.source === 'bibit_rdn') {
    const rdnBalance = normalizeRdnBalance(event.data.payload)
    if (rdnBalance === null) return
    latestRdnBalance = rdnBalance
    sendToBackground('rdn', event.data.payload)
    return
  }

  const payload = normalizeBibitPayload(event.data.payload)
  if (!payload) return
  sendToBackground('portfolio', event.data.payload)

  const merged: BibitPayload =
    latestRdnBalance !== null
      ? { ...payload, data: { ...payload.data, trading_balance: latestRdnBalance } }
      : payload
  showToast(merged)
})
