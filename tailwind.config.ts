import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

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
        poppins: ["var(--font-poppins)"],
        // Customer menu only (app/t/layout.tsx); falls back to Poppins elsewhere.
        menu: ["var(--font-menu, var(--font-poppins))", "system-ui", "sans-serif"],
      },
      colors: {
        primary: "#C78853",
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
        },
        screen: "#FBFEF9",
        buttonText: "#FCFAF9",
        text: "#040403",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        border: "hsl(var(--border))",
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
