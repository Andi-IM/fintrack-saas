import { Skeleton } from '@/components/ui/skeleton'
import { Card, CardContent, CardHeader } from '@/components/ui/card'

export default function NewInvestmentAccountLoading() {
  return (
    <div className="mx-auto max-w-2xl space-y-6" role="status" aria-label="Memuat formulir akun investasi">
      <Skeleton className="h-5 w-36" />

      <Card>
        <CardHeader className="space-y-2">
          <Skeleton className="h-6 w-56 max-w-full" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </CardHeader>
        <CardContent className="space-y-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-11 w-full" />
            </div>
          ))}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
            <Skeleton className="h-11 w-24" />
            <Skeleton className="h-11 w-32" />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
