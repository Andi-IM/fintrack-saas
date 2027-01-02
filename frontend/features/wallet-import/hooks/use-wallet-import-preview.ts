'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { previewWalletImport } from '@/features/wallet-import/actions/wallet-import'
import type { PreviewResult, PreviewWalletImportInput } from '@/features/wallet-import/types'

export function useWalletImportPreview() {
  const [preview, setPreview] = useState<PreviewResult | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(0)

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

  const run = useCallback(async (input: PreviewWalletImportInput): Promise<PreviewResult | null> => {
    const requestId = ++requestIdRef.current
    setPending(true)
    setError(null)
    try {
      const response = await previewWalletImport(input)
      if (requestIdRef.current !== requestId) return null
      if (!response.success) {
        setError(response.error || 'Gagal membuat pratinjau.')
        return null
      }
      const data = response.data ?? null
      setPreview(data)
      return data
    } catch {
      if (requestIdRef.current !== requestId) return null
      setError('Terjadi kesalahan saat membuat pratinjau. Coba lagi.')
      return null
    } finally {
      if (requestIdRef.current === requestId) {
        setPending(false)
      }
    }
  }, [])

  const reset = useCallback(() => {
    requestIdRef.current += 1
    setPreview(null)
    setPending(false)
    setError(null)
  }, [])

  return { preview, pending, error, run, reset }
}
