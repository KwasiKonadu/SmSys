import type { NextConfig } from "next";

// The browser only talks to this app. Requests to /api/* are forwarded to the
// NestJS API, so the session cookie belongs to one origin and needs no CORS.
// Evaluated when the app is built or started.
const apiUrl = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // Sent with every response. HTTPS-only browsers ignore Strict-Transport-Security over plain HTTP.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
  // School pages live at /<slug>/...; links made before that (and by stored notifications) still work.
  async redirects() {
    return [{ source: "/schools/:school/:path*", destination: "/:school/:path*", permanent: false }];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/:path*` }];
  },
  // The largest request body forwarded to the API (10 MB when unset). Raise it together with the API's
  // IMPORT_MAX_BYTES if that goes near 10 MB: a larger body is cut off and the request fails.
  ...(process.env.WEB_MAX_BODY_SIZE && { experimental: { proxyClientMaxBodySize: process.env.WEB_MAX_BODY_SIZE as `${number}mb` } }),
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
