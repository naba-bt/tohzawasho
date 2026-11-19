import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
  // Loaded from node_modules at run time, not bundled: it is the exact module the tests run, and the standalone
  // output copies it (and what it needs) into the image. Used only by the push sender (lib/push/service.ts).
  serverExternalPackages: ["web-push"],
  images: {
    // Resized images are cached for a week. Uploaded menu photos get a new file name
    // (timestamp) whenever they change, so a long TTL never serves a stale photo.
    minimumCacheTTL: 60 * 60 * 24 * 7,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "nvdgfznqtaqgdfeupdhz.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
      {
        protocol: "https",
        hostname: "nvdgfznqtaqgdfeupdhz.supabase.co",
        pathname: "/storage/v1/object/sign/**",
      },
      {
        protocol: "https",
        hostname: "**.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
      {
        protocol: "https",
        hostname: "**.supabase.co",
        pathname: "/storage/v1/object/sign/**",
      },
    ],
  },
};

export default nextConfig;
