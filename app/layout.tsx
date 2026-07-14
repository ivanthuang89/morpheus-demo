import type { Metadata } from "next";
import "./globals.css";
import Script from "next/script";
import UserpilotInit from "@/components/UserpilotInit";

export const metadata: Metadata = {
  title: "morpheus — Meta Paid Media Performance",
  description: "Creative performance and test tracker for Meta paid media campaigns",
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
        {/* Userpilot — initialise SDK then queue identify once auth resolves */}
        <Script
          id="userpilot-sdk"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `
              window.userpilotSettings = { token: "NX-177898e5" };
              (function(n,i,v,r,s,c,x,z){x=window.Userpilot=window.Userpilot||{};if(!x._initialized){x._queue=[];s=i.getElementsByTagName('script')[0];z=i.createElement('script');z.async=true;z.src='https://js.userpilot.io/sdk/latest.js';s.parentNode.insertBefore(z,s);x._initialized=true;x._queue.push.apply(x._queue,['init','identify','reset','triggerFlow','triggerChecklist','hideBadge','showBadge','setDebug','openResource','closeResource','setLocale','setPageTrackingFilter','disableAutoPageTracking'].map(function(m){return [m,function(){x._queue.push([m,arguments]);}];}));}})(window,document);
              Userpilot.init("NX-177898e5", { hostname: "morpheus.dealmaker-labs.com" });
            `,
          }}
        />
        <UserpilotInit />
        {children}
      </body>
    </html>
  );
}
