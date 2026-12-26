import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

// The public website, published to GitHub Pages. It's plain HTML that shares the dashboard's stylesheet and fonts.
export default defineConfig({
  root: "site",
  base: "./", // it's served from /wifi-detective/, so every address has to be relative
  publicDir: "../client/public", // theme.js
  plugins: [tailwindcss()],
  build: { outDir: "../dist-site", emptyOutDir: true },
  server: { host: "127.0.0.1", port: 5174 },
});
