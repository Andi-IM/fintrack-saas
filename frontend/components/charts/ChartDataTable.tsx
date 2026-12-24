'use client'

import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

export interface ChartDataRow {
  period: string
  value: string
  unit: string
}

/**
 * Native disclosure with the exact numbers the chart draws, so the same data
 * is readable without hovering a visual chart. Collapsed by default; grows no
 * extra tab stops until opened.
 */
export function ChartDataTable({
  caption,
  rows,
}: {
  caption: string
  rows: ChartDataRow[]
}) {
  if (rows.length === 0) return null

  return (
    <details className="mt-3 rounded-lg border border-border bg-card px-3 py-2">
      <summary className="cursor-pointer text-xs font-semibold text-foreground min-h-11 flex items-center">
        Lihat tabel data grafik
      </summary>
      <Table>
        <TableCaption>{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Periode</TableHead>
            <TableHead>Nilai</TableHead>
            <TableHead>Satuan</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow key={`${row.period}-${row.unit}-${index}`}>
              <TableCell>{row.period}</TableCell>
              <TableCell>{row.value}</TableCell>
              <TableCell>{row.unit}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </details>
  )
}
