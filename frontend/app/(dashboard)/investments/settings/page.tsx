'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Separator } from '@/components/ui/separator'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AlertCircle, RefreshCw, Database, Shield, Palette, Bell, Trash2, Download, Upload, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { ExtensionApiKeyManager } from '@/components/investments/ExtensionApiKeyManager'
import { MAX_INVESTMENT_BACKUP_BYTES } from '@/lib/investments/backup-limits'

const DELETE_CONFIRMATION = 'DELETE'

interface ImportPreview {
  file: File
  fileName: string
  accounts: number
  holdings: number
  transactions: number
  portfolioSnapshots: number
  error?: string
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown } | null
    if (body && typeof body.error === 'string' && body.error.trim().length > 0 && body.error.length <= 300) {
      return body.error
    }
  } catch {
    // fall back to a safe generic message
  }
  if (response.status === 401) return 'Please sign in again to continue.'
  if (response.status === 403) return 'You do not have access to this action.'
  return fallback
}

async function previewImportFile(file: File): Promise<ImportPreview> {
  const base: ImportPreview = {
    file,
    fileName: file.name,
    accounts: 0,
    holdings: 0,
    transactions: 0,
    portfolioSnapshots: 0,
  }
  if (file.size > MAX_INVESTMENT_BACKUP_BYTES) {
    return { ...base, error: 'Import file is too large (maximum 4 MiB).' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
  } catch {
    return { ...base, error: 'File is not valid JSON.' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...base, error: 'File is not a FinTrack investment export.' }
  }

  const document = parsed as Record<string, unknown>
  if (document.version !== 1) {
    return { ...base, error: 'Unsupported investment export version.' }
  }
  const arrayKeys = ['accounts', 'holdings', 'transactions', 'portfolioSnapshots'] as const
  if (!arrayKeys.every((key) => Array.isArray(document[key]))) {
    return { ...base, error: 'File is not a FinTrack investment export.' }
  }

  return {
    ...base,
    accounts: (document.accounts as unknown[]).length,
    holdings: (document.holdings as unknown[]).length,
    transactions: (document.transactions as unknown[]).length,
    portfolioSnapshots: (document.portfolioSnapshots as unknown[]).length,
  }
}

export default function InvestmentsSettingsPage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const importInputRef = useRef<HTMLInputElement>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [refreshInterval, setRefreshInterval] = useState(300000) // 5 minutes
  const [showGainLossColors, setShowGainLossColors] = useState(true)
  const [compactMode, setCompactMode] = useState(false)
  const [notificationsEnabled, setNotificationsEnabled] = useState(true)
  const [priceAlerts, setPriceAlerts] = useState(false)
  const [dividendAlerts, setDividendAlerts] = useState(true)
  const [isExporting, setIsExporting] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isRefreshingPrices, setIsRefreshingPrices] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const refreshInvestmentViews = async () => {
    await queryClient.invalidateQueries({
      predicate: (query) =>
        typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('investment'),
    })
    router.refresh()
  }

  const handleExport = async () => {
    if (isExporting) return
    setIsExporting(true)
    try {
      const response = await fetch('/api/investments/export')
      if (!response.ok) {
        toast.error(await readApiError(response, 'Failed to export data'))
        return
      }
      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `fintrack-investments-${new Date().toISOString().split('T')[0]}.json`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)
      toast.success('Investment data exported successfully')
    } catch {
      toast.error('Failed to export data')
    } finally {
      setIsExporting(false)
    }
  }

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const preview = await previewImportFile(file)
    setImportError(null)
    setImportPreview(preview)
  }

  const closeImportDialog = () => {
    if (isImporting) return
    setImportPreview(null)
    setImportError(null)
  }

  const handleConfirmImport = async () => {
    if (!importPreview || importPreview.error || isImporting) return
    setIsImporting(true)
    setImportError(null)
    try {
      const formData = new FormData()
      formData.append('file', importPreview.file)
      const response = await fetch('/api/investments/import', {
        method: 'POST',
        body: formData,
      })
      if (!response.ok) {
        setImportError(await readApiError(response, 'Failed to import investment data'))
        return
      }
      const body = (await response.json().catch(() => null)) as { success?: boolean; error?: string } | null
      if (!body?.success) {
        setImportError(body?.error || 'Failed to import investment data')
        return
      }
      setImportPreview(null)
      toast.success('Investment data imported successfully')
      await refreshInvestmentViews()
    } catch {
      setImportError('Failed to import investment data')
    } finally {
      setIsImporting(false)
    }
  }

  const openDeleteDialog = () => {
    setDeleteConfirmation('')
    setDeleteError(null)
    setDeleteDialogOpen(true)
  }

  const closeDeleteDialog = () => {
    if (isDeleting) return
    setDeleteDialogOpen(false)
    setDeleteConfirmation('')
    setDeleteError(null)
  }

  const handleDeleteAll = async () => {
    if (deleteConfirmation !== DELETE_CONFIRMATION || isDeleting) return
    setIsDeleting(true)
    setDeleteError(null)
    try {
      const response = await fetch('/api/investments/data', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: deleteConfirmation }),
      })
      if (!response.ok) {
        setDeleteError(await readApiError(response, 'Failed to delete investment data'))
        return
      }
      const body = (await response.json().catch(() => null)) as { success?: boolean; error?: string } | null
      if (!body?.success) {
        setDeleteError(body?.error || 'Failed to delete investment data')
        return
      }
      setDeleteDialogOpen(false)
      setDeleteConfirmation('')
      toast.success('All investment data deleted')
      await refreshInvestmentViews()
    } catch {
      setDeleteError('Failed to delete investment data')
    } finally {
      setIsDeleting(false)
    }
  }

  const handleRefreshPrices = async () => {
    if (isRefreshingPrices) return
    setIsRefreshingPrices(true)
    try {
      const response = await fetch('/api/investments/refresh-prices/manual', { method: 'POST' })
      if (!response.ok) {
        toast.error(await readApiError(response, 'Failed to refresh prices'))
        return
      }
      const body = (await response.json().catch(() => null)) as { success?: boolean; error?: string } | null
      if (!body?.success) {
        toast.error(body?.error || 'Failed to refresh prices')
        return
      }
      toast.success('Prices refreshed')
      await refreshInvestmentViews()
    } catch {
      toast.error('Failed to refresh prices')
    } finally {
      setIsRefreshingPrices(false)
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Investment Settings</h1>
        <p className="text-muted-foreground">Configure your investment tracking preferences</p>
      </div>

      {/* Browser Extension Sync Key */}
      <ExtensionApiKeyManager />

      {/* General Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="w-5 h-5" />
            <h2>General</h2>
          </CardTitle>
          <CardDescription>Basic investment tracking preferences</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="auto-refresh-prices">Auto Refresh Prices</Label>
              <p className="text-sm text-muted-foreground">
                Automatically fetch latest prices in the background
              </p>
            </div>
            <Switch
              id="auto-refresh-prices"
              checked={autoRefresh}
              onCheckedChange={setAutoRefresh}
            />
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="refresh-interval">Refresh Interval</Label>
              <p className="text-sm text-muted-foreground">
                How often to fetch new prices (when auto refresh is enabled)
              </p>
            </div>
            <Select value={refreshInterval.toString()} onValueChange={e => setRefreshInterval(Number(e))}>
              <SelectTrigger id="refresh-interval" className="w-full sm:w-50">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="60000">1 minute</SelectItem>
                <SelectItem value="300000">5 minutes</SelectItem>
                <SelectItem value="900000">15 minutes</SelectItem>
                <SelectItem value="1800000">30 minutes</SelectItem>
                <SelectItem value="3600000">1 hour</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="show-gain-loss-colors">Show Gain/Loss Colors</Label>
              <p className="text-sm text-muted-foreground">
                Display green/red colors for positive/negative returns
              </p>
            </div>
            <Switch
              id="show-gain-loss-colors"
              checked={showGainLossColors}
              onCheckedChange={setShowGainLossColors}
            />
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="compact-mode">Compact Mode</Label>
              <p className="text-sm text-muted-foreground">
                Use smaller spacing and fonts for dense data display
              </p>
            </div>
            <Switch
              id="compact-mode"
              checked={compactMode}
              onCheckedChange={setCompactMode}
            />
          </div>
        </CardContent>
      </Card>

      {/* Notifications */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="w-5 h-5" />
            <h2>Notifications</h2>
          </CardTitle>
          <CardDescription>Configure price and portfolio alerts</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="enable-notifications">Enable Notifications</Label>
              <p className="text-sm text-muted-foreground">
                Receive browser notifications for important events
              </p>
            </div>
            <Switch
              id="enable-notifications"
              checked={notificationsEnabled}
              onCheckedChange={setNotificationsEnabled}
            />
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="price-alerts">Price Alerts</Label>
              <p className="text-sm text-muted-foreground">
                Notify when holdings move significantly (5%+ daily change)
              </p>
            </div>
            <Switch
              id="price-alerts"
              checked={priceAlerts}
              onCheckedChange={setPriceAlerts}
              disabled={!notificationsEnabled}
            />
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="dividend-alerts">Dividend Alerts</Label>
              <p className="text-sm text-muted-foreground">
                Notify when dividends or distributions are received
              </p>
            </div>
            <Switch
              id="dividend-alerts"
              checked={dividendAlerts}
              onCheckedChange={setDividendAlerts}
              disabled={!notificationsEnabled}
            />
          </div>
        </CardContent>
      </Card>

      {/* Display */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Palette className="w-5 h-5" />
            <h2>Display</h2>
          </CardTitle>
          <CardDescription>Customize how investment data is presented</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="default-currency">Default Currency</Label>
              <Select defaultValue="IDR">
                <SelectTrigger id="default-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="IDR">IDR (Indonesian Rupiah)</SelectItem>
                  <SelectItem value="USD">USD (US Dollar)</SelectItem>
                  <SelectItem value="SGD">SGD (Singapore Dollar)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="number-format">Number Format</Label>
              <Select defaultValue="id-ID">
                <SelectTrigger id="number-format">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="id-ID">Indonesian (1.234,56)</SelectItem>
                  <SelectItem value="en-US">US (1,234.56)</SelectItem>
                  <SelectItem value="en-GB">UK (1,234.56)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Data Management */}
      <Card className="border-destructive/50">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Database className="w-5 h-5" />
            <h2>Data Management</h2>
          </CardTitle>
          <CardDescription>Export, restore, or delete your investment data</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label>Export Data</Label>
              <p className="text-sm text-muted-foreground">
                Download all your investment data as JSON (accounts, holdings, transactions, portfolio snapshots)
              </p>
            </div>
            <Button
              onClick={handleExport}
              disabled={isExporting}
              variant="outline"
            >
              {isExporting ? (
                <>
                  <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                  Exporting...
                </>
              ) : (
                <>
                  <Download className="w-4 h-4 mr-2" />
                  Export JSON
                </>
              )}
            </Button>
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label>Import Data</Label>
              <p className="text-sm text-muted-foreground">
                Preview a previously exported JSON file, then confirm to restore it into an empty investment
                portfolio
              </p>
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                onClick={() => importInputRef.current?.click()}
                disabled={isImporting}
              >
                <Upload className="w-4 h-4 mr-2" />
                Import JSON
              </Button>
              <input
                ref={importInputRef}
                id="investment-import-file"
                type="file"
                accept=".json,application/json"
                onChange={handleImportFileChange}
                className="hidden"
                disabled={isImporting}
              />
            </div>
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <Label>Price Updates</Label>
              <p className="text-sm text-muted-foreground">
                Fetch the latest prices for your holdings now. Refresh is limited to once every 5 minutes.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={handleRefreshPrices}
              disabled={isRefreshingPrices}
              aria-busy={isRefreshingPrices}
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshingPrices ? 'animate-spin' : ''}`} aria-hidden="true" />
              {isRefreshingPrices ? 'Refreshing prices…' : 'Refresh prices'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Danger Zone */}
      <Card className="border-destructive/50">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertCircle className="w-5 h-5" />
            <h2>Danger Zone</h2>
          </CardTitle>
          <CardDescription>Irreversible actions that delete your data</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertCircle className="w-4 h-4" />
            <AlertTitle>Warning</AlertTitle>
            <AlertDescription>
              The actions below will permanently delete your investment data. This cannot be undone.
              Make sure you have exported a backup before proceeding.
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
            <div className="space-y-1">
              <Label className="text-destructive">Delete All Investment Data</Label>
              <p className="text-sm text-muted-foreground">
                Remove all accounts, holdings, transactions, and portfolio snapshots
              </p>
            </div>
            <Button
              type="button"
              variant="destructive"
              className="bg-destructive/10 border-destructive/20 hover:bg-destructive/20"
              onClick={openDeleteDialog}
            >
              <Trash2 className="w-4 h-4 mr-2" />
              Delete Everything
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* About */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="w-5 h-5" />
            <h2>About</h2>
          </CardTitle>
          <CardDescription>Investment tracking feature information</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm text-muted-foreground">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="font-medium">Version</p>
              <p>1.0.0</p>
            </div>
            <div>
              <p className="font-medium">Data Source</p>
              <p>Yahoo Finance, CoinGecko, Binance, ANTAM</p>
            </div>
            <div>
              <p className="font-medium">Supported Assets</p>
              <p>Stocks, Mutual Funds, Crypto, Gold, Commodities</p>
            </div>
            <div>
              <p className="font-medium">Update Frequency</p>
              <p>Real-time (crypto), 15min (stocks), Daily (funds), Hourly (gold)</p>
            </div>
          </div>
          <Separator />
          <p>
            Investment tracking data is stored securely in your Supabase database with Row Level Security.
            Price data is fetched from public APIs and cached. Past performance does not guarantee future results.
            Shared market price history is not removed when you delete your portfolio data.
          </p>
        </CardContent>
      </Card>

      <Dialog
        open={importPreview !== null}
        onOpenChange={(open) => {
          if (!open) closeImportDialog()
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore investment data</DialogTitle>
            <DialogDescription>
              Restoring only works when your investment portfolio is empty. Existing data is never merged
              or overwritten.
            </DialogDescription>
          </DialogHeader>

          {importPreview?.error ? (
            <Alert variant="destructive">
              <AlertCircle className="w-4 h-4" />
              <AlertTitle>Cannot import this file</AlertTitle>
              <AlertDescription>{importPreview.error}</AlertDescription>
            </Alert>
          ) : importPreview ? (
            <div className="space-y-3 text-sm">
              <p className="font-medium break-all">{importPreview.fileName}</p>
              <ul className="grid grid-cols-2 gap-2">
                <li>{importPreview.accounts} accounts</li>
                <li>{importPreview.holdings} holdings</li>
                <li>{importPreview.transactions} transactions</li>
                <li>{importPreview.portfolioSnapshots} portfolio snapshots</li>
              </ul>
              <p className="text-muted-foreground">
                The server validates the file again before any data is written.
              </p>
            </div>
          ) : null}

          {importError && (
            <Alert variant="destructive">
              <AlertCircle className="w-4 h-4" />
              <AlertTitle>Import failed</AlertTitle>
              <AlertDescription>{importError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeImportDialog} disabled={isImporting}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleConfirmImport}
              disabled={!importPreview || Boolean(importPreview.error) || isImporting}
            >
              {isImporting ? 'Importing...' : 'Confirm Import'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeDeleteDialog()
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete all investment data</DialogTitle>
            <DialogDescription>
              This permanently deletes your investment accounts, holdings, transactions, and portfolio
              snapshots. Shared market price history, cash-flow accounts, and extension keys are kept.
              Export a backup first if you may need this data again.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="investments-delete-confirmation">Type DELETE to confirm</Label>
            <Input
              id="investments-delete-confirmation"
              value={deleteConfirmation}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
              autoComplete="off"
              disabled={isDeleting}
            />
          </div>

          {deleteError && (
            <Alert variant="destructive">
              <AlertCircle className="w-4 h-4" />
              <AlertTitle>Delete failed</AlertTitle>
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeDeleteDialog} disabled={isDeleting}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteAll}
              disabled={isDeleting || deleteConfirmation !== DELETE_CONFIRMATION}
            >
              {isDeleting ? 'Deleting...' : 'Delete Everything'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}