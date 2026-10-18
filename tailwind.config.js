/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        surface: {
          950: "#090A0F",
          900: "#0F1117",
          850: "#141720",
          800: "#191D28",
          700: "#232838",
          600: "#2F364A"
        },
        accent: {
          DEFAULT: "#3B82F6",
          hover: "#2563EB",
          subtle: "rgba(59, 130, 246, 0.12)"
        },
        record: {
          DEFAULT: "#EF4444",
          hover: "#DC2626",
          subtle: "rgba(239, 68, 68, 0.14)"
        }
      },
      fontFamily: {
        sans: ['"Segoe UI Variable Text"', '"Segoe UI"', 'Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"Cascadia Code"', '"JetBrains Mono"', 'Consolas', 'monospace']
      }
    },
  },
  plugins: [],
}
