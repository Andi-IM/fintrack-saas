'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getWalletEvidenceUrl } from '@/features/wallet-import/actions/wallet-import'
import type { WalletImportEvidenceInput } from '@/features/wallet-import/types'
import { AlertTriangle, ExternalLink, Loader2 } from 'lucide-react'

export type EvidenceTarget = WalletImportEvidenceInput | null

function EvidenceContent({ target }: { target: WalletImportEvidenceInput }) {
  const [url, setUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void getWalletEvidenceUrl(target)
      .then((result) => {
        if (cancelled) return
        if (result.success && result.data?.url) {
          setUrl(result.data.url)
        } else {
          setError(result.success ? 'Bukti tidak tersedia.' : result.error || 'Bukti tidak ditemukan untuk transaksi ini.')
        }
        setLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setError('Gagal memuat tautan bukti. Coba lagi.')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [target])

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Memuat bukti...
      </div>
    )
  }

  if (error) {
    return (
      <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{error}</span>
      </div>
    )
  }

  if (!url) return null

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 p-2">
        {/* Signed Supabase URL from the server action; plain img avoids next/image host config. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt="Screenshot bukti transaksi GoPay"
          className="max-h-[65vh] w-auto max-w-full rounded object-contain"
        />
      </div>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-bold text-indigo-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Buka di tab baru
        <ExternalLink className="h-4 w-4" aria-hidden="true" />
      </a>
    </div>
  )
}

export function WalletEvidenceDialog({
  target,
  onClose,
}: {
  target: EvidenceTarget
  onClose: () => void
}) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Bukti transaksi</DialogTitle>
          <DialogDescription>
            Tautan bukti dibuat khusus untuk akun Anda dan berlaku 5 menit. Siapa pun yang memiliki tautan ini dapat membukanya hingga masa berlaku berakhir.
          </DialogDescription>
        </DialogHeader>
        {target && (
          <EvidenceContent
            key={'recordId' in target ? `record:${target.recordId}` : `cashFlow:${target.cashFlowId}`}
            target={target}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
