'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { ChevronRight } from 'lucide-react'
import { getNavigationContext } from './navigation'

export function Breadcrumbs() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { breadcrumbs } = getNavigationContext(pathname, searchParams)

  return (
    <nav aria-label="Breadcrumb" className="mb-4 text-sm text-muted-foreground">
      <ol className="flex min-w-0 flex-wrap items-center gap-1">
        {breadcrumbs.map((item, index) => {
          const isCurrent = index === breadcrumbs.length - 1

          return (
            <li key={`${item.label}-${index}`} className="flex min-w-0 items-center gap-1">
              {index > 0 && <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />}
              {item.href && !isCurrent ? (
                <Link href={item.href} className="truncate py-3 lg:py-0 font-medium text-muted-foreground transition-colors hover:text-foreground">
                  {item.label}
                </Link>
              ) : (
                <span className="truncate font-semibold text-foreground" aria-current={isCurrent ? 'page' : undefined}>
                  {item.label}
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
