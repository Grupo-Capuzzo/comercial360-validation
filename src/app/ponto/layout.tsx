/* eslint-disable @next/next/no-page-custom-font -- The Portal serves these brand fonts in its existing ERP shell. */
import type { ReactNode } from "react";
import { PontoThemeSync } from "@/components/ponto/ponto-theme-sync";

export default function PontoLayout({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontFamily: "Lato, sans-serif" }}>
      <PontoThemeSync />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700&family=Raleway:wght@600;700;800&display=swap" rel="stylesheet" />
      {children}
    </div>
  );
}
