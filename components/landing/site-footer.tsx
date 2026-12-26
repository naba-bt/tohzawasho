import { Mail, MapPin, Phone } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

// Dish photos seen inside the app screens. The licences ask for the maker, the licence and a link.
const PHOTOS = [
  {
    dish: "Ema Datshi",
    by: "ShashiBellamkonda, adapted by Thejinan",
    file: "Bhutanese_hemadatsi.jpg",
    licence: "CC BY 2.0",
    deed: "by/2.0",
  },
  { dish: "Kewa Datshi", by: "Rigzen Dema", file: "Kewa_Datshi.jpg", licence: "CC BY-SA 4.0", deed: "by-sa/4.0" },
  { dish: "Jasha Maru", by: "Matyáš Havel", file: "Cooking_jasha_maroo.JPG", licence: "CC BY-SA 3.0", deed: "by-sa/3.0" },
  {
    dish: "Pork Momo",
    by: "Tapas Kumar Halder",
    file: "Steamed_Momos_-_KOLKATA.jpg",
    licence: "CC BY-SA 4.0",
    deed: "by-sa/4.0",
  },
];

const COLUMNS = [
  {
    title: "Product",
    links: [
      { href: "/#how-it-works", label: "How it works" },
      { href: "/restaurants", label: "For restaurants" },
      { href: "/#pricing", label: "Pricing" },
      { href: "/#questions", label: "Questions" },
    ],
  },
  {
    title: "Get started",
    links: [
      { href: "/signup", label: "Register" },
      { href: "/login", label: "Sign in" },
      { href: "/#start", label: "How to start" },
      { href: "/restaurants#needs", label: "What you need" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/about#rules", label: "Our four rules" },
      { href: "/contact", label: "Contact" },
      { href: "/contact#visit", label: "Visit us" },
    ],
  },
];

const REACH = [
  { icon: Phone, href: "tel:+97517991226", label: "Call +975 17991226" },
  { icon: Mail, href: "mailto:info@naba-tech.com", label: "Write to info@naba-tech.com" },
  { icon: MapPin, href: "/contact#visit", label: "Where to find us" },
];

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

export function SiteFooter() {
  return (
    <footer className="text-serve">
      <div className="mx-auto max-w-[82.5rem] px-5 pb-6 pt-20 sm:px-8 lg:pt-28">
        <div className="grid grid-cols-2 gap-x-8 gap-y-12 sm:grid-cols-3 lg:grid-cols-[1.35fr_repeat(3,minmax(0,1fr))]">
          <div className="col-span-full lg:col-span-1">
            <Image src="/tzs-logo.png" alt="Toh Zawa Sho" width={190} height={215} className="h-14 w-auto" />
            <p className="mt-5 max-w-[34ch] text-balance leading-relaxed">
              QR menus and table ordering for restaurants, cafés, bars and bakeries.
            </p>
            <ul className="mt-6 flex gap-2.5">
              {REACH.map(({ icon: Icon, href, label }) => (
                <li key={href}>
                  <a
                    href={href}
                    aria-label={label}
                    title={label}
                    className={`grid size-11 place-items-center rounded-full bg-white text-serve shadow-[0_0_0_1px_rgb(31_26_23/0.07)] transition-colors duration-200 hover:bg-serve-strong hover:text-white ${FOCUS}`}
                  >
                    <Icon aria-hidden className="size-[1.125rem]" strokeWidth={1.75} />
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <nav aria-label="Footer" className="contents">
            {COLUMNS.map((column) => (
              <div key={column.title}>
                <h2 className="font-sans text-[0.9375rem] font-normal text-[#756b64]">{column.title}</h2>
                <ul className="mt-2">
                  {column.links.map((l) => (
                    <li key={l.href}>
                      <Link
                        className={`inline-flex min-h-11 items-center rounded-sm text-[1.0625rem] text-serve-strong underline-offset-4 hover:underline lg:min-h-[2.625rem] ${FOCUS}`}
                        href={l.href}
                      >
                        {l.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>

        {/* The name as wide as the page, fading out before the line. */}
        <div aria-hidden className="mt-16 select-none [container-type:inline-size] lg:mt-24">
          <p className="overflow-hidden whitespace-nowrap bg-gradient-to-b from-[#eccdb0] to-[#eccdb0]/0 to-[92%] bg-clip-text text-center font-heading text-[16.1cqw] font-medium leading-[0.92] tracking-[-0.05em] [word-spacing:0.06em] text-transparent">
            Toh Zawa Sho
          </p>
        </div>

        <details className="group mt-6 border-t border-serve-strong/10 pt-3 text-[0.9375rem] lg:mt-8">
          <summary className={`flex min-h-11 cursor-pointer list-none items-center justify-between gap-6 rounded-sm text-[#756b64] [&::-webkit-details-marker]:hidden ${FOCUS}`}>
            <span>
              © {new Date().getFullYear()} NabaTech.<span className="max-sm:hidden"> All rights reserved.</span>
            </span>
            <span className="whitespace-nowrap underline-offset-4 group-hover:underline">Photo credits</span>
          </summary>
          <div className="pb-4 pt-3 leading-relaxed">
            <p className="max-w-[65ch]">
              The screens on this site come from the app with a made-up restaurant and sample sales. The dish photos in them are
              from Wikimedia Commons, cropped to fit:
            </p>
            <ul className="mt-3 space-y-2">
              {PHOTOS.map((p) => (
                <li key={p.file}>
                  <a className="underline underline-offset-4" href={`https://commons.wikimedia.org/wiki/File:${p.file}`}>
                    {p.dish}
                  </a>{" "}
                  by {p.by},{" "}
                  <a className="underline underline-offset-4" href={`https://creativecommons.org/licenses/${p.deed}/`}>
                    {p.licence}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </details>
      </div>
    </footer>
  );
}
