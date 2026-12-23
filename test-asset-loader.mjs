import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export async function load(url, context, nextLoad) {
  if (url.includes(".svg?raw")) {
    const markup = readFileSync(fileURLToPath(url.slice(0, url.indexOf("?raw"))), "utf8");
    return { format: "module", source: `export default ${JSON.stringify(markup)};`, shortCircuit: true };
  }
  if (isInertStyle(url)) {
    return { format: "module", source: "export default {};", shortCircuit: true };
  }
  const result = await nextLoad(url, context);
  if (result?.source != null) return result;
  if (!url.startsWith("file:") || !url.includes("/node_modules/")) return result;
  const format = formatFor(url, context);
  if (!format) return result;
  return { format, source: readFileSync(fileURLToPath(url)), shortCircuit: true };
}

function formatFor(url, context) {
  if (url.endsWith(".json")) return "json";
  if (url.endsWith(".cjs") || url.endsWith(".cts")) return "commonjs";
  if (url.endsWith(".mjs") || url.endsWith(".mts")) return "module";
  if (url.endsWith(".node")) return undefined;
  if (/\.(c|m)?[jt]sx?$/.test(url)) return context.format ?? packageType(dirname(fileURLToPath(url)));
  return undefined;
}

/**
 * Stylesheets are inert under node tests: every `.css` import (vendor themes
 * such as highlight.js as well as the renderer's own files) resolves to an
 * empty module instead of tripping `ERR_UNKNOWN_FILE_EXTENSION`.
 */
function isInertStyle(url) {
  return url.startsWith("file:") && new URL(url).pathname.endsWith(".css");
}

function packageType(directory) {
  let current = directory;
  for (;;) {
    const manifest = join(current, "package.json");
    if (existsSync(manifest)) {
      try {
        return JSON.parse(readFileSync(manifest, "utf8")).type === "module" ? "module" : "commonjs";
      } catch {
        return "commonjs";
      }
    }
    const parent = dirname(current);
    if (parent === current) return "commonjs";
    current = parent;
  }
}
