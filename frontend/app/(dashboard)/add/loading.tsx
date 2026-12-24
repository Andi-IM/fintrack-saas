import { Skeleton } from '@/components/ui/skeleton'
import { Card, CardContent, CardHeader } from '@/components/ui/card'

export default function AddLoading() {
  return (
    <div className="space-y-6" role="status" aria-label="Memuat formulir transaksi">
      <div className="mb-2 flex items-center justify-between">
        <Skeleton className="h-8 w-56 max-w-full" />
      </div>

      <Card>
        <CardHeader className="space-y-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </CardHeader>
        <CardContent className="space-y-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-11 w-full" />
            </div>
          ))}
          <div className="flex flex-wrap justify-end gap-2 pt-4">
            <Skeleton className="h-11 w-24" />
            <Skeleton className="h-11 w-36" />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
