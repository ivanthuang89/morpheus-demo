import type { Metadata } from "next";
import "./globals.css";
import UserpilotInit from "@/components/UserpilotInit";

export const metadata: Metadata = {
  title: "morpheus — Publisher Hub",
  description: "Newsletter publisher performance, placement matching, and content analysis for the ad network",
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
        {/* Userpilot — initialise SDK then identify once auth resolves */}
        <UserpilotInit />
        {children}
      </body>
    </html>
  );
}
