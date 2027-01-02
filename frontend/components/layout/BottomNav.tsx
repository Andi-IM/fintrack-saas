'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { Upload } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { getNavigationContext, NAV_ITEMS, type NavigationSection } from './navigation'

const IMPORT_SECTIONS: NavigationSection[] = ['receipts', 'statements', 'import']
const MOBILE_NAV_ITEMS = NAV_ITEMS.filter((item) => !IMPORT_SECTIONS.includes(item.section))

const IMPORT_LINKS = [
  { href: '/add?scan=Receipt', label: 'Pindai struk' },
  { href: '/add?scan=BankStatement', label: 'Unggah mutasi bank' },
  { href: '/import', label: 'Impor bukti GoPay' },
  { href: '/receipts', label: 'Riwayat struk' },
  { href: '/statements', label: 'Riwayat bank' },
]

function navItemClass(active: boolean) {
  return cn(
    "flex flex-col items-center justify-center gap-1 flex-1 min-w-11 max-w-16 min-h-11 h-12 rounded-xl transition-all",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
    active
      ? "text-primary font-bold"
      : "text-muted-foreground font-medium hover:text-foreground"
  )
}

function ImportMenu({ active }: { active: boolean }) {
  const [open, setOpen] = useState(false)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={navItemClass(active)}>
        <Upload className={cn("w-5 h-5", active ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
        <span className="text-[11px] max-[359px]:text-[10px] font-medium tracking-tight">Impor</span>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Impor data</DialogTitle>
          <DialogDescription>Pindai struk, unggah mutasi bank, impor bukti GoPay, atau buka riwayatnya.</DialogDescription>
        </DialogHeader>
        <nav aria-label="Pilihan impor" className="flex flex-col gap-1">
          {IMPORT_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={() => setOpen(false)}
              className="flex items-center min-h-11 rounded-lg px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </DialogContent>
    </Dialog>
  )
}

export function BottomNav() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { activeSection } = getNavigationContext(pathname, searchParams)

  return (
    <nav aria-label="Navigasi seluler" className="h-16 shrink-0 bg-card border-t border-border flex items-center justify-around px-2 z-30 md:hidden shadow-[0_-4px_10px_rgba(0,0,0,0.05)] box-content pb-[env(safe-area-inset-bottom)]">
      {MOBILE_NAV_ITEMS.map((item) => {
        const Icon = item.icon
        const active = item.section === activeSection
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={navItemClass(active)}
          >
            <Icon className={cn("w-5 h-5", active ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
            <span className="text-[11px] max-[359px]:text-[10px] font-medium tracking-tight">{item.label}</span>
          </Link>
        )
      })}
      <ImportMenu active={IMPORT_SECTIONS.includes(activeSection)} />
    </nav>
  )
}
