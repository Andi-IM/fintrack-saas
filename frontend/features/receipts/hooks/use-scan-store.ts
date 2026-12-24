import { create } from 'zustand'
import { OCRResult } from '@/lib/ocr/types'

interface ScanState {
  fileToScan: File | null
  scanStatus: 'idle' | 'scanning' | 'waiting' | 'success' | 'error'
  pilotJobId: string | null
  // ADR-094 pilot phase: 'queued' = job pending, not yet claimed by the
  // worker; 'reading' = claimed and being read. Null outside the pilot flow.
  pilotJobPhase: 'queued' | 'reading' | null
  pilotStartedAt: number | null
  scanProgress: number
  scanResult: OCRResult | null
  scanToken: string | null
  errorMessage: string | null

  // Actions
  setFileToScan: (file: File | null) => void
  setScanStatus: (status: 'idle' | 'scanning' | 'waiting' | 'success' | 'error') => void
  setPilotJobId: (jobId: string | null) => void
  setPilotJobPhase: (phase: 'queued' | 'reading' | null) => void
  setPilotStartedAt: (startedAt: number | null) => void
  setScanProgress: (progress: number | ((prev: number) => number)) => void
  setScanResult: (result: OCRResult | null | ((prev: OCRResult | null) => OCRResult | null)) => void
  setScanToken: (token: string | null) => void
  setErrorMessage: (message: string | null) => void
  resetScan: () => void
  updateScanResultItem: (index: number, field: string, value: string | number | null) => void
  deleteScanResultItem: (index: number) => void
  addScanResultItem: () => void
  updateScanResultField: (field: keyof OCRResult, value: string | number | null) => void
}

export const useScanStore = create<ScanState>((set) => ({
  fileToScan: null,
  scanStatus: 'idle',
  pilotJobId: null,
  pilotJobPhase: null,
  pilotStartedAt: null,
  scanProgress: 0,
  scanResult: null,
  scanToken: null,
  errorMessage: null,

  setFileToScan: (file) => set({ fileToScan: file, scanToken: null }),
  setScanStatus: (status) => set({ scanStatus: status }),
  setPilotJobId: (jobId) => set({ pilotJobId: jobId }),
  setPilotJobPhase: (phase) => set({ pilotJobPhase: phase }),
  setPilotStartedAt: (startedAt) => set({ pilotStartedAt: startedAt }),
  setScanProgress: (progress) =>
    set((state) => ({
      scanProgress: typeof progress === 'function' ? progress(state.scanProgress) : progress,
    })),
  setScanResult: (result) =>
    set((state) => {
      const nextResult = typeof result === 'function' ? result(state.scanResult) : result
      return {
        scanResult: nextResult,
        ...(nextResult === null ? { scanToken: null } : {}),
      }
    }),
  setScanToken: (token) => set({ scanToken: token }),
  setErrorMessage: (message) => set({ errorMessage: message }),
  resetScan: () =>
    set({
      fileToScan: null,
      scanStatus: 'idle',
      pilotJobId: null,
      pilotJobPhase: null,
      pilotStartedAt: null,
      scanProgress: 0,
      scanResult: null,
      scanToken: null,
      errorMessage: null,
    }),
  updateScanResultItem: (index, field, value) =>
    set((state) => {
      if (!state.scanResult || !state.scanResult.items) return {}
      const newItems = [...state.scanResult.items]
      newItems[index] = { ...newItems[index], [field]: value } as typeof newItems[number]
      return {
        scanResult: { ...state.scanResult, items: newItems },
      }
    }),
  deleteScanResultItem: (index) =>
    set((state) => {
      if (!state.scanResult || !state.scanResult.items) return {}
      const newItems = state.scanResult.items.filter((_, i) => i !== index)
      return {
        scanResult: { ...state.scanResult, items: newItems },
      }
    }),
  addScanResultItem: () =>
    set((state) => {
      if (!state.scanResult) return {}
      const newItem = { name: '', amount: 0, quantity: 1, price: 0 }
      const newItems = [...(state.scanResult.items || []), newItem]
      return {
        scanResult: { ...state.scanResult, items: newItems },
      }
    }),
  updateScanResultField: (field, value) =>
    set((state) => {
      if (!state.scanResult) return {}
      return {
        scanResult: { ...state.scanResult, [field]: value },
      }
    }),
}))
