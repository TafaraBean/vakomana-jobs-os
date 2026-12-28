import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vakomana Jobs OS",
  description: "Predictive end-to-end employment engine for South Africa",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
