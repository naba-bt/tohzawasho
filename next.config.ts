import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
  // The release (git SHA) a build belongs to; set by the deploy build, unset locally. With it a page from an older
  // release is told to reload on its next navigation. The Server Action ids stay the same across releases only
  // because the build also pins NEXT_SERVER_ACTIONS_ENCRYPTION_KEY (see the Dockerfile).
  deploymentId: process.env.NEXT_DEPLOYMENT_ID,
  // Loaded from node_modules at run time, not bundled: it is the exact module the tests run, and the standalone
  // output copies it (and what it needs) into the image. Used only by the push sender (lib/push/service.ts).
  serverExternalPackages: ["web-push"],
  async headers() {
    return [
      {
        // The staff service worker lives in /staff/ but controls /owner-dashboard/ (plan 10). The browser only
        // allows a wider scope than the file's folder when the server says so. It is never cached, so a new
        // version reaches phones at the next visit.
        source: "/staff/sw.js",
        headers: [
          { key: "Service-Worker-Allowed", value: "/owner-dashboard/" },
          { key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" },
          { key: "Content-Type", value: "text/javascript; charset=utf-8" },
        ],
      },
    ];
  },
  // Lets a phone on the same network load the dev server: a comma-separated list in DEV_ORIGINS (in .env.local, never
  // committed), e.g. DEV_ORIGINS=192.168.1.20,*.trycloudflare.com. Unset, nothing extra is allowed.
  ...(process.env.DEV_ORIGINS ? { allowedDevOrigins: process.env.DEV_ORIGINS.split(",").map((o) => o.trim()) } : {}),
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
