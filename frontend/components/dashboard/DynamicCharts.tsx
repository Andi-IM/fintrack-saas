'use client'

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import { Skeleton } from '@/components/ui/skeleton'

const TransactionChart = dynamic(
  () => import('./TransactionChart').then(mod => mod.TransactionChart),
  { ssr: false, loading: () => <Skeleton className="h-[400px] w-full rounded-xl" /> }
)

const FinancialInsights = dynamic(
  () => import('./FinancialInsights').then(mod => mod.FinancialInsights),
  { ssr: false, loading: () => <Skeleton className="h-[400px] w-full rounded-xl" /> }
)

function RenderNearViewport({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '200px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={ref} className="min-h-[400px]">
      {visible ? children : <Skeleton className="h-[400px] w-full rounded-xl" />}
    </div>
  )
}

export function TransactionChartLazy(props: ComponentProps<typeof TransactionChart>) {
  return (
    <RenderNearViewport>
      <TransactionChart {...props} />
    </RenderNearViewport>
  )
}

export function FinancialInsightsLazy(props: ComponentProps<typeof FinancialInsights>) {
  return (
    <RenderNearViewport>
      <FinancialInsights {...props} />
    </RenderNearViewport>
  )
}
