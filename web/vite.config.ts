import { fileViewerRenderers } from "@file-viewer/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), fileViewerRenderers({ preset: "standard", copyAssets: true })],
  resolve: {
    alias: { "@": new URL("./src", import.meta.url).pathname },
  },
  // Absolute base: deep links like /c/<id> must not resolve assets relative
  // to the current route.
  base: "/",
  build: {
    outDir: "dist",
  },
});
