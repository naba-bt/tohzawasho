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

const link =
  "inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white lg:min-h-8";

export function SiteFooter() {
  return (
    <footer className="bg-copper-950 text-copper-100">
      <div className="mx-auto max-w-[1320px] px-5 pb-10 sm:px-8">
        <div className="grid gap-10 border-t border-copper-800 pt-12 sm:grid-cols-2 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <Image src="/brand/tzs-logo-dark.png" alt="Toh Zawa Sho" width={190} height={215} className="h-auto w-16" />
            <p className="mt-5 max-w-[30ch] text-pretty text-sm leading-relaxed">
              QR menus and table ordering for restaurants in Bhutan, made by NabaTech in Thimphu.
            </p>
          </div>
          <nav aria-label="Footer" className="text-sm lg:col-span-3">
            <ul className="grid grid-cols-2 gap-x-6 lg:grid-cols-1">
              <li><Link className={link} href="/#pricing">Pricing</Link></li>
              <li><Link className={link} href="/restaurants">For restaurants</Link></li>
              <li><Link className={link} href="/about">About</Link></li>
              <li><Link className={link} href="/contact">Contact</Link></li>
              <li><Link className={link} href="/signup">Register</Link></li>
              <li><Link className={link} href="/login">Sign in</Link></li>
            </ul>
          </nav>
          <address className="text-sm not-italic lg:col-span-4">
            <a className={link} href="tel:+97517991226">+975 17991226</a>
            <br />
            <a className={link} href="mailto:info@naba-tech.com">info@naba-tech.com</a>
            <p className="mt-2 max-w-[34ch] leading-relaxed">Innovate Bhutan, Nazhoen Pelri, YDF Complex, Thimphu</p>
          </address>
        </div>

        <details className="group mt-12 border-t border-copper-800 pt-4 text-sm">
          <summary className={`${link} cursor-pointer list-none`}>Photo credits</summary>
          <p className="mb-3 mt-1 max-w-[65ch] leading-relaxed">
            The screens on this page come from the app with a made-up restaurant and sample sales. The dish photos in them are
            from Wikimedia Commons, cropped to fit:
          </p>
          <ul className="space-y-2 leading-relaxed">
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
        </details>
      </div>
    </footer>
  );
}
