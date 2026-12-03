import { type Config } from "tailwindcss";

export default {
  // Touch devices fire :hover on tap and hold it until you tap elsewhere,
  // leaving buttons stuck in their hover state. Gates every hover: utility
  // behind (hover: hover).
  future: {
    hoverOnlyWhenSupported: true,
  },
  content: [
    "{routes,islands,components,utils}/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Soft Neo Toybrut Palette
        "paper": "#fffdf5",
        "peach": "#FFE5B4",
        "hot-pink": "#FF69B4",
        "terminal-green": "#00FF41",
        "amber": "#FFB000",
        "soft-black": "#1f1c18",
        "soft-purple": "#9370DB",
        "soft-blue": "#87CEEB",
        "soft-yellow": "#F9E79F",
        "soft-mint": "#98FB98",
      },
      fontFamily: {
        "mono": [
          "IBM Plex Mono",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "monospace",
        ],
        "sans": ["Inter", "-apple-system", "system-ui", "sans-serif"],
      },
      boxShadow: {
        "brutal": "4px 4px 0px 0px #1f1c18",
        "brutal-sm": "2px 2px 0px 0px #1f1c18",
        "brutal-lg": "6px 6px 0px 0px #1f1c18",
      },
    },
  },
  plugins: [],
} satisfies Config;
