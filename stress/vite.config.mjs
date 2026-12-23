import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const dir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: dir,
  base: "./",
  build: {
    outDir: resolve(dir, "dist"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      input: {
        conversation: resolve(dir, "conversation.html"),
        devmode: resolve(dir, "devmode.html"),
        compact: resolve(dir, "compact.html"),
      },
    },
  },
});
