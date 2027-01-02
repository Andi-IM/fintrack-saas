'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileMeta } from '@/features/wallet-import/types'
import { WALLET_EVIDENCE_MAX_BYTES } from '@/lib/wallet-import/constants'

export const MAX_EVIDENCE_BYTES = WALLET_EVIDENCE_MAX_BYTES

const MIME_BY_EXTENSION: Record<string, FileMeta['mime']> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export interface EvidenceFileEntry {
  name: string
  file: File
  meta: FileMeta | null
  error: string | null
}

export function evidenceMimeForFile(file: File): FileMeta['mime'] | null {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase()
  if (extension && MIME_BY_EXTENSION[extension]) {
    return MIME_BY_EXTENSION[extension]
  }
  if (file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp') {
    return file.type
  }
  return null
}

export function validateEvidenceFile(file: File): string | null {
  if (!evidenceMimeForFile(file)) {
    return 'Format file harus PNG, JPEG, atau WebP.'
  }
  if (file.size > MAX_EVIDENCE_BYTES) {
    return 'Ukuran file lebih dari 4 MB dan ditolak. File tidak dikompres agar sidik jari tetap sama.'
  }
  return null
}

export interface EvidenceFileSelection {
  entries: EvidenceFileEntry[]
  metaList: FileMeta[]
  hashing: boolean
  hashedCount: number
  totalToHash: number
  errors: EvidenceFileEntry[]
  selectFiles: (files: File[]) => void
  reset: () => void
}

export async function sha256Hex(blob: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Browser tidak mendukung hashing SHA-256.')
  }
  const buffer = await blob.arrayBuffer()
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export function useEvidenceFileSelection(): EvidenceFileSelection {
  const [entries, setEntries] = useState<EvidenceFileEntry[]>([])
  const [hashedCount, setHashedCount] = useState(0)
  const [hashing, setHashing] = useState(false)
  const runIdRef = useRef(0)

  useEffect(() => {
    return () => {
      runIdRef.current += 1
    }
  }, [])

  const selectFiles = useCallback((files: File[]) => {
    const runId = ++runIdRef.current
    const nameCounts = new Map<string, number>()
    for (const file of files) {
      nameCounts.set(file.name, (nameCounts.get(file.name) ?? 0) + 1)
    }

    const initial: EvidenceFileEntry[] = files.map((file) => {
      const duplicate = (nameCounts.get(file.name) ?? 0) > 1
      const error = duplicate
        ? 'Nama file ganda dalam pilihan; pasangkan screenshot dengan nama unik.'
        : validateEvidenceFile(file)
      return { name: file.name, file, meta: null, error }
    })

    setEntries(initial)
    setHashedCount(0)

    const total = initial.filter((entry) => !entry.error).length
    if (total === 0) {
      setHashing(false)
      return
    }

    setHashing(true)
    void (async () => {
      let completed = 0
      for (let index = 0; index < initial.length; index += 1) {
        const entry = initial[index]
        if (entry.error) continue
        if (runIdRef.current !== runId) return
        try {
          const mime = evidenceMimeForFile(entry.file)
          if (!mime) throw new Error('Format file tidak didukung.')
          const sha256 = await sha256Hex(entry.file)
          if (runIdRef.current !== runId) return
          const meta: FileMeta = {
            name: entry.name,
            sha256,
            size: entry.file.size,
            mime,
          }
          setEntries((previous) =>
            previous.map((item, itemIndex) =>
              itemIndex === index ? { ...item, meta } : item
            )
          )
        } catch (error) {
          if (runIdRef.current !== runId) return
          const message = error instanceof Error ? error.message : 'Gagal menghitung sidik jari file.'
          setEntries((previous) =>
            previous.map((item, itemIndex) =>
              itemIndex === index ? { ...item, error: message } : item
            )
          )
        }
        completed += 1
        setHashedCount(completed)
      }
      if (runIdRef.current === runId) {
        setHashing(false)
      }
    })()
  }, [])

  const reset = useCallback(() => {
    runIdRef.current += 1
    setEntries([])
    setHashedCount(0)
    setHashing(false)
  }, [])

  const totalToHash = entries.filter((entry) => !entry.error).length
  const metaList = useMemo(
    () => entries.flatMap((entry) => (entry.meta ? [entry.meta] : [])),
    [entries]
  )
  const errors = useMemo(() => entries.filter((entry) => entry.error), [entries])

  return {
    entries,
    metaList,
    hashing,
    hashedCount,
    totalToHash,
    errors,
    selectFiles,
    reset,
  }
}
