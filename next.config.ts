import type { NextConfig } from "next";
import { appHeaders } from "./lib/security-headers";

const nextConfig: NextConfig = {
  // Phase 17 L4a: the security headers every response carries (`lib/security-headers.ts`).
  async headers() {
    return appHeaders();
  },
};

export default nextConfig;
