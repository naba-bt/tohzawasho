import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "About",
  description:
    "What the name means, the rules we build the app by, and who makes it.",
  alternates: {
    canonical: "/about",
  },
};

export default function AboutLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
