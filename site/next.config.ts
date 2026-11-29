import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const noStore = { key: "Cache-Control", value: "private, no-store" };

const config: NextConfig = {
  poweredByHeader: false,
  experimental: { authInterrupts: true },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      { source: "/c/:token", headers: [noStore] },
      { source: "/mc", headers: [noStore] },
    ];
  },
};

export default config;

initOpenNextCloudflareForDev();
