import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "VORTEX — Engineering Command Center",
  description:
    "Autonomous engineering intelligence for the AURVYN ecosystem. Think · Architect · Engineer · Test · Verify · Deliver.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
