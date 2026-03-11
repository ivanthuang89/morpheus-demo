import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Miso Tracker — Meta Paid Media Performance",
  description: "Creative performance and test tracker for Meta paid media campaigns",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[#0a0a0b] text-zinc-100 antialiased min-h-screen">
        {children}
      </body>
    </html>
  );
}
