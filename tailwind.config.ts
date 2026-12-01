import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";
import defaultTheme from "tailwindcss/defaultTheme";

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
        // The app's text face. Poppins is loaded in app/layout.tsx; this makes it the default.
        sans: ["var(--font-poppins)", ...defaultTheme.fontFamily.sans],
        poppins: ["var(--font-poppins)"],
        // Customer menu only (app/t/layout.tsx); falls back to Poppins elsewhere.
        menu: ["var(--font-menu, var(--font-poppins))", "system-ui", "sans-serif"],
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
        // What a table or a request is doing. Used for state only, always beside a word, never as decoration.
        // soft = a tinted fill, ink = text on that fill (6.4:1 or better), dot = a small marker (4.5:1 or better on
        // white; idle's dot is decorative and always has a word beside it), strong = a button fill with white text.
        // Preparing stays the brand copper (copper-100 with copper-900 text).
        status: {
          ready: { soft: "#E6F0E4", ink: "#2E5E37", dot: "#3F7A49", strong: "#2F6B3A" },
          pay: { soft: "#DDEFF0", ink: "#1F5C63", dot: "#2A7F8A", strong: "#27707A" },
          late: { soft: "#F8E1DC", ink: "#8F3023", dot: "#C4503D", strong: "#A8402E" },
          idle: { soft: "#EEF0F1", ink: "#4B5558", dot: "#9AA3A6", strong: "#5B666A" },
        },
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
  plugins: [animate],
} satisfies Config;
