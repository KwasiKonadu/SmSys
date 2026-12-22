import type { Metadata } from "next";
import { Ubuntu } from "next/font/google";
import "./globals.css";

const ubuntu = Ubuntu({ subsets: ["latin"], weight: ["300", "400", "500", "700"], variable: "--font-ubuntu" });

export const metadata: Metadata = {
  title: "School Management",
  description: "School management SaaS",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`h-full antialiased ${ubuntu.variable}`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
