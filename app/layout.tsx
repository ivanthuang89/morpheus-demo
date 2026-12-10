import type { Metadata } from "next";
import "./globals.css";
import UserpilotInit from "@/components/UserpilotInit";
import { isDemoMode } from "@/lib/demo";

export const metadata: Metadata = {
  title: "morpheus — AI-Powered Media Intelligence",
  description: "AI-powered media intelligence platform built by Ivan Huang — campaign analytics, creative intelligence, media planning, and automated reporting in one platform.",
  openGraph: {
    title: "morpheus — AI-Powered Media Intelligence",
    description: "AI-powered media intelligence platform built by Ivan Huang. Became DealMaker's #1 internal tool in four months.",
    url: "https://morpheus-demo-kappa.vercel.app",
    type: "website",
    images: [{ url: "https://morpheus-demo-kappa.vercel.app/og-morpheus-v2.jpg", width: 1200, height: 627 }],
  },
  twitter: {
    card: "summary_large_image",
    images: ["https://morpheus-demo-kappa.vercel.app/og-morpheus-v2.jpg"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Graduate&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-zinc-950 text-zinc-100 antialiased min-h-screen">
        {isDemoMode && (
          <div className="h-7 flex items-center justify-center bg-bg text-text-secondary text-[11px]">
            Demo mode · Data is illustrative only
          </div>
        )}
        {/* Userpilot — initialise SDK then identify once auth resolves */}
        <UserpilotInit />
        {children}
      </body>
    </html>
  );
}
