'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  commitWalletImportRecord,
  saveWalletMappings,
} from '@/features/wallet-import/actions/wallet-import'
import type {
  CommitWalletImportPayload,
  CommitWalletImportResult,
  Mapping,
} from '@/features/wallet-import/types'

export interface CommitTask {
  rowKey: string
  label: string
  payload: CommitWalletImportPayload
  file: File | null
}

export type CommitStatus = 'queued' | 'running' | 'done' | 'error'

export interface CommitTaskState {
  status: CommitStatus
  message?: string
  unknownOutcome?: boolean
  result?: CommitWalletImportResult
}

export function useWalletImportCommit() {
  const [states, setStates] = useState<Record<string, CommitTaskState>>({})
  const [running, setRunning] = useState(false)
  const [currentRowKey, setCurrentRowKey] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const stopRef = useRef(false)
  const tasksRef = useRef<CommitTask[]>([])
  const mappingsRef = useRef<Mapping[]>([])
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopRef.current = true
    }
  }, [])

  const setStateFor = useCallback((rowKey: string, state: CommitTaskState) => {
    if (!mountedRef.current) return
    setStates((previous) => ({ ...previous, [rowKey]: state }))
  }, [])

  const execute = useCallback(async (tasks: CommitTask[], mappings: Mapping[]) => {
    if (running) return
    setRunning(true)
    setSaveError(null)
    stopRef.current = false
    setStates((previous) => ({
      ...previous,
      ...Object.fromEntries(tasks.map((task) => [task.rowKey, { status: 'queued' as const }])),
    }))

    try {
      if (mappings.length > 0) {
        const saveResult = await saveWalletMappings(mappings)
        if (!saveResult.success) {
          setSaveError(saveResult.error || 'Gagal menyimpan pemetaan.')
          setRunning(false)
          return
        }
      }

      for (const task of tasks) {
        if (stopRef.current) break
        if (!mountedRef.current) return
        setCurrentRowKey(task.rowKey)
        setStateFor(task.rowKey, { status: 'running' })

        const formData = new FormData()
        formData.set('payload', JSON.stringify(task.payload))
        if (task.file) {
          formData.set('file', task.file)
        }

        try {
          const response = await commitWalletImportRecord(formData)
          if (response.success) {
            setStateFor(task.rowKey, {
              status: 'done',
              result: response.data,
            })
          } else {
            setStateFor(task.rowKey, {
              status: 'error',
              message: response.error || 'Gagal menyimpan bukti.',
              unknownOutcome: response.unknownOutcome,
            })
          }
        } catch {
          setStateFor(task.rowKey, {
            status: 'error',
            message: 'Koneksi terputus saat menyimpan. Coba lanjutkan; data aman diulang.',
            unknownOutcome: true,
          })
        }
      }
    } finally {
      if (mountedRef.current) {
        setRunning(false)
        setCurrentRowKey(null)
      }
    }
  }, [running, setStateFor])

  const start = useCallback(
    async (tasks: CommitTask[], mappings: Mapping[]): Promise<void> => {
      tasksRef.current = tasks
      mappingsRef.current = mappings
      setStates(
        Object.fromEntries(tasks.map((task) => [task.rowKey, { status: 'queued' as const }]))
      )
      await execute(tasks, mappings)
    },
    [execute]
  )

  const resumeFailed = useCallback(async (): Promise<void> => {
    const remaining = tasksRef.current.filter((task) => {
      const state = states[task.rowKey]
      return state && (state.status === 'error' || state.status === 'queued')
    })
    if (remaining.length === 0) return
    await execute(remaining, mappingsRef.current)
  }, [execute, states])

  const stop = useCallback(() => {
    stopRef.current = true
  }, [])

  const reset = useCallback(() => {
    tasksRef.current = []
    mappingsRef.current = []
    stopRef.current = false
    setStates({})
    setSaveError(null)
    setCurrentRowKey(null)
  }, [])

  return {
    states,
    running,
    currentRowKey,
    saveError,
    start,
    resumeFailed,
    stop,
    reset,
  }
}
