import type { MetadataRoute } from "next";

const appUrl =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
  "http://localhost:3000";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/about", "/restaurants", "/business-owners", "/contact"],
        disallow: ["/owner-dashboard", "/super-admin-dashboard", "/login", "/signup", "/verify-otp", "/forgot-password", "/reset-password", "/information-setup", "/receipt", "/menu-preview"],
      },
    ],
    sitemap: `${appUrl}/sitemap.xml`,
  };
}
