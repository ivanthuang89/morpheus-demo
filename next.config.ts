import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'standalone',
  // pdfjs-dist runs server-side only (app/api/pdf-analysis) and, since v6,
  // loads its fake worker via a relative dynamic import that must resolve from
  // node_modules at runtime. Bundling it into the server chunks breaks that;
  // keeping it external makes the route behave exactly like plain Node.
  serverExternalPackages: ['pdfjs-dist'],
  // The standalone output tracer only copies files it can see statically.
  // pdfjs loads its fake worker through a dynamic import with a computed path,
  // so pdf.worker.mjs (and the standard fonts it reads on demand) must be
  // listed explicitly or the deployed route fails with "Setting up fake
  // worker failed: Cannot find module .../pdf.worker.mjs". Caught by running
  // the extraction inside the built image; a plain `node` test passes without it.
  outputFileTracingIncludes: {
    '/api/pdf-analysis': [
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      './node_modules/pdfjs-dist/standard_fonts/**',
    ],
  },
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
