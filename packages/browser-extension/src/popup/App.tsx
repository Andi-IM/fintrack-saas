import { useState, useEffect } from 'react'
import type { BibitPayload } from '../shared/validation'
import {
  CONFIRM_BIBIT_SYNC,
  GET_PENDING_BIBIT_CAPTURE,
  SYNC_ENDPOINT,
} from '../shared/capture'

interface PendingView {
  captureId: string
  data: BibitPayload
}

const API_KEY_PATTERN = /^ft_sync_[0-9a-f]{64}$/

function formatRupiah(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount)
}

async function fetchStoredKey(): Promise<string> {
  const stored = await chrome.storage.local.get(['fintrack_api_key'])
  return typeof stored?.fintrack_api_key === 'string' ? stored.fintrack_api_key : ''
}

async function fetchPendingCapture(): Promise<PendingView | null> {
  try {
    const res = await chrome.runtime.sendMessage({ type: GET_PENDING_BIBIT_CAPTURE })
    if (res?.success && typeof res.capture?.captureId === 'string' && res.capture.data) {
      return { captureId: res.capture.captureId, data: res.capture.data as BibitPayload }
    }
  } catch {
    // Background unavailable
  }
  return null
}

export function App() {
  const [apiKey, setApiKey] = useState<string>('')
  const [inputKey, setInputKey] = useState<string>('')
  const [isEditing, setIsEditing] = useState<boolean>(false)
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: 'success' | 'error' | '' }>({ text: '', type: '' })
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [pending, setPending] = useState<PendingView | null>(null)
  const [isSyncing, setIsSyncing] = useState<boolean>(false)
  const [syncMessage, setSyncMessage] = useState<{ text: string; type: 'success' | 'error' | '' }>({ text: '', type: '' })

  useEffect(() => {
    let active = true
    async function load() {
      const [storedKey, capture] = await Promise.all([fetchStoredKey(), fetchPendingCapture()])
      if (!active) return
      setApiKey(storedKey)
      setInputKey(storedKey)
      setPending(capture)
      setIsLoading(false)
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const handleSaveKey = async () => {
    const trimmed = inputKey.trim()
    if (!trimmed) {
      setStatusMessage({ text: 'API Key tidak boleh kosong.', type: 'error' })
      return
    }
    if (!API_KEY_PATTERN.test(trimmed)) {
      setStatusMessage({ text: 'Format tidak valid. Key harus diawali "ft_sync_" dan diikuti 64 karakter heksadesimal.', type: 'error' })
      return
    }
    await chrome.storage.local.set({ fintrack_api_key: trimmed })
    setApiKey(trimmed)
    setIsEditing(false)
    setStatusMessage({ text: 'API Key berhasil disimpan!', type: 'success' })
  }

  const handleDisconnect = async () => {
    await chrome.storage.local.remove(['fintrack_api_key'])
    setApiKey('')
    setInputKey('')
    setIsEditing(false)
    setStatusMessage({ text: 'Koneksi API Key diputuskan.', type: 'success' })
  }

  const handleOpenApp = () => {
    void chrome.tabs.create({ url: 'https://fintrek.web.id/investments' })
  }

  const handleOpenSettings = () => {
    void chrome.tabs.create({ url: 'https://fintrek.web.id/investments/settings' })
  }

  const handleConfirmSync = async () => {
    if (!pending || isSyncing) return
    setIsSyncing(true)
    setSyncMessage({ text: 'Menyinkronkan...', type: '' })
    try {
      const res = await chrome.runtime.sendMessage({
        type: CONFIRM_BIBIT_SYNC,
        captureId: pending.captureId,
      })
      if (res?.success) {
        setPending(null)
        setSyncMessage({ text: 'Berhasil disinkronkan ke FinTrack.', type: 'success' })
        return
      }
      setSyncMessage({ text: res?.error || 'Sinkronisasi gagal.', type: 'error' })
      if (res?.stale) {
        setPending(await fetchPendingCapture())
      }
    } catch {
      setSyncMessage({ text: 'Gagal menghubungi ekstensi. Muat ulang popup.', type: 'error' })
    } finally {
      setIsSyncing(false)
    }
  }

  if (isLoading) {
    return (
      <div style={{ width: '320px', padding: '24px', textAlign: 'center', fontFamily: 'sans-serif', color: '#64748b' }}>
        Memuat...
      </div>
    )
  }

  const isConnected = API_KEY_PATTERN.test(apiKey)

  return (
    <div style={{
      width: '320px',
      padding: '20px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      backgroundColor: '#ffffff',
      color: '#0f172a',
      boxSizing: 'border-box'
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
        <div style={{
          width: '36px',
          height: '36px',
          borderRadius: '10px',
          background: 'linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#ffffff',
          boxShadow: '0 4px 8px rgba(79, 70, 229, 0.25)',
          flexShrink: 0
        }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" />
            <polyline points="16 7 22 7 22 13" />
          </svg>
        </div>
        <div>
          <h2 style={{ fontSize: '15px', fontWeight: '700', margin: 0, color: '#1e1b4b' }}>FinTrack Sync</h2>
          <p style={{ fontSize: '11px', color: '#64748b', margin: 0 }}>Browser Extension Bibit</p>
        </div>
      </div>

      {/* Connection Status Card */}
      <div style={{
        padding: '12px 14px',
        borderRadius: '10px',
        backgroundColor: isConnected ? '#f0fdf4' : '#f8fafc',
        border: `1px solid ${isConnected ? '#bbf7d0' : '#e2e8f0'}`,
        marginBottom: '16px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isConnected ? '6px' : '0' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: isConnected ? '#16a34a' : '#94a3b8',
              display: 'inline-block'
            }} />
            <span style={{ fontSize: '12px', fontWeight: '600', color: isConnected ? '#15803d' : '#64748b' }}>
              {isConnected ? 'Terhubung ke FinTrack' : 'Belum Terhubung'}
            </span>
          </div>

          {isConnected && !isEditing && (
            <button
              onClick={() => setIsEditing(true)}
              style={{
                background: 'none',
                border: 'none',
                color: '#4f46e5',
                fontSize: '11px',
                fontWeight: '600',
                cursor: 'pointer',
                padding: '2px 4px'
              }}
            >
              Ubah
            </button>
          )}
        </div>

        {isConnected && !isEditing && (
          <div style={{ fontSize: '11px', color: '#475569', fontFamily: 'monospace' }}>
            {apiKey.slice(0, 14)}••••••••••
          </div>
        )}
      </div>

      {/* API Key Input Section */}
      {(!isConnected || isEditing) && (
        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', fontSize: '11px', fontWeight: '600', color: '#334155', marginBottom: '6px' }}>
            FinTrack Sync API Key:
          </label>
          <input
            type="password"
            placeholder="ft_sync_..."
            value={inputKey}
            onChange={(e) => setInputKey(e.target.value)}
            style={{
              width: '100%',
              padding: '9px 12px',
              fontSize: '12px',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              boxSizing: 'border-box',
              outline: 'none',
              fontFamily: 'monospace',
              marginBottom: '8px'
            }}
          />

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={() => void handleSaveKey()}
              style={{
                flex: 1,
                padding: '8px 12px',
                backgroundColor: '#4f46e5',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: '600',
                cursor: 'pointer'
              }}
            >
              Simpan Key
            </button>

            {isEditing && (
              <button
                onClick={() => {
                  setIsEditing(false)
                  setInputKey(apiKey)
                }}
                style={{
                  padding: '8px 12px',
                  backgroundColor: '#f1f5f9',
                  color: '#475569',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '12px',
                  cursor: 'pointer'
                }}
              >
                Batal
              </button>
            )}

            {isConnected && isEditing && (
              <button
                onClick={() => void handleDisconnect()}
                style={{
                  padding: '8px 10px',
                  backgroundColor: '#fee2e2',
                  color: '#b91c1c',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '11px',
                  fontWeight: '600',
                  cursor: 'pointer'
                }}
              >
                Hapus
              </button>
            )}
          </div>

          <div style={{ marginTop: '8px', fontSize: '11px', color: '#64748b' }}>
            Belum punya key?{' '}
            <span
              onClick={handleOpenSettings}
              style={{ color: '#4f46e5', cursor: 'pointer', textDecoration: 'underline' }}
            >
              Buat di FinTrack Web
            </span>
          </div>
        </div>
      )}

      {/* Status Alert */}
      {statusMessage.text && (
        <div style={{
          padding: '8px 12px',
          borderRadius: '6px',
          marginBottom: '14px',
          fontSize: '11px',
          backgroundColor: statusMessage.type === 'success' ? '#f0fdf4' : '#fef2f2',
          color: statusMessage.type === 'success' ? '#16a34a' : '#dc2626',
          border: `1px solid ${statusMessage.type === 'success' ? '#bbf7d0' : '#fecaca'}`
        }}>
          {statusMessage.text}
        </div>
      )}

      {/* Pending Bibit Capture Review */}
      <div style={{
        padding: '12px 14px',
        borderRadius: '10px',
        border: '1px solid #e2e8f0',
        backgroundColor: '#f8fafc',
        marginBottom: '16px',
        fontSize: '11px'
      }}>
        <div style={{ fontWeight: '700', fontSize: '12px', color: '#1e1b4b', marginBottom: '6px' }}>
          Data Bibit Tertangkap
        </div>
        {pending ? (
          <>
            <div style={{ color: '#475569', marginBottom: '4px' }}>
              Nilai Portofolio: <strong>{formatRupiah(pending.data.data.marketvalue)}</strong>
            </div>
            <div style={{ color: '#475569', marginBottom: '4px' }}>
              Profit/Loss: <strong>{formatRupiah(pending.data.data.profitloss)}</strong>
            </div>
            <div style={{ color: '#475569', marginBottom: '4px' }}>
              Saldo RDN: <strong>{typeof pending.data.data.trading_balance === 'number' ? formatRupiah(pending.data.data.trading_balance) : 'Tidak terdeteksi'}</strong>
            </div>
            <div style={{ color: '#475569', marginBottom: '4px' }}>
              Tujuan: <span style={{ fontFamily: 'monospace' }}>{SYNC_ENDPOINT}</span>
            </div>
            <div style={{ maxHeight: '120px', overflowY: 'auto', margin: '6px 0', borderTop: '1px solid #e2e8f0', paddingTop: '6px' }}>
              {pending.data.data.result.map((holding, index) => (
                <div key={`${holding.id}-${index}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#334155', padding: '2px 0' }}>
                  <span style={{ overflowWrap: 'anywhere' }}>
                    {holding.name}
                    {holding.symbol ? ` (${holding.symbol})` : ''}
                  </span>
                  <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {formatRupiah(holding.marketvalue)}
                  </span>
                </div>
              ))}
            </div>
            <button
              onClick={() => void handleConfirmSync()}
              disabled={isSyncing || !isConnected}
              style={{
                width: '100%',
                marginTop: '8px',
                padding: '9px 12px',
                backgroundColor: isSyncing || !isConnected ? '#a5b4fc' : '#4f46e5',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: '600',
                cursor: isSyncing || !isConnected ? 'not-allowed' : 'pointer'
              }}
            >
              {isSyncing ? 'Menyinkronkan...' : 'Sinkronkan ke FinTrack'}
            </button>
            {!isConnected && (
              <div style={{ color: '#b45309', marginTop: '6px' }}>
                Atur FinTrack Sync Key terlebih dahulu sebelum menyinkronkan.
              </div>
            )}
          </>
        ) : (
          <div style={{ color: '#64748b' }}>
            Belum ada data Bibit di tab aktif. Buka app.bibit.id lalu muat ulang halaman portofolio.
          </div>
        )}
        {syncMessage.text && (
          <div style={{
            marginTop: '8px',
            padding: '6px 8px',
            borderRadius: '6px',
            backgroundColor: syncMessage.type === 'success' ? '#f0fdf4' : syncMessage.type === 'error' ? '#fef2f2' : '#eef2ff',
            color: syncMessage.type === 'success' ? '#16a34a' : syncMessage.type === 'error' ? '#dc2626' : '#4338ca',
            border: `1px solid ${syncMessage.type === 'success' ? '#bbf7d0' : syncMessage.type === 'error' ? '#fecaca' : '#c7d2fe'}`
          }}>
            {syncMessage.text}
          </div>
        )}
      </div>

      {/* Main Action Button */}
      <button
        onClick={handleOpenApp}
        style={{
          width: '100%',
          padding: '10px 14px',
          backgroundColor: '#f8fafc',
          color: '#1e293b',
          border: '1px solid #cbd5e1',
          borderRadius: '8px',
          fontWeight: '600',
          fontSize: '12px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '6px'
        }}
      >
        <span>Buka Web App Investasi</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12h14" />
          <path d="M12 5l7 7-7 7" />
        </svg>
      </button>
    </div>
  )
}
