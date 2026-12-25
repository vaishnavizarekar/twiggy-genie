import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep server-only packages out of client bundles
  serverExternalPackages: ["mongodb"],
};

export default nextConfig;
