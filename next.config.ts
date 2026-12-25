import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for Docker / ECS / App Runner. Netlify packages the app itself.
  output: process.env.NETLIFY ? undefined : "standalone",
  serverExternalPackages: ["pg"],
};

export default nextConfig;
