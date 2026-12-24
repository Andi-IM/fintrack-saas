'use client'

import { useState, useTransition, useMemo, Suspense, lazy } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { format } from 'date-fns'
import { 
  Trash2, 
  Search, 
  Eye, 
  MapPin, 
  Calendar, 
  CreditCard,
  FileText,
  Maximize2,
  Pencil,
  ChevronLeft,
  ChevronRight
} from 'lucide-react'
const ReceiptEditDialog = lazy(() => import('./ReceiptEditDialog').then(m => ({ default: m.ReceiptEditDialog })))
import { toast } from 'sonner'
import { Card, CardContent } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { 
  Dialog, 
  DialogContent, 
  
  DialogTitle
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/utils/transaction"
import { deleteReceipt, getReceiptFileUrl, ReceiptWithItems } from "@/features/receipts/actions/receipts"

interface ReceiptListProps {
  receipts: ReceiptWithItems[]
}

export function ReceiptList({ receipts }: ReceiptListProps) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | 'shopping' | 'atm'>('all')
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptWithItems | null>(null)
  const [receiptFileUrl, setReceiptFileUrl] = useState<string | null>(null)
  const [loadingUrl, setLoadingUrl] = useState(false)
  const [isZoomed, setIsZoomed] = useState(false)
  const [editingReceipt, setEditingReceipt] = useState<ReceiptWithItems | null>(null)

  // Pagination states
  const [currentPage, setCurrentPage] = useState(1)
  const [limit, setLimit] = useState(15)

  const handleSearchChange = (val: string) => {
    setSearchQuery(val)
    setCurrentPage(1)
  }

  const handleTypeFilterChange = (val: 'all' | 'shopping' | 'atm') => {
    setTypeFilter(val)
    setCurrentPage(1)
  }

  // Filtered receipts
  const filteredReceipts = useMemo(() => {
    return receipts.filter(receipt => {
      const matchesSearch = 
        receipt.store_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (receipt.store_address && receipt.store_address.toLowerCase().includes(searchQuery.toLowerCase()))

      const matchesType = typeFilter === 'all' || receipt.type === typeFilter

      return matchesSearch && matchesType
    })
  }, [receipts, searchQuery, typeFilter])

  // Pagination calculations
  const totalItems = filteredReceipts.length
  const totalPages = Math.ceil(totalItems / limit)
  const validPage = Math.max(1, Math.min(currentPage, totalPages || 1))
  const startIndex = (validPage - 1) * limit
  const paginatedReceipts = useMemo(() => {
    return filteredReceipts.slice(startIndex, startIndex + limit)
  }, [filteredReceipts, startIndex, limit])

  const pageNumbers = useMemo(() => {
    const pages: (number | string)[] = []
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i)
    } else {
      if (validPage <= 4) {
        for (let i = 1; i <= 5; i++) pages.push(i)
        pages.push('...')
        pages.push(totalPages)
      } else if (validPage >= totalPages - 3) {
        pages.push(1)
        pages.push('...')
        for (let i = totalPages - 4; i <= totalPages; i++) pages.push(i)
      } else {
        pages.push(1)
        pages.push('...')
        for (let i = validPage - 1; i <= validPage + 1; i++) pages.push(i)
        pages.push('...')
        pages.push(totalPages)
      }
    }
    return pages
  }, [totalPages, validPage])

  const handleSelectReceipt = async (receipt: ReceiptWithItems) => {
    setSelectedReceipt(receipt)
    if (receipt.file_path) {
      setLoadingUrl(true)
      setReceiptFileUrl(null)
      const res = await getReceiptFileUrl(receipt.file_path)
      if (res.success && res.data) {
        setReceiptFileUrl(res.data)
      }
      setLoadingUrl(false)
    } else {
      setReceiptFileUrl(null)
    }
  }

  const handleCloseModal = () => {
    setSelectedReceipt(null)
    setReceiptFileUrl(null)
    setIsZoomed(false)
  }

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation() // prevent opening modal when clicking delete
    
    if (!window.confirm("Apakah Anda yakin ingin menghapus struk ini? Semua data barang terkait juga akan dihapus.")) {
      return
    }

    startTransition(async () => {
      const res = await deleteReceipt(id)
      if (res.success) {
        // If the deleted receipt is currently open in modal, close it
        if (selectedReceipt?.id === id) {
          handleCloseModal()
        }
        router.refresh()
      } else {
        toast.error('Gagal menghapus struk. Coba lagi.')
      }
    })
  }

  return (
    <div className="space-y-6">
      {/* Filters & Actions */}
      <div className="flex flex-col sm:flex-row gap-4 justify-between items-start sm:items-center bg-card p-4 rounded-2xl border border-slate-100 shadow-sm">
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
<Input
           placeholder="Cari toko, bank, atau alamat..."
           value={searchQuery}
           onChange={(e) => handleSearchChange(e.target.value)}
           className="pl-9"
           aria-label="Cari toko, bank, atau alamat"
         />
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <Button
            variant={typeFilter === 'all' ? 'default' : 'outline'}
            size="sm"
            onClick={() => handleTypeFilterChange('all')}
            className="rounded-full text-xs"
            aria-pressed={typeFilter === 'all'}
          >
            Semua
          </Button>
          <Button
            variant={typeFilter === 'shopping' ? 'default' : 'outline'}
            size="sm"
            onClick={() => handleTypeFilterChange('shopping')}
            className="rounded-full text-xs"
            aria-pressed={typeFilter === 'shopping'}
          >
            Belanja (Shopping)
          </Button>
          <Button
            variant={typeFilter === 'atm' ? 'default' : 'outline'}
            size="sm"
            onClick={() => handleTypeFilterChange('atm')}
            className="rounded-full text-xs"
            aria-pressed={typeFilter === 'atm'}
          >
            Struk ATM
          </Button>
        </div>
      </div>

      {/* Receipts List */}
      {filteredReceipts.length === 0 ? (
        <Card className="border-dashed border-2">
          <CardContent className="h-48 flex flex-col justify-center items-center text-muted-foreground space-y-2">
            <FileText className="w-12 h-12 stroke-[1.5]" />
            <p className="text-sm" data-testid="empty-receipt-state">Tidak ada struk yang ditemukan.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Mobile View (Cards) */}
          <div className="grid grid-cols-1 gap-4 md:hidden">
            {paginatedReceipts.map((receipt) => (
              <Card
                key={receipt.id}
                className="overflow-hidden hover:shadow-lg hover:border-slate-300 transition-all cursor-pointer"
                onClick={() => handleSelectReceipt(receipt)}
              >
                <CardContent className="p-4 space-y-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <h2 className="font-bold text-foreground text-sm line-clamp-1">{receipt.store_name}</h2>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {format(new Date(receipt.date), 'dd MMM yyyy, HH:mm')}
                      </p>
                    </div>
                    <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider",
                      receipt.type === 'atm' 
                        ? 'bg-blue-50 text-blue-700 border border-blue-100' 
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                    )}>
                      {receipt.type === 'atm' ? 'ATM' : 'Shopping'}
                    </span>
                  </div>

                  {receipt.store_address && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1 line-clamp-1">
                      <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                      {receipt.store_address}
                    </p>
                  )}

                  <div className="flex justify-between items-center pt-2 border-t border-slate-100">
                    <div>
                      <p className="text-[10px] text-muted-foreground">Total Nominal</p>
                      <p className="font-bold text-indigo-700 text-sm font-mono">
                        {formatCurrency(Number(receipt.total_price))}
                      </p>
                    </div>
<div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleSelectReceipt(receipt)
                            }}
                            className="text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50"
                            aria-label={`Lihat detail ${receipt.store_name}`}
                          >
                            <Eye className="w-4 h-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={(e) => {
                              e.stopPropagation()
                              setEditingReceipt(receipt)
                            }}
                            className="text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50"
                            aria-label={`Edit ${receipt.store_name}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={isPending}
                            onClick={(e) => handleDelete(receipt.id, e)}
                            className="text-rose-700 hover:text-rose-800 hover:bg-rose-50 dark:text-rose-400 dark:hover:text-rose-300 dark:hover:bg-rose-950/40"
                            aria-label={`Hapus ${receipt.store_name}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Desktop View (Table) */}
          <div className="hidden md:block bg-card rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[180px]">Tanggal & Waktu</TableHead>
                  <TableHead>Nama Toko / Bank</TableHead>
                  <TableHead>Tipe</TableHead>
                  <TableHead>Alamat / Lokasi</TableHead>
                  <TableHead className="text-right">Total Nominal</TableHead>
                  <TableHead className="w-[100px] text-center">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-state="loaded">
                {paginatedReceipts.map((receipt) => (
                  <TableRow
                    key={receipt.id}
                    className="cursor-pointer hover:bg-slate-100 dark:hover:bg-muted transition-colors"
                    onClick={() => handleSelectReceipt(receipt)}
                  >
                    <TableCell className="font-medium text-muted-foreground text-xs">
                      {format(new Date(receipt.date), 'dd MMM yyyy, HH:mm')}
                    </TableCell>
                    <TableCell className="font-bold text-foreground text-sm">
                      {receipt.store_name}
                    </TableCell>
                    <TableCell>
                      <span className={cn("px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider",
                        receipt.type === 'atm' 
                          ? 'bg-blue-50 text-blue-700 border border-blue-100' 
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                      )}>
                        {receipt.type === 'atm' ? 'ATM' : 'Shopping'}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                      {receipt.store_address || '-'}
                    </TableCell>
                    <TableCell className="text-right font-bold text-foreground font-mono text-sm">
                      {formatCurrency(Number(receipt.total_price))}
                    </TableCell>
                    <TableCell className="text-center" onClick={(e) => e.stopPropagation()}>
<div className="flex items-center justify-center gap-1">
                         <Button
                           variant="ghost"
                           size="icon-sm"
                           onClick={() => handleSelectReceipt(receipt)}
                           className="text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50"
                           aria-label={`Lihat detail ${receipt.store_name}`}
                         >
                           <Eye className="w-4 h-4" />
                         </Button>
                         <Button
                           variant="ghost"
                           size="icon-sm"
                           onClick={(e) => {
                             e.stopPropagation()
                             setEditingReceipt(receipt)
                           }}
                           className="text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50"
                           aria-label={`Edit ${receipt.store_name}`}
                         >
                           <Pencil className="w-4 h-4" />
                         </Button>
                         <Button
                           variant="ghost"
                           size="icon-sm"
                           disabled={isPending}
                           onClick={(e) => handleDelete(receipt.id, e)}
                           className="text-rose-700 hover:text-rose-800 hover:bg-rose-50"
                           aria-label={`Hapus ${receipt.store_name}`}
                         >
                           <Trash2 className="w-4 h-4" />
                         </Button>
                       </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {/* Pagination Controls */}
      {totalItems > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 bg-card border border-slate-100 rounded-2xl shadow-sm">
          {/* Items Summary Info */}
          <div className="text-xs text-muted-foreground font-medium order-2 sm:order-1">
            Menampilkan <span className="font-bold text-foreground">{startIndex + 1}</span>–
            <span className="font-bold text-foreground">{Math.min(startIndex + limit, totalItems)}</span> dari{' '}
            <span className="font-bold text-foreground">{totalItems}</span> struk
          </div>

          {/* Controls Button Row */}
          <div className="flex items-center gap-4 order-1 sm:order-2">
            {/* Page Size Selector */}
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Tampilkan:</span>
              <select
                value={String(limit)}
                onChange={(e) => {
                  setLimit(Number(e.target.value))
                  setCurrentPage(1)
                }}
                aria-label="Jumlah struk per halaman"
                className="h-11 lg:h-8 rounded-md border border-slate-200 bg-card px-2 py-0.5 text-xs font-bold text-foreground focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
              >
                <option value="10">10</option>
                <option value="15">15</option>
                <option value="25">25</option>
                <option value="50">50</option>
                <option value="100">100</option>
              </select>
            </div>

            {/* Page Buttons List */}
            <div className="flex items-center gap-1">
              {/* Prev Button */}
              <Button
                variant="outline"
                size="icon"
                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                disabled={validPage === 1}
                aria-label="Halaman sebelumnya"
                className="h-11 w-11 lg:h-8 lg:w-8 text-muted-foreground border-slate-200 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              </Button>

              {/* Number Buttons */}
              {pageNumbers.map((p, idx) => {
                if (p === '...') {
                  return (
                    <span key={`ellipse-${idx}`} className="px-2 text-muted-foreground text-xs font-bold">
                      ...
                    </span>
                  )
                }
                const pageNum = p as number
                return (
                  <Button
                    key={`page-${pageNum}`}
                    variant={validPage === pageNum ? "default" : "outline"}
                    onClick={() => setCurrentPage(pageNum)}
                    aria-label={`Halaman ${pageNum}`}
                    aria-current={validPage === pageNum ? 'page' : undefined}
                    className={cn(
                      "h-11 w-11 lg:h-8 lg:w-8 text-xs font-bold transition-all",
                      validPage === pageNum
                        ? "bg-indigo-600 hover:bg-indigo-700 text-white border-transparent shadow-sm"
                        : "text-muted-foreground border-slate-200 hover:bg-slate-50 dark:hover:bg-muted"
                    )}
                  >
                    {pageNum}
                  </Button>
                )
              })}

              {/* Next Button */}
              <Button
                variant="outline"
                size="icon"
                onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                disabled={validPage === totalPages}
                aria-label="Halaman berikutnya"
                className="h-11 w-11 lg:h-8 lg:w-8 text-muted-foreground border-slate-200 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Details Modal */}
      <Dialog open={selectedReceipt !== null} onOpenChange={(open) => !open && handleCloseModal()}>
        <DialogContent 
          className="max-w-md md:max-w-lg p-0 overflow-hidden bg-slate-50 dark:bg-muted rounded-3xl border border-slate-200 shadow-2xl"
          aria-describedby={undefined}
        >
          {selectedReceipt && (
            <>
              {/* Header card with receipt metadata */}
              <div className="bg-indigo-900 text-white p-6 relative">
                <div className="flex justify-between items-start mb-4">
                  <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/20 text-white border border-white/10")}>
                    {selectedReceipt.type === 'atm' ? 'Struk ATM' : 'Struk Belanja'}
                  </span>
                  <p className="text-xs text-indigo-200">ID: {selectedReceipt.id.slice(0, 8)}...</p>
                </div>
                
                <DialogTitle asChild>
                  <h2 className="text-xl font-bold leading-tight line-clamp-2">{selectedReceipt.store_name}</h2>
                </DialogTitle>
                
                <p className="text-xs text-indigo-200 mt-2 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" />
                  {format(new Date(selectedReceipt.date), 'dd MMMM yyyy, HH:mm')}
                </p>

                {selectedReceipt.store_address && (
                  <p className="text-xs text-indigo-100/80 mt-1 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="line-clamp-1">{selectedReceipt.store_address}</span>
                  </p>
                )}
              </div>

              {/* Detail body */}
              <div className="p-6 space-y-5 max-h-[60vh] overflow-y-auto animate-in fade-in-50 duration-200">
                {/* Receipt Image / File Preview */}
                {selectedReceipt.file_path && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">Berkas Struk</h3>
                    <div className="bg-card p-3 rounded-2xl border border-slate-100 shadow-sm flex flex-col items-center justify-center min-h-24">
                      {loadingUrl ? (
                        <div className="h-24 flex flex-col items-center justify-center text-muted-foreground text-xs gap-2">
                          <span className="animate-spin rounded-full h-5 w-5 border-2 border-indigo-600 border-t-transparent"></span>
                          <span>Memuat berkas...</span>
                        </div>
                      ) : receiptFileUrl ? (
                        selectedReceipt.file_path.toLowerCase().endsWith('.pdf') ? (
                          <a 
                            href={receiptFileUrl} 
                            target="_blank" 
                            rel="noopener noreferrer"
                            className="inline-flex items-center justify-center gap-1.5 text-xs text-indigo-600 hover:text-indigo-700 font-semibold py-4 w-full border border-dashed border-indigo-200 rounded-xl bg-indigo-50/50 transition-colors"
                          >
                            <FileText className="w-4 h-4" />
                            Buka Berkas PDF Struk
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setIsZoomed(true)}
                            aria-label={`Perbesar gambar struk ${selectedReceipt.store_name}`}
                            className="relative group w-full h-64 overflow-hidden rounded-xl bg-muted border border-border flex items-center justify-center cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          >
                            <Image
                              src={receiptFileUrl}
                              alt={`Struk ${selectedReceipt.store_name}`}
                              fill
                              sizes="(max-width: 768px) 100vw, 500px"
                              className="object-contain rounded-xl transition-all duration-300 group-hover:scale-[1.02]"
                              loading="lazy"
                              unoptimized
                            />
                            <span className="absolute inset-0 bg-slate-950/40 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200 flex flex-col items-center justify-center gap-1.5 text-white">
                              <span className="bg-white/20 p-2 rounded-full backdrop-blur-md border border-white/20 shadow-lg">
                                <Maximize2 className="w-5 h-5 text-white" aria-hidden="true" />
                              </span>
                              <span className="text-[11px] font-semibold tracking-wide">Perbesar gambar</span>
                            </span>
                          </button>
                        )
                      ) : (
                        <p className="text-xs text-muted-foreground py-4">Gagal memuat berkas struk.</p>
                      )}
                    </div>
                  </div>
                )}

                {/* Reconciliation & Reference Info */}
                <div className="bg-card p-4 rounded-2xl border border-slate-100 shadow-sm space-y-3">
                  <div className="flex justify-between items-center text-xs">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Nomor Referensi</p>
                      <p className="font-bold text-foreground mt-0.5 font-mono">
                        {selectedReceipt.bank_statement_item_id || '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold text-right">Status Rekonsiliasi</p>
                      <div className="mt-1 text-right">
                        {selectedReceipt.bank_statement_items ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-100">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                            Terkonsiliasi
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-50 dark:bg-muted text-muted-foreground border border-slate-100">
                            Belum Terkait
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Linked Bank Statement Item Details */}
                  {selectedReceipt.bank_statement_items && (
                    <div className="bg-slate-50 dark:bg-muted p-3 rounded-xl border border-slate-100 text-xs space-y-2 mt-2">
                      <p className="font-bold text-foreground flex items-center gap-1">
                        <CreditCard className="w-3.5 h-3.5 text-indigo-500" />
                        Transaksi Bank Terkait
                      </p>
                      <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                        <div>
                          <span className="text-muted-foreground">Bank:</span>
                          <p className="font-semibold text-foreground">
                            {selectedReceipt.bank_statement_items.bank_statements?.bank_name || 'Unknown Bank'}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Tanggal Mutasi:</span>
                          <p className="font-semibold text-foreground font-mono">
                            {format(new Date(selectedReceipt.bank_statement_items.date), 'dd MMM yyyy')}
                          </p>
                        </div>
                        <div className="col-span-2">
                          <span className="text-muted-foreground">Deskripsi:</span>
                          <p className="font-semibold text-foreground line-clamp-2 leading-tight">
                            {selectedReceipt.bank_statement_items.description}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Nominal Mutasi:</span>
                          <p className="font-bold text-foreground font-mono">
                            {formatCurrency(Number(selectedReceipt.bank_statement_items.amount))}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Jenis Mutasi:</span>
                          <span className={cn("inline-block px-1.5 py-0.2 rounded text-[9px] font-bold uppercase",
                            selectedReceipt.bank_statement_items.type === 'income'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                              : 'bg-rose-50 text-rose-700 border border-rose-100'
                          )}>
                            {selectedReceipt.bank_statement_items.type === 'income' ? 'Masuk (Cr)' : 'Keluar (Db)'}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {selectedReceipt.type === 'shopping' ? (
                  <>
                    {/* Shopping Metadata */}
                    <div className="bg-card p-4 rounded-2xl border border-slate-100 shadow-sm grid grid-cols-2 gap-4 text-xs">
                      <div>
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Metode Pembayaran</p>
                        <p className="font-bold text-foreground mt-0.5 capitalize flex items-center gap-1">
                          <CreditCard className="w-3.5 h-3.5 text-muted-foreground" />
                          {selectedReceipt.payment_method || 'Cash'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Total Belanja</p>
                        <p className="font-bold text-foreground mt-0.5 font-mono">
                          {formatCurrency(Number(selectedReceipt.total_price))}
                        </p>
                      </div>
                      {selectedReceipt.amount_paid !== null && (
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Uang Dibayar</p>
                          <p className="font-bold text-foreground mt-0.5 font-mono">
                            {formatCurrency(Number(selectedReceipt.amount_paid))}
                          </p>
                        </div>
                      )}
                      {selectedReceipt.change !== null && (
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Kembalian</p>
                          <p className="font-bold text-foreground mt-0.5 font-mono">
                            {formatCurrency(Number(selectedReceipt.change))}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Shopping Items */}
                    <div className="space-y-2.5">
                      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">Rincian Barang</h3>
                      <div className="bg-card rounded-2xl border border-slate-100 shadow-sm overflow-hidden divide-y divide-slate-100">
                        {selectedReceipt.receipts_items.map((item, idx) => (
                          <div key={item.id || idx} className="p-3 flex justify-between items-center text-xs">
                            <div className="space-y-0.5 pr-2">
                              <p className="font-semibold text-foreground line-clamp-1">{item.product_name}</p>
                              <p className="text-muted-foreground text-[10px]">
                                {item.quantity} x {formatCurrency(Number(item.price))}
                              </p>
                            </div>
                            <p className="font-bold text-foreground font-mono flex-shrink-0">
                              {formatCurrency(Number(item.quantity) * Number(item.price))}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {/* ATM Metadata */}
                    <div className="bg-card p-5 rounded-2xl border border-slate-100 shadow-sm space-y-4">
                      <div className="grid grid-cols-2 gap-4 text-xs border-b border-slate-100 pb-4">
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Tipe Transaksi ATM</p>
                          <span className={cn("inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider mt-1",
                            selectedReceipt.transaction_type === 'withdrawal'
                              ? 'bg-amber-50 text-amber-700 border border-amber-100'
                              : selectedReceipt.transaction_type === 'deposit'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                              : 'bg-purple-50 text-purple-700 border border-purple-100'
                          )}>
                            {selectedReceipt.transaction_type === 'withdrawal' ? 'Tarik Tunai' :
                             selectedReceipt.transaction_type === 'deposit' ? 'Setor Tunai' : 'Transfer'}
                          </span>
                        </div>
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Terminal ATM ID</p>
                          <p className="font-mono font-bold text-foreground mt-1">{selectedReceipt.atm_id || '-'}</p>
                        </div>
                      </div>

                      <div className="space-y-2 text-xs">
                        <div className="flex justify-between items-center">
                          <p className="text-muted-foreground">Nominal Transaksi</p>
                          <p className="font-mono font-bold text-foreground">
                            {formatCurrency(Number(selectedReceipt.total_price))}
                          </p>
                        </div>
                        <div className="flex justify-between items-center">
                          <p className="text-muted-foreground">Biaya Admin</p>
                          <p className="font-mono text-muted-foreground">
                            {formatCurrency(Number(selectedReceipt.fee))}
                          </p>
                        </div>
                        <div className="flex justify-between items-center pt-2 border-t border-slate-100 text-sm font-bold">
                          <p className="text-indigo-700">Total Pengeluaran/Mutasi</p>
                          <p className="font-mono text-indigo-700">
                            {formatCurrency(Number(selectedReceipt.total_price) + Number(selectedReceipt.fee))}
                          </p>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Dialog Footer */}
              <div className="bg-card p-4 border-t border-slate-100 flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={handleCloseModal}
                  className="rounded-xl text-xs"
                >
                  Tutup
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setEditingReceipt(selectedReceipt)
                    setSelectedReceipt(null)
                  }}
                  className="rounded-xl text-xs flex items-center gap-1.5 border-indigo-100 hover:bg-indigo-50/50 hover:text-indigo-700 text-indigo-600"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit Struk
                </Button>
                <Button
                  variant="ghost"
                  disabled={isPending}
                  onClick={(e) => handleDelete(selectedReceipt.id, e)}
                  className="text-rose-700 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl text-xs flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Hapus Struk
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Full Screen Image Preview Modal */}
      <Dialog open={isZoomed} onOpenChange={setIsZoomed}>
        <DialogContent 
          className="max-w-[95vw] md:max-w-4xl p-2 overflow-hidden bg-slate-950/95 border-slate-800 rounded-3xl shadow-2xl"
          aria-describedby={undefined}
          showCloseButton={true}
        >
          <DialogTitle className="sr-only">Pratinjau Struk Layar Penuh</DialogTitle>
          {receiptFileUrl && (
            <div className="relative w-full h-[80vh] flex items-center justify-center">
<Image 
                  src={receiptFileUrl} 
                  alt="Pratinjau Struk Fisik" 
                  fill
                  sizes="(max-width: 768px) 100vw, 1200px"
                  className="object-contain"
                  loading="lazy"
                  unoptimized
                />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit Modal */}
      {editingReceipt && (
        <Suspense fallback={null}>
          <ReceiptEditDialog
            receipt={editingReceipt}
            open={editingReceipt !== null}
            onOpenChange={(open) => {
              if (!open) setEditingReceipt(null)
            }}
            onSuccess={() => {
              setEditingReceipt(null)
              router.refresh()
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
