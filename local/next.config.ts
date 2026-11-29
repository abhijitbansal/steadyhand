import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { SECURITY_HEADERS } from "./lib/security-headers";

const here = path.dirname(fileURLToPath(import.meta.url));

const config: NextConfig = {
  poweredByHeader: false,
  // The app renders no images, and the /_next/image optimiser route sits outside the page gate (proxy.ts excludes it).
  images: { unoptimized: true },
  // site/components/mc is shared with the hosted site; it lives outside this package.
  experimental: { externalDir: true },
  // The root must cover ../site so Turbopack may read the shared components.
  turbopack: { root: path.join(here, "..") },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          ...Object.entries(SECURITY_HEADERS).map(([key, value]) => ({ key, value })),
        ],
      },
    ];
  },
};

export default config;
