export type UnrealClassParent = {
  name: string;
  module: string;
  source: "engine" | "project";
  include: string;
};

export type DevModeFileRequest =
  | { kind: "file"; directory: string; name: string }
  | { kind: "unreal-class"; directory: string; name: string; parent: UnrealClassParent }
  | { kind: "rename"; path: string; name: string };

export type DevModeFileResult =
  | { ok: true; paths: string[]; projectFilesError?: string }
  | { ok: false; message: string };

export type UnrealClassParentsResult =
  | { ok: true; parents: UnrealClassParent[] }
  | { ok: false; message: string };

export function validDevModeFileName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && name === name.trim() &&
    !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !name.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

export function validUnrealClassName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9]{0,119}$/.test(name);
}

const COMMON_FILE_EXTENSIONS = [".txt", ".md", ".json", ".yaml", ".yml", ".toml", ".xml"];

export const DEVMODE_PROJECT_FILE_EXTENSIONS = {
  unreal: [".h", ".cpp", ".lua", ".cs", ".ini", ".usf", ".ush"],
  web: [".html", ".css", ".js", ".ts", ".jsx", ".tsx", ".scss", ".vue", ".svelte", ".mjs", ".cjs"],
  cpp: [".h", ".hpp", ".c", ".cpp", ".cc", ".inl", ".cmake"],
  dotnet: [".cs", ".fs", ".vb", ".cshtml", ".razor"],
  python: [".py", ".pyi"],
  rust: [".rs"],
  go: [".go"],
  swift: [".swift", ".m", ".mm", ".h"],
  jvm: [".java", ".kt", ".kts", ".gradle", ".properties"],
  lua: [".lua"],
} as const;

export type DevModeFileProject = keyof typeof DEVMODE_PROJECT_FILE_EXTENSIONS;

export function devModeFileExtensions(project?: DevModeFileProject): string[] {
  return [...(project ? DEVMODE_PROJECT_FILE_EXTENSIONS[project] : []), ...COMMON_FILE_EXTENSIONS];
}
