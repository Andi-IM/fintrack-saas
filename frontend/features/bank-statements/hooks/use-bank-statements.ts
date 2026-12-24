import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getStatementYearKey, groupStatementsByYear } from '@/lib/utils/statement-period'
import {
  getGroupedBankStatements,
  getFileUrl,
  deleteBankStatement,
  updateStatementItem,
  deleteStatementItem,
  addStatementItem,
} from '@/features/bank-statements/actions/statements'
import type { Tables } from '@/lib/database.types'
import type { ItemFormData } from '@/components/statements/ItemEditDialog'
import { logError } from '@/lib/logging/log-error'
import { toast } from 'sonner'

export type { ItemFormData }

export interface UseBankStatementsReturn {
  groupedData: Record<string, import('@/features/bank-statements/actions/statements').BankStatementWithItems[]> | undefined
  loading: boolean
  isError: boolean
  error: unknown
  refetch: () => void
  expandedBanks: string[]
  expandedPeriods: string[]
  expandedYears: string[]
  editingItem: { statementId: string; item: Tables<'bank_statement_items'> } | null
  addingToStatement: string | null
  activeMobileItem: { statementId: string; item: Tables<'bank_statement_items'> } | null
  deleteMutation: ReturnType<typeof useMutation<void, Error, { id: string; filePath: string }>>
  updateItemMutation: ReturnType<typeof useMutation<void, Error, { itemId: string; data: ItemFormData }>>
  deleteItemMutation: ReturnType<typeof useMutation<void, Error, string>>
  addItemMutation: ReturnType<typeof useMutation<void, Error, { statementId: string; data: ItemFormData }>>
  toggleBank: (bank: string) => void
  togglePeriod: (id: string) => void
  toggleYear: (key: string) => void
  setEditingItem: (value: { statementId: string; item: Tables<'bank_statement_items'> } | null) => void
  setAddingToStatement: (value: string | null) => void
  setActiveMobileItem: (value: { statementId: string; item: Tables<'bank_statement_items'> } | null) => void
  handleDeleteStatement: (e: React.MouseEvent, id: string, filePath: string) => void
  handleDeleteItem: (e: React.MouseEvent, itemId: string) => void
  handleViewFile: (path: string) => Promise<void>
}

