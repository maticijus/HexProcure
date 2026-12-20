import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // src/proxy.ts runs on every route, so Next buffers each request body for it and keeps only the
    // first proxyClientMaxBodySize bytes (default 10 MiB); a longer body reaches the route cut short.
    // The largest body the app accepts is the e-invoice import: a 10 MiB PDF plus 64 KiB for the
    // multipart envelope (MAX_PDF_BYTES + ENVELOPE_BYTES in src/app/api/v1/invoices/import/route.ts,
    // which refuses a larger Content-Length). Next cuts only when a body exceeds the limit, so a body
    // of exactly this size arrives whole. Keep the two numbers equal.
    proxyClientMaxBodySize: 10 * 1024 * 1024 + 64 * 1024,
  },
};

export default nextConfig;
