import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({ exclude: ["gpt-tokenizer"] }),
    ],
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          computerUseOverlay: resolve("src/preload/computerUseOverlay.ts"),
          browserOverlay: resolve("src/preload/browserOverlay.ts"),
          browserTab: resolve("src/preload/browserTab.ts"),
        },
      },
    },
  },
  renderer: {
    root: resolve("src/renderer"),
    build: {
      cssCodeSplit: false,
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          changes: resolve("src/renderer/changes.html"),
          directoryHistory: resolve("src/renderer/directory-history.html"),
          reader: resolve("src/renderer/reader.html"),
          notifyPopup: resolve("src/renderer/notify-popup.html"),
          usagePopup: resolve("src/renderer/usage-popup.html"),
        },
      },
    },
  },
});
