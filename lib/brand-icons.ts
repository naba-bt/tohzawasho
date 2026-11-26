import type { Metadata } from "next";

type IconList = Extract<NonNullable<Metadata["icons"]>, unknown[]>;

// The browser tab icon follows the browser's theme: the logo with white letters on a dark tab and black letters
// on a light one, both with no background. A page that sets its own `icons` metadata replaces the site's, so
// every layout that does (the owner dashboard, for its Home Screen icon) must include these too.
export const tabIcons: IconList = [
  { url: "/favicon-light.png", type: "image/png", sizes: "256x256", media: "(prefers-color-scheme: light)" },
  { url: "/favicon-dark.png", type: "image/png", sizes: "256x256", media: "(prefers-color-scheme: dark)" },
];
