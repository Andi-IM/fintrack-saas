'use client'

import { Banknote, LogOut } from 'lucide-react'
import { logout } from '@/features/auth/actions/auth'

export function Topbar({ email }: { email: string | undefined }) {
  return (
    <header className="bg-card text-card-foreground border-b border-border h-14 flex items-center justify-between px-6 flex-shrink-0 z-20 relative">
      <div className="flex items-center gap-2">
        <div className="bg-primary p-1.5 rounded-md flex items-center justify-center">
          <Banknote className="w-4 h-4 text-primary-foreground" aria-hidden="true" />
        </div>
        <span className="font-poppins font-bold tracking-tight text-lg">FinTrack <span className="text-primary italic">SaaS</span></span>
      </div>
      <div className="flex items-center gap-4">
        {email && (
          <div className="hidden sm:flex items-center gap-2 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-100 dark:bg-emerald-950/40 dark:border-emerald-900">
            <div className="w-2 h-2 bg-emerald-500 rounded-full" aria-hidden="true"></div>
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{email}</span>
          </div>
        )}
        <form action={logout}>
          <button
            type="submit"
            className="text-muted-foreground hover:text-foreground transition-colors flex items-center justify-center min-h-11 min-w-11 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label="Keluar"
            title="Keluar"
          >
            <LogOut className="w-5 h-5" aria-hidden="true" />
          </button>
        </form>
      </div>
    </header>
  )
}
