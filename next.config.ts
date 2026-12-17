import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  // Every page is per-user and dynamic; Cache Components / partial prefetching add
  // complexity without benefit here and are less proven on Cloudflare (OpenNext).
  cacheComponents: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  poweredByHeader: false,
  // One ID per release (the deploy's git commit). A screen left open from an older release then
  // reloads itself on the next tap instead of failing to open the page (version skew protection).
  deploymentId: process.env.GITHUB_SHA?.slice(0, 12) || undefined,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;

// Lets `next dev` read Cloudflare bindings / .dev.vars.
initOpenNextCloudflareForDev();
