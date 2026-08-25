import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'standalone',
  // Pins the dev-server root explicitly — without this, Turbopack's root
  // auto-detection walks up from cwd looking for lockfiles and can land on a
  // stray one in the parent directory, silently serving from the wrong root
  // (every route 404s, including static pages) instead of this project.
  turbopack: {
    root: __dirname,
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '**.fbcdn.net' },
      { protocol: 'https', hostname: '**.facebook.com' },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-eval' 'unsafe-inline' https://js.userpilot.io",
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://media.userpilot.io",
              "img-src 'self' data: blob: https://*.fbcdn.net https://*.facebook.com https://media.userpilot.io",
              "font-src 'self' https://fonts.gstatic.com",
              "connect-src 'self' https://meta-tracker-api.vercel.app https://api.anthropic.com https://*.userpilot.io wss://*.userpilot.io",
              "worker-src blob:",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
