'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { cn } from '@/lib/utils'
import { getNavigationContext, NAV_ITEMS } from './navigation'

export function BottomNav() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { activeSection } = getNavigationContext(pathname, searchParams)

  return (
    <nav aria-label="Navigasi seluler" className="h-16 shrink-0 bg-card border-t border-border flex items-center justify-around px-2 z-30 md:hidden shadow-[0_-4px_10px_rgba(0,0,0,0.05)] box-content pb-[env(safe-area-inset-bottom)]">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon
        const active = item.section === activeSection
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              "flex flex-col items-center justify-center gap-1 flex-1 min-w-11 max-w-16 min-h-11 h-12 rounded-xl transition-all",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              active
                ? "text-primary font-bold"
                : "text-muted-foreground font-medium hover:text-foreground"
            )}
          >
            <Icon className={cn("w-5 h-5", active ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
            <span className="text-[11px] max-[359px]:text-[10px] font-medium tracking-tight">{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
