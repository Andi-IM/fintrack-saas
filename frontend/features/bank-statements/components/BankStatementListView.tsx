'use client'


import type { UseBankStatementsReturn } from '@/features/bank-statements/hooks/use-bank-statements'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import {
  ChevronDown,
  ChevronRight,
  Building2,
  Calendar,
  FileText,
  ArrowUpRight,
  ArrowDownLeft,
  Loader2,
  Trash2,
  Pencil,
  Plus,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import ItemEditDialog from '@/components/statements/ItemEditDialog'
import type { ItemFormData } from '@/components/statements/ItemEditDialog'
import { BankStatementListSkeleton } from '@/components/ui/statements-skeleton'
import { QueryErrorAlert } from '@/components/feedback/QueryErrorAlert'
import { formatDateForInput } from '@/lib/utils/date'
import { formatStatementPeriodLabel, getStatementYearKey, groupStatementsByYear } from '@/lib/utils/statement-period'
import { cn } from '@/lib/utils'

export function BankStatementListView({
  groupedData,
  loading,
  isError,
  error,
  refetch,
  expandedBanks,
  expandedPeriods,
  expandedYears,
  editingItem,
  addingToStatement,
  activeMobileItem,
  deleteMutation,
  updateItemMutation,
  deleteItemMutation,
  addItemMutation,
  toggleBank,
  togglePeriod,
  toggleYear,
  setEditingItem,
  setAddingToStatement,
  setActiveMobileItem,
  handleDeleteStatement,
  handleDeleteItem,
  handleViewFile,
}: UseBankStatementsReturn) {
  if (loading) {
    return <BankStatementListSkeleton />
  }

  if (isError) {
    return <QueryErrorAlert error={error} onRetry={refetch} subject="bank statements" />
  }

  if (!groupedData || Object.keys(groupedData).length === 0) {
    return (
      <Card className="border-dashed border-2 bg-muted/50" data-testid="empty-statement-state">
        <CardContent className="h-64 flex flex-col items-center justify-center text-muted-foreground space-y-4">
          <FileText className="w-16 h-16 stroke-[1.5] text-muted-foreground/50" />
          <p className="text-sm font-medium">
          No bank statements found. Upload one to get started.
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <>
      <div className="space-y-4">
        {Object.entries(groupedData).map(([bank, statements]) => (
          <section key={bank} aria-label={`Grup Bank ${bank}`} className="border border-border rounded-xl overflow-hidden bg-card text-card-foreground shadow-sm">
            {/* Bank Header */}
            <h2>
              <button
                type="button"
                onClick={() => toggleBank(bank)}
                aria-expanded={expandedBanks.includes(bank)}
                className="w-full flex items-center justify-between gap-3 p-4 hover:bg-muted/50 transition-colors bg-muted/50"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="bg-indigo-500/100/15 p-2 rounded-lg text-indigo-600 dark:text-indigo-400 shrink-0">
                    <Building2 className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <span className="break-words text-left font-bold text-foreground">{bank}</span>
                  <span className="shrink-0 text-xs font-medium bg-muted text-muted-foreground px-2 py-0.5 rounded-full">
                    {statements.length} Statements
                  </span>
                </div>
                {expandedBanks.includes(bank) ? <ChevronDown className="w-5 h-5 text-muted-foreground" /> : <ChevronRight className="w-5 h-5 text-muted-foreground" />}
              </button>
            </h2>

            {/* Periods List */}
            {expandedBanks.includes(bank) && groupStatementsByYear(statements).map(({ year, statements: yearStatements }) => {
              const yearKey = getStatementYearKey(bank, year)
              const yearExpanded = expandedYears.includes(yearKey)
              return (
              <div key={yearKey} className="border-t border-border first:border-t-0">
                <button
                  type="button"
                  onClick={() => toggleYear(yearKey)}
                  aria-expanded={yearExpanded}
                  className="w-full flex items-center justify-between px-6 py-3 hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-bold text-foreground">{year ?? 'Unknown year'}</span>
                    <span className="text-xs font-medium text-muted-foreground">{yearStatements.length} Statements</span>
                  </div>
                  {yearExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                </button>

                {yearExpanded && (
              <div className="divide-y divide-slate-100">
                {yearStatements.map((statement) => {
                  const statementPeriodLabel = formatStatementPeriodLabel(statement.statement_period)

                  return (
                    <article key={statement.id} className="bg-card text-card-foreground">
                    <div className="w-full flex flex-wrap items-center justify-between gap-2 px-6 py-3 hover:bg-muted/50 transition-colors">
                      <button
                        type="button"
                        onClick={() => togglePeriod(statement.id)}
                        aria-expanded={expandedPeriods.includes(statement.id)}
                        className="min-h-11 min-w-40 flex-1 flex items-center gap-3 text-left focus-visible:outline-indigo-500 cursor-pointer outline-none"
                      >
                        <Calendar className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
                        <span className="text-sm font-semibold text-muted-foreground hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors">{statementPeriodLabel}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11 lg:h-8 lg:w-8 text-rose-500 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-500/100/10"
                          aria-label={`Hapus laporan mutasi ${statementPeriodLabel}`}
                          onClick={(e) => handleDeleteStatement(e, statement.id, statement.file_path)}
                          disabled={deleteMutation.isPending && deleteMutation.variables?.id === statement.id}
                        >
                          {deleteMutation.isPending && deleteMutation.variables?.id === statement.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-11 lg:h-8 text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-500/100/10 font-bold text-xs"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleViewFile(statement.file_path)
                          }}
                        >
                          <FileText className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                          View PDF
                        </Button>
                        <button
                          type="button"
                          onClick={() => togglePeriod(statement.id)}
                          tabIndex={-1}
                          className="inline-flex min-h-11 min-w-11 items-center justify-center outline-none cursor-pointer text-muted-foreground/50 hover:text-muted-foreground"
                          aria-hidden="true"
                        >
                          {expandedPeriods.includes(statement.id) ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    {/* Transaction Details */}
                    {expandedPeriods.includes(statement.id) && (
                      <div className="px-6 pb-4 bg-muted/30">
                        {/* Balance Summary */}
                        <div className="grid grid-cols-2 gap-3 mb-3">
                          <div className="bg-card text-card-foreground p-3 rounded-lg border border-border shadow-sm">
                            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Saldo Awal</p>
                            <p className="text-sm font-bold text-muted-foreground tabular-nums flex items-baseline gap-1">
                              <span className="text-xs opacity-70 font-medium">Rp</span>
                              <span>{(statement.opening_balance || 0).toLocaleString('id-ID')}</span>
                            </p>
                          </div>
                          <div className="bg-card text-card-foreground p-3 rounded-lg border border-border shadow-sm">
                            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Saldo Akhir</p>
                            <p className="text-sm font-bold text-indigo-600 dark:text-indigo-400 tabular-nums flex items-baseline gap-1">
                              <span className="text-xs opacity-70 font-medium">Rp</span>
                              <span>{(statement.closing_balance || 0).toLocaleString('id-ID')}</span>
                            </p>
                          </div>
                        </div>

                        {/* Desktop Table View */}
                        <div
                          className="hidden md:block rounded-lg border border-border bg-card shadow-sm overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
                          role="region"
                          aria-label={`Tabel transaksi statement ${statement.bank_name} ${statement.statement_period}`}
                          tabIndex={0}
                        >
                          <table className="w-full text-left text-xs">
                            <caption className="sr-only">
                              Transaksi statement {statement.bank_name} periode {statement.statement_period}
                            </caption>
                            <thead className="bg-muted text-muted-foreground font-bold uppercase tracking-wider border-b border-border">
                              <tr>
                                <th scope="col" className="px-4 py-2">Date</th>
                                <th scope="col" className="px-4 py-2">Description</th>
                                <th scope="col" className="px-4 py-2 text-right">Amount</th>
                                <th scope="col" className="px-4 py-2 text-right">Balance</th>
                                <th scope="col" className="px-4 py-2 text-right w-16">Actions</th>
                              </tr>
                            </thead>
                            <tbody data-state="loaded" className="divide-y divide-slate-100">
                              {statement.bank_statement_items.map((item) => (
                                <tr key={item.id} className="hover:bg-muted/50 transition-colors">
                                  <td className="px-4 py-2.5 text-muted-foreground whitespace-nowrap">
                                    {new Date(item.date).toLocaleString('id-ID', {
                                      day: '2-digit', month: '2-digit', year: 'numeric',
                                      hour: '2-digit', minute: '2-digit',
                                    })}
                                  </td>
                                  <td className="px-4 py-2.5">
                                    <p className="font-bold text-muted-foreground line-clamp-1">{item.description}</p>
                                    <p className="text-[10px] text-muted-foreground">{item.category}</p>
                                  </td>
                                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                    <div className={cn("flex items-center justify-between w-full tabular-nums font-bold", item.type === 'income' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400')}>
                                      <div className="flex items-center gap-1 opacity-80">
                                        {item.type === 'income' ? <ArrowDownLeft className="w-3 h-3" /> : <ArrowUpRight className="w-3 h-3" />}
                                        <span className="text-xs">Rp</span>
                                      </div>
                                      <span>{item.amount.toLocaleString('id-ID')}</span>
                                    </div>
                                  </td>
                                  <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums font-medium text-muted-foreground">
                                    {item.balance !== null && item.balance !== undefined ? (
                                      <div className="flex items-center justify-between w-full">
                                        <span className="text-xs opacity-70">Rp</span>
                                        <span>{Number(item.balance).toLocaleString('id-ID')}</span>
                                      </div>
                                    ) : (
                                      '-'
                                    )}
                                  </td>
                                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                    <div className="flex items-center justify-end gap-1">
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-indigo-700 dark:text-indigo-300 hover:text-indigo-800 dark:hover:text-indigo-200 hover:bg-indigo-500/100/10"
                                        aria-label={`Edit item ${item.description}`}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          setEditingItem({ statementId: statement.id, item })
                                        }}
                                      >
                                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                      </Button>
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-rose-700 hover:text-rose-800 dark:text-rose-400 dark:hover:text-rose-300 hover:bg-rose-500/100/10"
                                        aria-label={`Hapus item ${item.description}`}
                                        onClick={(e) => handleDeleteItem(e, item.id)}
                                        disabled={deleteItemMutation.isPending && deleteItemMutation.variables === item.id}
                                      >
                                        {deleteItemMutation.isPending && deleteItemMutation.variables === item.id ? (
                                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                        ) : (
                                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                        )}
                                      </Button>
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <div className="px-4 py-2 border-t border-border bg-muted/50">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-500/100/10 font-bold"
                              onClick={(e) => {
                                e.stopPropagation()
                                setAddingToStatement(statement.id)
                              }}
                            >
                              <Plus className="w-3.5 h-3.5 mr-1" />
                              Add Item
                            </Button>
                          </div>
                        </div>

                        {/* Mobile Card List View */}
                        <div className="md:hidden space-y-3">
                          {statement.bank_statement_items.map((item) => (
                            <button
                              type="button"
                              key={item.id}
                              className="w-full text-left bg-card text-card-foreground rounded-lg border border-border p-3.5 space-y-2 shadow-none hover:border-border hover:bg-muted/30 transition-all cursor-pointer active:scale-[0.99] focus-visible:outline-indigo-500"
                              onClick={() => setActiveMobileItem({ statementId: statement.id, item })}
                            >
                              <div className="flex justify-between items-start gap-2">
                                <div>
                                  <p className="text-[10px] font-bold text-muted-foreground">
                                    {new Date(item.date).toLocaleString('id-ID', {
                                      day: '2-digit', month: '2-digit', year: 'numeric',
                                      hour: '2-digit', minute: '2-digit',
                                    })}
                                  </p>
                                  <p className="font-bold text-foreground text-xs mt-1 leading-normal break-words">
                                    {item.description}
                                  </p>
                                  {item.category && (
                                    <span className="inline-block mt-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border">
                                      {item.category}
                                    </span>
                                  )}
                                </div>
                                <div className="text-right">
                                    <div className={cn("flex items-center justify-between w-full tabular-nums font-bold text-xs", item.type === 'income' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400')}>
                                      <div className="flex items-center gap-0.5 opacity-80">
                                        {item.type === 'income' ? <ArrowDownLeft className="w-2.5 h-2.5" /> : <ArrowUpRight className="w-2.5 h-2.5" />}
                                        <span className="text-[10px]">Rp</span>
                                      </div>
                                      <span>{item.amount.toLocaleString('id-ID')}</span>
                                    </div>
                                  {item.balance !== null && item.balance !== undefined && (
                                      <div className="flex items-center justify-between w-full text-[9px] text-muted-foreground tabular-nums mt-0.5">
                                        <span className="opacity-70">Saldo: Rp</span>
                                        <span>{Number(item.balance).toLocaleString('id-ID')}</span>
                                      </div>
                                  )}
                                </div>
                              </div>
                            </button>
                          ))}

                          <Button
                            variant="outline"
                            size="sm"
                            className="w-full h-8 text-xs text-indigo-600 dark:text-indigo-400 border-indigo-500/30 hover:bg-indigo-500/100/10 font-bold flex items-center justify-center gap-1.5 rounded-lg"
                            onClick={(e) => {
                              e.stopPropagation()
                              setAddingToStatement(statement.id)
                            }}
                          >
                            <Plus className="w-3.5 h-3.5" /> Add Item
                          </Button>
                        </div>
                      </div>
                    )}
                  </article>
                  )
                })}
              </div>
                )}
              </div>
              )
            })}
          </section>
        ))}
      </div>

      {/* Edit Item Dialog */}
      {editingItem && (
        <ItemEditDialog
          open={!!editingItem}
          onOpenChange={() => setEditingItem(null)}
          title="Edit Transaction Item"
          initialData={{
            date: formatDateForInput(editingItem.item.date),
            description: editingItem.item.description,
            amount: editingItem.item.amount,
            type: editingItem.item.type as 'income' | 'expense',
            category: editingItem.item.category || '',
            balance: editingItem.item.balance !== null && editingItem.item.balance !== undefined
              ? Number(editingItem.item.balance)
              : undefined,
          }}
          onSave={async (data) => {
            await updateItemMutation.mutateAsync({ itemId: editingItem.item.id, data })
          }}
        />
      )}

      {/* Add Item Dialog */}
      {addingToStatement && (
        <ItemEditDialog
          open={!!addingToStatement}
          onOpenChange={() => setAddingToStatement(null)}
          title="Add Transaction Item"
          onSave={async (data: ItemFormData) => {
            await addItemMutation.mutateAsync({ statementId: addingToStatement, data })
          }}
        />
      )}

      {/* Mobile Action Drawer */}
      <Dialog open={!!activeMobileItem} onOpenChange={() => setActiveMobileItem(null)}>
        <DialogContent
          showCloseButton={false}
          className="fixed bottom-0 top-auto left-0 right-0 translate-y-0 translate-x-0 w-full max-w-full rounded-t-2xl rounded-b-none border-t border-border p-6 gap-4 bg-card text-card-foreground pb-8 focus:outline-none focus-visible:ring-0 data-open:animate-in data-open:fade-in-0 data-open:slide-in-from-bottom-full data-closed:animate-out data-closed:fade-out-0 data-closed:slide-out-to-bottom-full duration-200 ease-out"
        >
          <div className="mx-auto w-12 h-1.5 bg-muted rounded-full mb-2" />
          <DialogHeader className="text-left">
            <DialogTitle className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
              Kelola Item Mutasi
            </DialogTitle>
            <DialogDescription className="text-foreground font-bold text-base mt-1.5 leading-relaxed">
              {activeMobileItem?.item.description || 'Tanpa Deskripsi'}
            </DialogDescription>
          </DialogHeader>

          {activeMobileItem && (
            <div className="space-y-4 my-2">
              <div className="flex justify-between items-center bg-muted/50 p-3 rounded-lg border border-border">
                <span className="text-xs text-muted-foreground font-medium">Nominal Mutasi</span>
                <div className={cn("flex items-baseline gap-1 font-bold tabular-nums text-base", activeMobileItem.item.type === 'income' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400')}>
                  <span className="text-xs opacity-70 font-medium">{activeMobileItem.item.type === 'income' ? '+' : '-'} Rp</span>
                  <span>{activeMobileItem.item.amount.toLocaleString('id-ID')}</span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                <div>
                  <span className="block text-[10px] text-muted-foreground uppercase font-bold tracking-tight">Kategori</span>
                  <span className="font-bold text-foreground mt-0.5 block">{activeMobileItem.item.category || '-'}</span>
                </div>
                <div>
                  <span className="block text-[10px] text-muted-foreground uppercase font-bold tracking-tight">Tanggal</span>
                  <span className="font-bold text-foreground mt-0.5 block">
                    {new Date(activeMobileItem.item.date).toLocaleString('id-ID', {
                      day: '2-digit', month: '2-digit', year: 'numeric',
                      hour: '2-digit', minute: '2-digit',
                    })}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <Button
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold h-11 flex items-center justify-center gap-2 rounded-xl"
              onClick={() => {
                if (activeMobileItem) {
                  setEditingItem({ statementId: activeMobileItem.statementId, item: activeMobileItem.item })
                  setActiveMobileItem(null)
                }
              }}
            >
              <Pencil className="w-4 h-4" /> Edit Item
            </Button>
            <Button
              variant="outline"
              className="w-full border-rose-500/30 text-rose-700 dark:text-rose-400 hover:bg-rose-500/100/10 hover:text-rose-800 dark:hover:text-rose-300 font-bold h-11 flex items-center justify-center gap-2 rounded-xl"
              onClick={async () => {
                if (activeMobileItem && confirm('Delete this transaction item?')) {
                  await deleteItemMutation.mutateAsync(activeMobileItem.item.id)
                  setActiveMobileItem(null)
                }
              }}
            >
              <Trash2 className="w-4 h-4" /> Hapus Item
            </Button>
            <Button
              variant="ghost"
              className="w-full text-muted-foreground hover:bg-muted font-bold h-11 rounded-xl"
              onClick={() => setActiveMobileItem(null)}
              data-testid="batal-btn"
            >
              Batal
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
