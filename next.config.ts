import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // One persistent Node.js server: `next start` (not serverless). SQLite and the
  // Node build of Transformers.js stay external to the server bundle.
  serverExternalPackages: ["better-sqlite3", "@huggingface/transformers", "onnxruntime-node"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
