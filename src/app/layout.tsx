import type { Metadata } from "next";

import "./fonts.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Portal Grupo Capuzzo",
  description: "Portal corporativo do Grupo Capuzzo.",
  icons: {
    icon: "/brand-mark.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
