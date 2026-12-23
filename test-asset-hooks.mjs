import { createRequire, register } from "node:module";

// `import svg from "./x.svg?raw"` is a Vite import; the async loader hook hands back the file
// contents instead of trying to parse an unknown extension. It has to be an async loader:
// a synchronous registerHooks entry sits in front of tsx and breaks every TypeScript import.
register("./test-asset-loader.mjs", import.meta.url);

const ASSET_EXTENSIONS = [
  ".css",
  ".webp",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".avif",
  ".svg",
  ".ico",
  ".bmp",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
];

const require = createRequire(import.meta.url);
for (const extension of ASSET_EXTENSIONS) {
  require.extensions[extension] = (module, filename) => {
    module.exports = filename;
  };
}
