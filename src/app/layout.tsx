import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { SessionProvider } from "@/components/Session";
import { WalletButton } from "@/components/WalletButton";

export const metadata: Metadata = {
  title: "idleware · browser embedding network",
  description: "Rent classmates' idle browsers to embed text, then search it locally.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <SessionProvider>
          <header className="border-b border-black/10 bg-white">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3">
              <nav className="flex items-center gap-5 text-sm">
                <Link href="/" className="font-semibold tracking-tight">idleware</Link>
                <Link href="/requester" className="text-black/70 hover:text-black">Requester</Link>
                <Link href="/provider" className="text-black/70 hover:text-black">Provider</Link>
                <Link href="/calibrate" className="text-black/70 hover:text-black">Calibrate</Link>
                <Link href="/eval" className="text-black/70 hover:text-black">Evaluate</Link>
              </nav>
              <WalletButton />
            </div>
          </header>
          <main className="mx-auto max-w-6xl px-5 py-8">{children}</main>
        </SessionProvider>
      </body>
    </html>
  );
}
