import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for Docker / ECS / App Runner. Netlify packages the app itself.
  output: process.env.NETLIFY ? undefined : "standalone",
  serverExternalPackages: ["pg"],
  // Another site must not be able to show the approval page in a frame and trick you into clicking Allow.
  headers: async () => [
    {
      source: "/connect",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "same-origin" },
      ],
    },
  ],
};

export default nextConfig;
