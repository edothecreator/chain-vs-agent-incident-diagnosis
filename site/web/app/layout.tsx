import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { BackendProvider } from "@/components/BackendProvider";
import Header from "@/components/Header";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbmono", display: "swap" });

export const metadata: Metadata = {
  title: "Chain vs Agent · experiment console",
  description: "Prompt chaining vs bounded-agentic workflow for cloud and DevSecOps incident diagnosis.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body className="min-h-screen font-sans text-[13px]">
        <BackendProvider>
          <Header />
          <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">{children}</main>
        </BackendProvider>
      </body>
    </html>
  );
}
