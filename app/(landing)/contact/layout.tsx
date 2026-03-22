import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Contact",
  description:
    "Contact Toh Zawa Sho for digital QR menu support, product questions, and restaurant onboarding guidance.",
  alternates: {
    canonical: "/contact",
  },
};

export default function ContactLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      {
        "@type": "Question",
        name: "How quickly can I set up my digital menu?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Most restaurants can set up their complete digital menu system within 30 minutes. Our intuitive dashboard makes it easy to add categories, items, and images."
        }
      },
      {
        "@type": "Question",
        name: "Do I need to reprint QR codes when I update my menu?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "No! That's the beauty of our system. Once you generate and print QR codes for your tables, they automatically reflect any menu changes you make. No reprinting ever needed."
        }
      },
      {
        "@type": "Question",
        name: "Can customers order through the digital menu?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Currently, our system focuses on menu display and management. Customers can view your beautiful digital menu with images and descriptions, but ordering happens through your existing process."
        }
      },
      {
        "@type": "Question",
        name: "What if my customers don't know how to scan QR codes?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "QR code scanning is built into most modern smartphones' camera apps. We also provide clear instructions on our QR code templates to guide customers through the process."
        }
      },
      {
        "@type": "Question",
        name: "Is there a limit to how many menu items I can add?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "No limits! Add as many categories and items as you need. Our system is designed to handle everything from small cafes to large restaurants with extensive menus."
        }
      }
    ]
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {children}
    </>
  );
}
