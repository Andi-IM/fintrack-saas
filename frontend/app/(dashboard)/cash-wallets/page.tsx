import { redirect } from 'next/navigation'

export const metadata = {
  title: 'Dompet Tunai | FinTrack',
}

/** Cash wallets are accounts now; keep old links working. */
export default function CashWalletsPage() {
  redirect('/accounts')
}
