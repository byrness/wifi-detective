import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    // Keep the page's own Host header, because the server only accepts changes from its own address
    proxy: { "/api": { target: "http://127.0.0.1:4545", changeOrigin: false } },
  },
});
