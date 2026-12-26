import { resolve } from "node:path";
import { defineConfig } from "vite";

// The UI lives in ui/ (two pages: the main app and the in-game overlay), the
// shared data code in src/. Tauri loads dist/ in the release build and the
// dev server (port 1420) during `npm run app`.
export default defineConfig({
  root: "ui",
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "ui/index.html"),
        overlay: resolve(__dirname, "ui/overlay.html"),
      },
    },
  },
});
