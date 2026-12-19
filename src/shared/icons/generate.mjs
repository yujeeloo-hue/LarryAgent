import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const directory = path.join(root, "src/shared/icons/svg");
const artwork = Object.fromEntries(readdirSync(directory).filter(n => n.endsWith(".svg")).sort()
  .map(name => [name.slice(0, -4), readFileSync(path.join(directory, name), "utf8").trim()]));
const aliases = { Back: "ChevronLeft", Warn: "TriangleAlert", Stop: "Square", Code2: "Code", CodeXml: "Code", History: "Clock", RotateCcwClock: "Clock", FolderFill: "Folder", FolderOpenFill: "FolderOpen", Loader: "LoaderCircle", KeyRound: "Key", Link2: "Link", FilePlus2: "FilePlus", NotebookPen: "FilePenLine", Box: "Package", BrainCircuit: "Brain", SlidersHorizontal: "Settings2", SquareStack: "Layers" };
const content = `import { originalIconArtwork, originalIconSvg } from "./originalIcons.js";\nexport const functionalIconArtwork = ${JSON.stringify(artwork, null, 2)} as const;\n\nexport type FunctionalIconName = keyof typeof functionalIconArtwork | keyof typeof originalIconArtwork | "Back" | "Warn" | "Stop" | "Code2" | "CodeXml" | "History" | "RotateCcwClock" | "FolderFill" | "FolderOpenFill" | "Loader" | "KeyRound" | "Link2" | "FilePlus2" | "NotebookPen" | "Box" | "BrainCircuit" | "SlidersHorizontal" | "SquareStack";\n\nconst canonicalAliases: Partial<Record<FunctionalIconName, FunctionalIconName>> = ${JSON.stringify(aliases, null, 2)};\n\nexport function functionalIconSvg(name: FunctionalIconName, size = 16): string {\n  const pixelSize = Number.isFinite(size) && size > 0 ? size : 16;\n  const canonical = canonicalAliases[name] ?? name;\n  const svg = functionalIconArtwork[canonical as keyof typeof functionalIconArtwork];\n  if (!svg) return originalIconSvg(name, pixelSize);\n  return svg.replace('width="24" height="24"', \`width="\${pixelSize}" height="\${pixelSize}" aria-hidden="true" focusable="false" data-functional-icon="\${canonical}"\`);\n}\n`;
writeFileSync(path.join(root, "src/shared/icons/functionalIcons.ts"), content);
const image = (name, color) => `url("data:image/svg+xml,${encodeURIComponent(artwork[name].replace('<svg ', `<svg color="${color}" `))}")`;
writeFileSync(path.join(root, "src/shared/icons/functional-icon-masks.css"), `:root {\n  --functional-copy-mask: ${image("Copy", "black")};\n  --functional-search-mask: ${image("Search", "black")};\n  --functional-chevron-image: ${image("ChevronDown", "#9a9a9a")};\n}\n:root[data-theme="light"] {\n  --functional-chevron-image: ${image("ChevronDown", "#536171")};\n}\n`);
const colorGroups = {
  navigation: ["agent-nav/active", ["new-task", "coco", "tools", "skills", "graphs"]],
  settings: ["setting-categories", ["appearance", "models", "composer", "agent", "dev-mode", "memory", "coco", "security", "remote", "update", "data"]],
  tools: ["tools-categories", ["fsm-graph", "mcp-servers", "filesystem", "search", "shell", "development", "interaction", "orchestration", "vision", "computer-use", "mcp", "skills", "knowledge", "memory"]],
};
const colorSourceOverrides = {
  "settings/coco": "agent-nav/active/coco.svg",
  "settings/security": "composer-menu/safe.svg",
  "tools/fsm-graph": "agent-nav/active/graphs.svg",
  "tools/skills": "agent-nav/active/skills.svg",
};
const uriCounts = new Map();
const rawColorArtwork = Object.entries(colorGroups).map(([group, [folder, names]]) => [
  group,
  names.map((name) => {
    const rel = colorSourceOverrides[`${group}/${name}`] ?? `${folder}/${name}.svg`;
    const uri = `data:image/svg+xml,${encodeURIComponent(readFileSync(path.join(root, "src/renderer/src/assets", rel), "utf8").trim())}`;
    uriCounts.set(uri, (uriCounts.get(uri) ?? 0) + 1);
    return [name, uri];
  }),
]);
const sharedConstNames = new Map();
const sharedDecls = [];
for (const [uri, count] of uriCounts) {
  if (count > 1) {
    const varName = `sharedColorIcon${sharedDecls.length}`;
    sharedConstNames.set(uri, varName);
    sharedDecls.push(`const ${varName} = ${JSON.stringify(uri)};`);
  }
}
const colorBody = rawColorArtwork
  .map(([group, entries]) => {
    const inner = entries
      .map(([name, uri]) => `    ${JSON.stringify(name)}: ${sharedConstNames.get(uri) ?? JSON.stringify(uri)}`)
      .join(",\n");
    return `  ${JSON.stringify(group)}: {\n${inner}\n  }`;
  })
  .join(",\n");
const colorPrefix = sharedDecls.length ? `${sharedDecls.join("\n")}\n\n` : "";
writeFileSync(path.join(root, "src/shared/icons/colorIcons.ts"), `${colorPrefix}export const colorIconSources = {\n${colorBody}\n} as const;\n`);
console.log(`Generated ${Object.keys(artwork).length} shared icon entries`);
