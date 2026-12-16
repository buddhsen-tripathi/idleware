import type { Metadata } from "next";
import "./globals.css";
import { SessionProvider } from "@/components/Session";
import { SharingProvider } from "@/components/Sharing";
import { Shell } from "@/components/Shell";

export const metadata: Metadata = {
  title: "idleware · Semantic search",
  description: "Create a searchable index of public text or share your browser to process jobs.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">
        <SessionProvider>
          <SharingProvider>
            <Shell>{children}</Shell>
          </SharingProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
