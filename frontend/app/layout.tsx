import type {Metadata} from 'next';
import { Inter, Poppins } from 'next/font/google';
import './globals.css';
import { cn } from "@/lib/utils";
import { Telemetry } from '@/components/providers/Telemetry';
import { Toaster } from 'sonner';

const inter = Inter({subsets:['latin'], variable:'--font-sans', display:'swap'});
// Only the weights actually used by `font-poppins` (font-bold 700, font-extrabold 800).
const poppins = Poppins({ weight: ['700', '800'], subsets: ['latin'], variable: '--font-poppins', display: 'swap' });

export const metadata: Metadata = {
  title: 'FinTrack SaaS',
  description: 'Finance Tracker',
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="id" className={cn(poppins.variable, "font-sans", inter.variable)} suppressHydrationWarning>
      <head>
        {/* Preconnect to Supabase to speed up client-side network requests (DNS + SSL Handshake) */}
        {process.env.NEXT_PUBLIC_SUPABASE_URL && (
          <link rel="preconnect" href={process.env.NEXT_PUBLIC_SUPABASE_URL} crossOrigin="anonymous" />
        )}
      </head>
      <body className="font-sans antialiased" suppressHydrationWarning>
        {children}
        <Toaster richColors />
        {process.env.VERCEL === '1' && <Telemetry />}
      </body>
    </html>
  );
}
