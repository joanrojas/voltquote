import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#0b1220",
          900: "#111827",
          800: "#1f2937",
        },
        copper: {
          500: "#c2410c",
          600: "#9a3412",
          700: "#7c2d12",
        },
        steel: {
          50: "#f4f6f8",
          100: "#e8edf2",
          200: "#d5dee8",
          700: "#334155",
        },
      },
      fontFamily: {
        sans: ["var(--font-ibm-plex-sans)", "IBM Plex Sans", "Segoe UI", "sans-serif"],
        mono: ["var(--font-ibm-plex-mono)", "IBM Plex Mono", "ui-monospace", "monospace"],
      },
      height: {
        nav: "56px",
      },
      minHeight: {
        nav: "56px",
      },
      boxShadow: {
        panel: "0 1px 2px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.04)",
      },
    },
  },
  plugins: [],
};

export default config;
