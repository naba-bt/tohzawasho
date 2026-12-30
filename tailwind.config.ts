import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";
import defaultTheme from "tailwindcss/defaultTheme";
import plugin from "tailwindcss/plugin";

export default {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        // The app's text face (Inter) and heading face (Plus Jakarta Sans); both are loaded in app/layout.tsx.
        sans: ["var(--font-ui)", ...defaultTheme.fontFamily.sans],
        heading: ["var(--font-heading)", ...defaultTheme.fontFamily.sans],
        // Customer menu only (app/t/layout.tsx); falls back to the app's text face elsewhere.
        menu: ["var(--font-menu, var(--font-ui))", "system-ui", "sans-serif"],
      },
      colors: {
        // Brand copper. #C78853 is for fills that carry no text (icons, chart bars, active markers):
        // white on it is 2.97:1. Anything carrying text uses strong or ink, the same hue darkened.
        primary: {
          DEFAULT: "#C78853",
          foreground: "#FFFFFF",
          strong: "#A26635", // button and chip fills with white text: 4.68:1
          ink: "#8B582D", // copper text on white or on a copper tint: 5.95:1
        },
        // Copper scale around the brand color (#C78853 = 500). Use 700+ for text and
        // button fills: 500 on white is 2.97:1, 700 is 4.68:1 (WCAG AA).
        copper: {
          50: "#FBF5EF",
          100: "#F3E4D6",
          200: "#E6CBB2",
          500: "#C78853",
          600: "#AD6E38",
          700: "#A26635",
          800: "#8B582D",
          900: "#5E3B1E",
          950: "#46290F", // pressed state on copper-900 fills
        },
        // Three quiet chip colours that sit beside the brand copper, for what a table is doing. Used only on small
        // chips, always beside a word: soft = the chip fill, ink = its text (6.5:1 or better), dot = its marker.
        // Preparing stays the brand copper (copper-100 with copper-900 text). Buttons stay copper.
        status: {
          ready: { soft: "#E8F1E6", ink: "#2E5E37", dot: "#3F7A49" }, // ready to serve
          pay: { soft: "#F6ECD2", ink: "#6B4A0E", dot: "#9A6A14" }, // all served, bill next
          idle: { soft: "#EEF0F1", ink: "#4B5558", dot: "#9AA3A6" }, // not started, served
          late: { soft: "#F7E3DE", ink: "#8E2F1E", dot: "#B8432C" }, // waited too long: a warm red, like the copper
        },
        // The kitchen and bar screens' "done" colour: a deep teal, which sits opposite the copper on the colour wheel, so a
        // button that finishes a dish looks different from one that starts it. White on DEFAULT is 6.2:1, on strong 9:1.
        serve: { DEFAULT: "#3A3330", strong: "#1F1A17", soft: "#EFEBE8" }, // espresso: finishing a dish (station screen)
        screen: "#FBFEF9",
        buttonText: "#FCFAF9",
        text: "#040403",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        border: "hsl(var(--border))",
        // shadcn's colour keys, read from the variables in globals.css. They were missing, so
        // utilities like text-muted-foreground, bg-muted and bg-destructive produced no CSS.
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
        popover: { DEFAULT: "hsl(var(--popover))", foreground: "hsl(var(--popover-foreground))" },
        secondary: { DEFAULT: "hsl(var(--secondary))", foreground: "hsl(var(--secondary-foreground))" },
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
      },
    },
  },
  plugins: [
    animate,
    // `coarse:` is a touch screen (a phone or tablet), whatever its width: tap targets stay 44px there. `:root &` makes
    // it beat a width rule such as `md:h-9` on the same element, wherever Tailwind puts the two in the CSS.
    // Two consequences of `:root &` (specificity 0,2,0):
    //  - a plain utility on the same element cannot override it on a touch screen (`h-9` loses to `coarse:h-11`), so
    //    a control that must be shorter there needs its own `coarse:` class;
    //  - do not stack it with `group-*` / `peer-*` variants: they compile to a selector that needs `:root` inside the
    //    group, which never matches. Use `coarse:` alone or with `hover:` / `focus-visible:`.
    plugin(({ addVariant }) => addVariant("coarse", "@media (pointer: coarse) { :root & }")),
    // The public pages. `side:` has room for words and picture side by side: a laptop, a flat iPad, and a phone held
    // sideways, which is wide but very low. `stacked:` is every other window (phones, and every iPad held upright),
    // `short:` only that sideways phone. Tailwind puts them before its own widths, so to beat `sm:` on the same element
    // write `sm:short:`. components/landing/landing.module.css has the same rules.
    plugin(({ addVariant }) => {
      addVariant("side", "@media (min-width: 1024px) and (min-aspect-ratio: 9/10), (min-width: 640px) and (max-height: 540px)");
      addVariant("stacked", "@media (max-width: 639.98px), (max-width: 1023.98px) and (min-height: 540.02px), not all and (min-aspect-ratio: 9/10)");
      addVariant("short", "@media (min-width: 640px) and (max-width: 1023.98px) and (max-height: 540px)");
    }),
  ],
} satisfies Config;
