import { getCachedUser } from '@/lib/supabase/cached-user'
import { Topbar } from '@/components/layout/Topbar'
import { Sidebar } from '@/components/layout/Sidebar'
import { BottomNav } from '@/components/layout/BottomNav'
import { Breadcrumbs } from '@/components/layout/Breadcrumbs'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { Suspense } from 'react'

async function UserTopbar() {
  const user = await getCachedUser()
  // Redirect handled by middleware.ts — no need to redirect here.
  return <Topbar email={user?.email} />
}

function TopbarSkeleton() {
  return (
    <header className="bg-card border-b border-border h-14 flex items-center justify-between px-6 flex-shrink-0 z-20 relative">
      <div className="flex items-center gap-2">
        <div className="w-8 h-8 bg-muted rounded-md animate-pulse"></div>
        <div className="w-24 h-5 bg-muted rounded animate-pulse"></div>
      </div>
      <div className="w-8 h-8 bg-muted rounded-full animate-pulse"></div>
    </header>
  )
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <NuqsAdapter>
      <QueryProvider>
        <div className="h-[100dvh] bg-background font-sans text-foreground flex flex-col overflow-hidden w-full">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-card focus:px-4 focus:py-3 focus:text-card-foreground focus:shadow-lg focus:outline focus:outline-2 focus:outline-ring"
          >
            Lewati ke konten utama
          </a>
          <Suspense fallback={<TopbarSkeleton />}>
            <UserTopbar />
          </Suspense>
          <div className="flex flex-1 overflow-hidden relative w-full">
            <Suspense fallback={<div className="w-20 lg:w-64 bg-sidebar border-r border-border hidden md:block shrink-0"></div>}>
              <Sidebar />
            </Suspense>
            <main id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto p-4 pb-6 md:p-8 relative scroll-smooth focus:outline-none">
              <div className="max-w-6xl mx-auto space-y-8">
                <Suspense fallback={<div className="mb-4 h-5 w-48 rounded bg-muted animate-pulse"></div>}>
                  <Breadcrumbs />
                </Suspense>
                {children}
              </div>
            </main>
          </div>
          <Suspense fallback={<div className="h-16 shrink-0 bg-card border-t border-border w-full md:hidden box-content pb-[env(safe-area-inset-bottom)]"></div>}>
            <BottomNav />
          </Suspense>
        </div>
      </QueryProvider>
    </NuqsAdapter>
  )
}