export function useBankStatements(): UseBankStatementsReturn {
  const queryClient = useQueryClient()
  // null = user has not toggled yet, so the first bank group is expanded by default
  const [userExpandedBanks, setUserExpandedBanks] = useState<string[] | null>(null)
  const [expandedPeriods, setExpandedPeriods] = useState<string[]>([])
  // null = user has not toggled yet, so the latest year of each bank is expanded by default
  const [userExpandedYears, setUserExpandedYears] = useState<string[] | null>(null)
  const [editingItem, setEditingItem] = useState<{ statementId: string; item: Tables<'bank_statement_items'> } | null>(null)
  const [addingToStatement, setAddingToStatement] = useState<string | null>(null)
  const [activeMobileItem, setActiveMobileItem] = useState<{ statementId: string; item: Tables<'bank_statement_items'> } | null>(null)

  const {
    data: groupedData,
    isLoading: loading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['bank-statements'] as const,
    queryFn: async () => {
      const result = await getGroupedBankStatements()
      if (!result.success) throw new Error(result.error)
      return result.data ?? {}
    },
  })

  const firstBank = groupedData ? Object.keys(groupedData)[0] : undefined
  const expandedBanks = userExpandedBanks ?? (firstBank ? [firstBank] : [])

  const defaultExpandedYears = useMemo(
    () =>
      Object.entries(groupedData ?? {}).flatMap(([bank, statements]) => {
        const [latest] = groupStatementsByYear(statements)
        return latest ? [getStatementYearKey(bank, latest.year)] : []
      }),
    [groupedData],
  )
  const expandedYears = userExpandedYears ?? defaultExpandedYears

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['bank-statements'] })
    queryClient.invalidateQueries({ queryKey: ['bank-statement-analytics'] })
  }

  const deleteMutation = useMutation({
    mutationFn: async ({ id, filePath }: { id: string; filePath: string }) => {
      const result = await deleteBankStatement(id, filePath)
      if (!result.success) throw new Error(result.error)
    },
    onSuccess: invalidateAll,
    onError: (err) => {
      logError('bank_statement_delete', err)
      toast.error('Could not delete the statement. Try again.')
    },
  })

  const updateItemMutation = useMutation({
    mutationFn: async ({ itemId, data }: { itemId: string; data: ItemFormData }) => {
      const result = await updateStatementItem(itemId, data)
      if (!result.success) throw new Error(result.error)
    },
    onSuccess: invalidateAll,
    onError: () => {
      toast.error('Could not update the item. Try again.')
    },
  })

  const deleteItemMutation = useMutation({
    mutationFn: async (itemId: string) => {
      const result = await deleteStatementItem(itemId)
      if (!result.success) throw new Error(result.error)
    },
    onSuccess: invalidateAll,
    onError: () => {
      toast.error('Could not delete the item. Try again.')
    },
  })

  const addItemMutation = useMutation({
    mutationFn: async ({ statementId, data }: { statementId: string; data: ItemFormData }) => {
      const result = await addStatementItem(statementId, data)
      if (!result.success) throw new Error(result.error)
    },
    onSuccess: invalidateAll,
    onError: () => {
      toast.error('Could not add the item. Try again.')
    },
  })

  const toggleBank = (bank: string) => {
    setUserExpandedBanks(prev => {
      const current = prev ?? expandedBanks
      return current.includes(bank) ? current.filter(b => b !== bank) : [...current, bank]
    })
  }

  const toggleYear = (key: string) => {
    setUserExpandedYears(prev => {
      const current = prev ?? defaultExpandedYears
      return current.includes(key) ? current.filter(y => y !== key) : [...current, key]
    })
  }

  const togglePeriod = (id: string) => {
    setExpandedPeriods(prev =>
      prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id]
    )
  }

  const handleDeleteStatement = (e: React.MouseEvent, id: string, filePath: string) => {
    e.stopPropagation()
    if (!confirm('Are you sure you want to delete this statement and all its items? This will also remove the uploaded file.')) return
    deleteMutation.mutate({ id, filePath })
  }

  const handleDeleteItem = (e: React.MouseEvent, itemId: string) => {
    e.stopPropagation()
    if (!confirm('Delete this transaction item?')) return
    deleteItemMutation.mutate(itemId)
  }

  const getSafeExternalUrl = (rawUrl?: string): string | null => {
    if (!rawUrl) return null
    try {
      const parsed = new URL(rawUrl)
      const allowedProtocols = new Set(['http:', 'https:'])
      
      const allowedHosts = new Set([
        window.location.hostname,
        'localhost',
        '127.0.0.1',
      ])

      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
      if (supabaseUrl) {
        try {
          allowedHosts.add(new URL(supabaseUrl).hostname)
        } catch {
          // ignore invalid env url
        }
      }

      if (!allowedProtocols.has(parsed.protocol)) return null
      if (!allowedHosts.has(parsed.hostname)) return null

      return parsed.toString()
    } catch {
      return null
    }
  }

  const handleViewFile = async (path: string) => {
    const result = await getFileUrl(path)
    if (result.success) {
      const safeUrl = getSafeExternalUrl(result.data)
      if (!safeUrl) {
        toast.error('Could not open the file. Try again.')
        return
      }
      window.open(safeUrl, '_blank', 'noopener,noreferrer')
    } else {
      toast.error('Could not open the file. Try again.')
    }
  }

  return {
    groupedData,
    loading,
    isError,
    error,
    refetch: () => { void refetch() },
    expandedBanks,
    expandedPeriods,
    expandedYears,
    editingItem,
    addingToStatement,
    activeMobileItem,
    deleteMutation,
    updateItemMutation,
    deleteItemMutation,
    addItemMutation,
    toggleBank,
    togglePeriod,
    toggleYear,
    setEditingItem,
    setAddingToStatement,
    setActiveMobileItem,
    handleDeleteStatement,
    handleDeleteItem,
    handleViewFile,
  }
}
