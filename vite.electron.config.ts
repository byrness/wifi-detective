import { defineConfig } from "vite";

/** Compiles the Electron main process and the server it runs. npm packages stay external. */
export default defineConfig({
  build: {
    ssr: "electron/main.ts",
    outDir: "dist-electron",
    emptyOutDir: true,
    target: "node24",
    // One flat folder, so the server still finds the dashboard at ../dist
    rollupOptions: { external: ["electron"], output: { chunkFileNames: "[name].js" } },
  },
});
