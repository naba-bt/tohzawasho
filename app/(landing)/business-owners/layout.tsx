import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Business Owners",
  description:
    "Built for business owners who want a scalable digital QR menu platform with fast updates and professional presentation.",
  alternates: {
    canonical: "/business-owners",
  },
};

export default function BusinessOwnersLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
