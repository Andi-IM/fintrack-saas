'use client'

import { AlertTriangle, ImageOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import type {
  BalanceImpactItem,
  PreviewCounts,
  PreviewOutcome,
  PreviewWarning,
} from '@/features/wallet-import/types'
import {
  COUNT_LABELS,
  COUNT_TO_OUTCOME,
  OUTCOME_BADGE_CLASSES,
  WARNING_TITLES,
  formatLegAmount,
} from './import-helpers'

export interface ImportSummaryProps {
  counts: PreviewCounts
  totalItems: number
  activeOutcome: PreviewOutcome | 'all'
  onSelectOutcome: (outcome: PreviewOutcome | 'all') => void
  warnings: PreviewWarning[]
  unmatchedFiles: string[]
  balanceImpact: BalanceImpactItem[]
}

const COUNT_KEYS: (keyof PreviewCounts)[] = [
  'post',
  'evidenceOnly',
  'needsReview',
  'alreadyImported',
  'conflict',
  'invalid',
]

export function ImportSummary({
  counts,
  totalItems,
  activeOutcome,
  onSelectOutcome,
  warnings,
  unmatchedFiles,
  balanceImpact,
}: ImportSummaryProps) {
  return (
    <div className="space-y-4">
      <div
        role="group"
        aria-label="Ringkasan hasil pratinjau"
        className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7"
      >
        <button
          type="button"
          onClick={() => onSelectOutcome('all')}
          aria-pressed={activeOutcome === 'all'}
          className={cn(
            'rounded-xl border px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            activeOutcome === 'all'
              ? 'border-indigo-400 bg-indigo-50 text-indigo-900'
              : 'border-slate-200 bg-card text-foreground hover:bg-slate-50 dark:hover:bg-muted'
          )}
        >
          <span className="block text-2xl font-bold font-mono">{totalItems}</span>
          <span className="block text-xs font-bold">Semua</span>
        </button>
        {COUNT_KEYS.map((key) => {
          const outcome = COUNT_TO_OUTCOME[key]
          const value = counts[key]
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelectOutcome(outcome)}
              aria-pressed={activeOutcome === outcome}
              className={cn(
                'rounded-xl border px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                activeOutcome === outcome
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-900'
                  : 'border-slate-200 bg-card text-foreground hover:bg-slate-50 dark:hover:bg-muted',
                value === 0 && activeOutcome !== outcome && 'opacity-70'
              )}
            >
              <span className="block text-2xl font-bold font-mono">{value}</span>
              <span className="mt-0.5 block text-xs font-bold">{COUNT_LABELS[key]}</span>
              <span
                aria-hidden="true"
                className={cn(
                  'mt-1 inline-block h-1.5 w-6 rounded-full border',
                  OUTCOME_BADGE_CLASSES[outcome]
                )}
              />
            </button>
          )
        })}
      </div>

      {warnings.length > 0 && (
        <div role="status" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {warnings.map((warning) => (
            <div key={`${warning.code}-${warning.message}`} className="flex gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-bold">{WARNING_TITLES[warning.code] ?? warning.code}</p>
                <p>{warning.message}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {balanceImpact.length > 0 && (
        <section
          aria-label="Dampak ke saldo"
          className="rounded-xl border border-slate-200 bg-card p-3 text-xs"
        >
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Dampak ke saldo (setelah konfirmasi)
          </h3>
          <ul className="mt-2 space-y-1">
            {balanceImpact.map((impact) => (
              <li
                key={`${impact.accountId ?? impact.unit}-${impact.name}`}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span className="font-medium text-foreground">
                  {impact.name}
                  {impact.unit === 'GOPAY_COIN' ? ' · coin' : ''}
                </span>
                <span className="flex flex-wrap items-center gap-2 font-mono">
                  <span className="text-muted-foreground">
                    {formatLegAmount(impact.current, impact.unit)} →{' '}
                    {formatLegAmount(impact.projected, impact.unit)}
                  </span>
                  <span
                    className={cn(
                      'font-bold',
                      impact.delta > 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : impact.delta < 0
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-muted-foreground'
                    )}
                  >
                    {impact.delta > 0 ? '+' : ''}
                    {formatLegAmount(impact.delta, impact.unit)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {unmatchedFiles.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-muted-foreground dark:bg-muted/40">
          <p className="flex items-center gap-1.5 font-bold text-foreground">
            <ImageOff className="h-3.5 w-3.5" aria-hidden="true" />
            {unmatchedFiles.length} screenshot tidak cocok dengan baris TSV
          </p>
          <p className="mt-1 break-words">
            {unmatchedFiles.slice(0, 10).join(', ')}
            {unmatchedFiles.length > 10 ? `, dan ${unmatchedFiles.length - 10} file lain` : ''}
          </p>
        </div>
      )}
    </div>
  )
}
