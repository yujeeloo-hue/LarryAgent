import { createHash } from "node:crypto";
import { access, readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { McpTransport } from "../toolsConfig/types.js";
import { parseJsonc, resolveSafeSubpath } from "./jsonc.js";
import {
  isPluginActivationMode,
  isPluginPermission,
  type LarryPluginExtension,
  type PluginActivationMode,
  type PluginBrowserInjectionConfig,
  type PluginBrowserInjectionRunAt,
  type PluginBrowserInjectionWorld,
  type PluginBundledAsset,
  type PluginCocoExtensionConfig,
  type PluginDockIconConfig,
  type PluginDockIconData,
  type PluginManifest,
  type PluginPermission,
  type PluginThemedAssetPath,
  type PluginThemedDataUri,
  type PluginWindowConfig,
} from "./types.js";

const MAX_LOGO_BYTES = 512 * 1024;
const DOCK_GLASS_DARK_INK = "#ffffff";
const DOCK_GLASS_LIGHT_INK = "#1c2430";
const SVG_CURRENT_COLOR_RE = /(["':\s])currentColor\b/gi;
const DOCK_ICON_GLASS_DARK_CONVENTION = [
  "assets/dock-icon-glass-dark.svg",
  "assets/dock-icon-glass-dark.png",
  "assets/dock-icon-glass-dark.webp",
  "assets/dock-icon-glass.svg",
  "assets/dock-icon-glass.png",
  "assets/dock-icon-glass.webp",
] as const;
const DOCK_ICON_GLASS_LIGHT_CONVENTION = [
  "assets/dock-icon-glass-light.svg",
  "assets/dock-icon-glass-light.png",
  "assets/dock-icon-glass-light.webp",
  "assets/dock-icon-glass.svg",
  "assets/dock-icon-glass.png",
  "assets/dock-icon-glass.webp",
] as const;
const DOCK_ICON_COLOR_DARK_CONVENTION = [
  "assets/dock-icon-color-dark.svg",
  "assets/dock-icon-color-dark.png",
  "assets/dock-icon-color-dark.webp",
  "assets/dock-icon-color.svg",
  "assets/dock-icon-color.png",
  "assets/dock-icon-color.webp",
  "assets/dock-icon.svg",
  "assets/dock-icon.png",
  "assets/dock-icon.webp",
] as const;
const DOCK_ICON_COLOR_LIGHT_CONVENTION = [
  "assets/dock-icon-color-light.svg",
  "assets/dock-icon-color-light.png",
  "assets/dock-icon-color-light.webp",
  "assets/dock-icon-color.svg",
  "assets/dock-icon-color.png",
  "assets/dock-icon-color.webp",
  "assets/dock-icon.svg",
  "assets/dock-icon.png",
  "assets/dock-icon.webp",
] as const;
const MAX_BROWSER_INJECTION_SCRIPT_BYTES = 256 * 1024;
const MAX_BROWSER_INJECTIONS = 16;
const BROWSER_INJECTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_ACTIVATION_URL_LENGTH = 512;
const ACTIVATION_URL_SCHEME_RE = /^(\*|https?):\/\//i;
const ENV_PLACEHOLDER_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g;
const BUILTIN_ENV_VARS = new Set(["PLUGIN_ROOT", "PLUGIN_DATA"]);

function matchGlob(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === text[t]) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      starIdx = p;
      matchIdx = t;
      p += 1;
    } else if (starIdx !== -1) {
      p = starIdx + 1;
      matchIdx += 1;
      t = matchIdx;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

function splitActivationUrlPattern(pattern: string): {
  scheme: "*" | "http:" | "https:";
  hostPattern: string;
  pathPattern: string;
} | null {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > MAX_ACTIVATION_URL_LENGTH || /\s/.test(trimmed)) {
    return null;
  }
  const schemeMatch = ACTIVATION_URL_SCHEME_RE.exec(trimmed);
  if (!schemeMatch) return null;
  const rawScheme = schemeMatch[1]!.toLowerCase();
  const scheme: "*" | "http:" | "https:" =
    rawScheme === "*" ? "*" : rawScheme === "http" ? "http:" : "https:";
  const rest = trimmed.slice(schemeMatch[0].length);
  if (!rest) return null;
  const sepIdx = rest.search(/[/?#]/);
  const hostPattern = (sepIdx === -1 ? rest : rest.slice(0, sepIdx)).toLowerCase();
  if (!hostPattern) return null;
  const rawPath = sepIdx === -1 ? "/" : rest.slice(sepIdx);
  const pathPattern = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  return { scheme, hostPattern, pathPattern };
}

export function isValidActivationUrlPattern(pattern: unknown): pattern is string {
  return typeof pattern === "string" && splitActivationUrlPattern(pattern) !== null;
}

export function matchesActivationUrl(pattern: string, rawUrl: string): boolean {
  const parsedPattern = splitActivationUrlPattern(pattern);
  if (!parsedPattern) return false;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return false;
  }
  if (!parsedUrl.hostname) return false;
  if (parsedPattern.scheme !== "*" && parsedUrl.protocol !== parsedPattern.scheme) {
    return false;
  }

  const urlHost = parsedUrl.host.toLowerCase();
  const { hostPattern } = parsedPattern;
  if (hostPattern !== "*") {
    const bareSuffix = hostPattern.startsWith("*.") ? hostPattern.slice(2) : null;
    const hostMatched =
      matchGlob(hostPattern, urlHost) ||
      (bareSuffix !== null && bareSuffix.length > 0 && urlHost === bareSuffix);
    if (!hostMatched) return false;
  }

  const urlPath = `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`;
  return matchGlob(parsedPattern.pathPattern, urlPath);
}

export type PluginMcpServerTemplate = {
  key: string;
  transport: McpTransport;
};

export type LoadedPluginBrowserInjection = {
  id: string;
  matches: string[];
  script: string;
  runAt: PluginBrowserInjectionRunAt;
  world: PluginBrowserInjectionWorld;
  code: string;
  sha256: string;
};

export type LoadedPluginBundle = {
  rootDir: string;
  manifest: PluginManifest;
  extension: LarryPluginExtension;
  mcpServers: PluginMcpServerTemplate[];
  hasHooksJson: boolean;
  hooksRawText: string | null;
  browserInjections: LoadedPluginBrowserInjection[];
  bundleHash: string;
  requiredSecrets: string[];
  assets: PluginBundledAsset[];
  logoDataUri?: string;
  dockIcon?: PluginDockIconData;
  cspOrigins: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readOptionalText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function parsePluginManifest(raw: unknown): PluginManifest {
  if (!isRecord(raw)) {
    throw new Error("plugin.json must be a JSON object");
  }
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  if (!description) {
    throw new Error("plugin.json is missing required field: description");
  }
  const manifest: PluginManifest = { description };
  if (typeof raw.name === "string" && raw.name.trim()) {
    manifest.name = raw.name.trim();
  }
  if (typeof raw.displayName === "string" && raw.displayName.trim()) {
    manifest.displayName = raw.displayName.trim();
  }
  if (typeof raw.version === "string" && raw.version.trim()) {
    manifest.version = raw.version.trim();
  }
  if (typeof raw.author === "string" && raw.author.trim()) {
    manifest.author = raw.author.trim();
  } else if (isRecord(raw.author) && typeof raw.author.name === "string" && raw.author.name.trim()) {
    manifest.author = {
      name: raw.author.name.trim(),
      ...(typeof raw.author.url === "string" && raw.author.url.trim()
        ? { url: raw.author.url.trim() }
        : {}),
    };
  }
  if (typeof raw.homepage === "string" && raw.homepage.trim()) {
    manifest.homepage = raw.homepage.trim();
  }
  if (typeof raw.repository === "string" && raw.repository.trim()) {
    manifest.repository = raw.repository.trim();
  } else if (
    isRecord(raw.repository) &&
    raw.repository.type === "git" &&
    typeof raw.repository.url === "string" &&
    raw.repository.url.trim()
  ) {
    manifest.repository = { type: "git", url: raw.repository.url.trim() };
  }
  if (typeof raw.logo === "string" && raw.logo.trim()) {
    manifest.logo = raw.logo.trim();
  }
  if (Array.isArray(raw.suggestedPrompts)) {
    const prompts = raw.suggestedPrompts
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim())
      .slice(0, 3);
    if (prompts.length > 0) manifest.suggestedPrompts = prompts;
  }
  if (typeof raw.disabled === "boolean") {
    manifest.disabled = raw.disabled;
  }
  return manifest;
}

function parseThemedAssetPath(raw: unknown): PluginThemedAssetPath | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || undefined;
  }
  if (!isRecord(raw)) return undefined;
  const dark =
    typeof raw.dark === "string" && raw.dark.trim() ? raw.dark.trim() : undefined;
  const light =
    typeof raw.light === "string" && raw.light.trim() ? raw.light.trim() : undefined;
  if (!dark && !light) return undefined;
  return {
    ...(dark ? { dark } : {}),
    ...(light ? { light } : {}),
  };
}

function parseDockIconConfig(raw: unknown): PluginDockIconConfig | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || undefined;
  }
  if (!isRecord(raw)) return undefined;
  const glass = parseThemedAssetPath(raw.glass);
  const color = parseThemedAssetPath(raw.color);
  if (!glass && !color) return undefined;
  return {
    ...(glass ? { glass } : {}),
    ...(color ? { color } : {}),
  };
}

export function parseLarryPluginExtension(raw: unknown): LarryPluginExtension {
  if (!isRecord(raw)) return {};
  const ext: LarryPluginExtension = {};
  if (isPluginActivationMode(raw.activation)) {
    ext.activation = raw.activation;
  }
  if (Array.isArray(raw.permissions)) {
    const perms: PluginPermission[] = [];
    for (const item of raw.permissions) {
      if (isPluginPermission(item) && !perms.includes(item)) {
        perms.push(item);
      }
    }
    if (perms.length > 0) ext.permissions = perms;
  }
  if (Array.isArray(raw.events)) {
    const events = raw.events
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    if (events.length > 0) ext.events = [...new Set(events)];
  }
  if (Array.isArray(raw.activationUrls)) {
    const urls = raw.activationUrls
      .filter((v): v is string => isValidActivationUrlPattern(v))
      .map((v) => v.trim());
    if (urls.length > 0) ext.activationUrls = [...new Set(urls)];
  }
  if (Array.isArray(raw.secrets)) {
    const secrets = raw.secrets
      .filter(
        (v): v is string =>
          typeof v === "string" && /^[A-Z_][A-Z0-9_]*$/.test(v.trim()),
      )
      .map((v) => v.trim())
      .filter((v) => !BUILTIN_ENV_VARS.has(v));
    if (secrets.length > 0) ext.secrets = [...new Set(secrets)];
  }
  const dockIcon = parseDockIconConfig(raw.dockIcon);
  if (dockIcon) ext.dockIcon = dockIcon;
  if (Array.isArray(raw.windows)) {
    const windows: PluginWindowConfig[] = [];
    for (const item of raw.windows) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const entry = typeof item.entry === "string" ? item.entry.trim() : "";
      if (!id || !title || !entry) continue;
      windows.push({
        id,
        title,
        entry,
        ...(typeof item.width === "number" && Number.isFinite(item.width) && item.width > 120
          ? { width: Math.round(item.width) }
          : {}),
        ...(typeof item.height === "number" && Number.isFinite(item.height) && item.height > 120
          ? { height: Math.round(item.height) }
          : {}),
      });
    }
    if (windows.length > 0) ext.windows = windows;
  }
  if (Array.isArray(raw.browserInjections)) {
    const injections: PluginBrowserInjectionConfig[] = [];
    const seenIds = new Set<string>();
    for (const item of raw.browserInjections) {
      if (injections.length >= MAX_BROWSER_INJECTIONS) break;
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id || !BROWSER_INJECTION_ID_RE.test(id) || seenIds.has(id)) continue;
      const script = typeof item.script === "string" ? item.script.trim() : "";
      if (!script) continue;
      const matches = Array.isArray(item.matches)
        ? [
            ...new Set(
              item.matches
                .filter((m): m is string => isValidActivationUrlPattern(m))
                .map((m) => m.trim()),
            ),
          ]
        : [];
      if (matches.length === 0) continue;
      const runAt: PluginBrowserInjectionRunAt | undefined =
        item.runAt === "document_end" || item.runAt === "document_idle"
          ? item.runAt
          : undefined;
      const world: PluginBrowserInjectionWorld | undefined =
        item.world === "main" || item.world === "isolated"
          ? item.world
          : undefined;
      seenIds.add(id);
      injections.push({
        id,
        matches,
        script,
        ...(runAt ? { runAt } : {}),
        ...(world ? { world } : {}),
      });
    }
    if (injections.length > 0) ext.browserInjections = injections;
  }
  if (isRecord(raw.coco)) {
    const coco: PluginCocoExtensionConfig = {};
    if (typeof raw.coco.description === "string" && raw.coco.description.trim()) {
      coco.description = raw.coco.description.trim().slice(0, 500);
    }
    if (typeof raw.coco.replyTool === "string" && raw.coco.replyTool.trim()) {
      coco.replyTool = raw.coco.replyTool.trim().slice(0, 128);
    }
    if (typeof raw.coco.serverKey === "string" && raw.coco.serverKey.trim()) {
      coco.serverKey = raw.coco.serverKey.trim().slice(0, 128);
    }
    if (Array.isArray(raw.coco.contextTools)) {
      const tools = [
        ...new Set(
          raw.coco.contextTools
            .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
            .map((t) => t.trim().slice(0, 128)),
        ),
      ].slice(0, 32);
      if (tools.length > 0) coco.contextTools = tools;
    }
    if (Object.keys(coco).length > 0) {
      ext.coco = coco;
    }
  }
  return ext;
}

function collectPlaceholdersFromString(text: string, out: Set<string>): void {
  ENV_PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ENV_PLACEHOLDER_RE.exec(text)) !== null) {
    const name = match[1];
    if (name && !BUILTIN_ENV_VARS.has(name)) {
      out.add(name);
    }
  }
}

function collectPlaceholdersFromValue(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    collectPlaceholdersFromString(value, out);
  } else if (Array.isArray(value)) {
    for (const item of value) collectPlaceholdersFromValue(item, out);
  } else if (isRecord(value)) {
    for (const v of Object.values(value)) collectPlaceholdersFromValue(v, out);
  }
}

export function parsePluginMcpConfig(raw: unknown): {
  servers: PluginMcpServerTemplate[];
  secretVars: string[];
} {
  if (!isRecord(raw)) return { servers: [], secretVars: [] };
  const mapSource = isRecord(raw.mcpServers) ? raw.mcpServers : raw;
  const servers: PluginMcpServerTemplate[] = [];
  const secrets = new Set<string>();

  for (const [key, def] of Object.entries(mapSource)) {
    if (!isRecord(def)) continue;
    collectPlaceholdersFromValue(def, secrets);

    if (typeof def.command === "string" && def.command.trim()) {
      const args = Array.isArray(def.args)
        ? def.args.filter((v): v is string => typeof v === "string")
        : [];
      const env: Record<string, string> = {};
      if (isRecord(def.env)) {
        for (const [ek, ev] of Object.entries(def.env)) {
          if (typeof ev === "string") env[ek] = ev;
        }
      }
      servers.push({
        key,
        transport: {
          type: "stdio",
          command: def.command.trim(),
          args,
          ...(Object.keys(env).length > 0 ? { env } : {}),
        },
      });
    } else if (typeof def.url === "string" && def.url.trim()) {
      const headers: Record<string, string> = {};
      if (isRecord(def.headers)) {
        for (const [hk, hv] of Object.entries(def.headers)) {
          if (typeof hv === "string") headers[hk] = hv;
        }
      }
      servers.push({
        key,
        transport: {
          type: "http",
          url: def.url.trim(),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        },
      });
    }
  }

  return { servers, secretVars: [...secrets].sort() };
}

export function expandPluginString(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(ENV_PLACEHOLDER_RE, (full, key: string) => {
    return Object.hasOwn(vars, key) ? vars[key]! : full;
  });
}

export function expandPluginTransport(
  transport: McpTransport,
  vars: Record<string, string>,
  extraEnv?: Record<string, string>,
): McpTransport {
  if (transport.type === "stdio") {
    const expandedEnv: Record<string, string> = {
      ...(extraEnv ?? {}),
    };
    if (transport.env) {
      for (const [k, v] of Object.entries(transport.env)) {
        expandedEnv[k] = expandPluginString(v, vars);
      }
    }
    return {
      type: "stdio",
      command: expandPluginString(transport.command, vars),
      args: (transport.args ?? []).map((a) => expandPluginString(a, vars)),
      ...(Object.keys(expandedEnv).length > 0 ? { env: expandedEnv } : {}),
    };
  }
  const headers: Record<string, string> = {};
  if (transport.headers) {
    for (const [k, v] of Object.entries(transport.headers)) {
      headers[k] = expandPluginString(v, vars);
    }
  }
  return {
    type: "http",
    url: expandPluginString(transport.url, vars),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

export function computeBundleHash(files: {
  pluginJson: string;
  laPluginJson: string | null;
  mcpConfigJson: string | null;
  hooksJson: string | null;
  browserInjections?: ReadonlyArray<{ id: string; script: string; code: string }>;
}): string {
  const hash = createHash("sha256");
  const parts: Array<[string, string | null]> = [
    ["plugin.json", files.pluginJson],
    ["la-plugin.json", files.laPluginJson],
    ["mcp_config.json", files.mcpConfigJson],
    ["hooks.json", files.hooksJson],
  ];
  for (const [name, content] of parts) {
    hash.update(`---${name}---\n`);
    hash.update(content ?? "");
    hash.update("\n");
  }
  if (files.browserInjections && files.browserInjections.length > 0) {
    const sorted = [...files.browserInjections].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    for (const inj of sorted) {
      hash.update(`---browserInjection:${inj.id}:${inj.script}---\n`);
      hash.update(inj.code);
      hash.update("\n");
    }
  }
  return hash.digest("hex");
}

function mimeTypeForLogoExt(ext: string): string | null {
  switch (ext.toLowerCase()) {
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return null;
  }
}

function applySvgCurrentColor(svgText: string, inkHex?: string): string {
  if (!inkHex) return svgText;
  return svgText.replace(SVG_CURRENT_COLOR_RE, `$1${inkHex}`);
}

async function readImageFileAsDataUri(
  rootDir: string,
  rel: string,
  svgCurrentColor?: string,
): Promise<string | undefined> {
  const safePath = resolveSafeSubpath(rootDir, rel);
  if (!safePath) return undefined;
  const mime = mimeTypeForLogoExt(extname(safePath));
  if (!mime) return undefined;
  try {
    const buf = await readFile(safePath);
    if (buf.byteLength === 0 || buf.byteLength > MAX_LOGO_BYTES) return undefined;
    if (mime === "image/svg+xml") {
      const svgText = applySvgCurrentColor(buf.toString("utf8").trim(), svgCurrentColor);
      return `data:image/svg+xml,${encodeURIComponent(svgText)}`;
    }
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return undefined;
  }
}

async function readFirstImageDataUri(
  rootDir: string,
  candidates: readonly string[],
  svgCurrentColor?: string,
): Promise<string | undefined> {
  for (const rel of candidates) {
    const uri = await readImageFileAsDataUri(rootDir, rel, svgCurrentColor);
    if (uri) return uri;
  }
  return undefined;
}

async function resolveLogoDataUri(
  rootDir: string,
  manifestLogo?: string,
): Promise<string | undefined> {
  const candidates = manifestLogo
    ? [manifestLogo]
    : ["assets/logo.svg", "assets/logo.png"];
  return readFirstImageDataUri(rootDir, candidates);
}

async function resolveThemedImagePair(
  rootDir: string,
  darkCandidates: readonly string[],
  lightCandidates: readonly string[],
): Promise<PluginThemedDataUri | undefined> {
  const dark = await readFirstImageDataUri(rootDir, darkCandidates, DOCK_GLASS_DARK_INK);
  const light = await readFirstImageDataUri(rootDir, lightCandidates, DOCK_GLASS_LIGHT_INK);
  if (!dark && !light) return undefined;
  return {
    dark: dark ?? light!,
    light: light ?? dark!,
  };
}

function themedPathCandidates(
  spec: PluginThemedAssetPath | undefined,
): { dark: string[]; light: string[] } {
  if (!spec) return { dark: [], light: [] };
  if (typeof spec === "string") {
    return { dark: [spec], light: [spec] };
  }
  return {
    dark: spec.dark ? [spec.dark] : [],
    light: spec.light ? [spec.light] : [],
  };
}

async function resolveDockIconData(
  rootDir: string,
  config?: PluginDockIconConfig,
): Promise<PluginDockIconData | undefined> {
  if (typeof config === "string") {
    const color = await resolveThemedImagePair(rootDir, [config], [config]);
    return color ? { color } : undefined;
  }

  let glassDarkCandidates: readonly string[];
  let glassLightCandidates: readonly string[];
  let colorDarkCandidates: readonly string[];
  let colorLightCandidates: readonly string[];

  if (config) {
    const glassSpec = themedPathCandidates(config.glass);
    const colorSpec = themedPathCandidates(config.color);
    glassDarkCandidates = glassSpec.dark;
    glassLightCandidates = glassSpec.light;
    colorDarkCandidates = colorSpec.dark;
    colorLightCandidates = colorSpec.light;
  } else {
    glassDarkCandidates = DOCK_ICON_GLASS_DARK_CONVENTION;
    glassLightCandidates = DOCK_ICON_GLASS_LIGHT_CONVENTION;
    colorDarkCandidates = DOCK_ICON_COLOR_DARK_CONVENTION;
    colorLightCandidates = DOCK_ICON_COLOR_LIGHT_CONVENTION;
  }

  const glass = await resolveThemedImagePair(
    rootDir,
    glassDarkCandidates,
    glassLightCandidates,
  );
  const color = await resolveThemedImagePair(
    rootDir,
    colorDarkCandidates,
    colorLightCandidates,
  );
  if (!glass && !color) return undefined;
  return {
    ...(glass ? { glass } : {}),
    ...(color ? { color } : {}),
  };
}

async function scanBundledAssets(rootDir: string): Promise<PluginBundledAsset[]> {
  const assets: PluginBundledAsset[] = [];

  // skills/<skill>/SKILL.md
  try {
    const entries = await readdir(join(rootDir, "skills"), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (await exists(join(rootDir, "skills", entry.name, "SKILL.md"))) {
        assets.push({
          kind: "skill",
          name: entry.name,
          relativePath: `skills/${entry.name}/SKILL.md`,
        });
      }
    }
  } catch {
    // no skills directory
  }

  // rules/*.md
  try {
    const entries = await readdir(join(rootDir, "rules"), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
      assets.push({
        kind: "rule",
        name: entry.name,
        relativePath: `rules/${entry.name}`,
      });
    }
  } catch {
    // no rules directory
  }

  // knowledge/<category>/*.md or knowledge/*.md
  try {
    const kRoot = join(rootDir, "knowledge");
    const entries = await readdir(kRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        assets.push({
          kind: "knowledge",
          name: entry.name,
          relativePath: `knowledge/${entry.name}`,
        });
      } else if (entry.isDirectory() && !entry.name.startsWith(".")) {
        const subEntries = await readdir(join(kRoot, entry.name), {
          withFileTypes: true,
        });
        for (const sub of subEntries) {
          if (
            sub.isFile() &&
            sub.name.toLowerCase().endsWith(".md") &&
            sub.name !== "_category.md"
          ) {
            assets.push({
              kind: "knowledge",
              name: `${entry.name}/${sub.name}`,
              relativePath: `knowledge/${entry.name}/${sub.name}`,
            });
          }
        }
      }
    }
  } catch {
    // no knowledge directory
  }

  // agents/<agent>.md
  try {
    const entries = await readdir(join(rootDir, "agents"), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
      assets.push({
        kind: "agent",
        name: basename(entry.name, extname(entry.name)),
        relativePath: `agents/${entry.name}`,
      });
    }
  } catch {
    // no agents directory
  }

  return assets;
}

export async function loadPluginBundle(
  rootDir: string,
): Promise<LoadedPluginBundle> {
  const pluginJsonRaw = await readOptionalText(join(rootDir, "plugin.json"));
  if (pluginJsonRaw === null) {
    throw new Error(`Missing plugin.json in ${rootDir}`);
  }
  const manifest = parsePluginManifest(parseJsonc(pluginJsonRaw));

  const laPluginRaw = await readOptionalText(join(rootDir, "la-plugin.json"));
  const extension =
    laPluginRaw !== null ? parseLarryPluginExtension(parseJsonc(laPluginRaw)) : {};

  const mcpRaw = await readOptionalText(join(rootDir, "mcp_config.json"));
  const { servers: mcpServers, secretVars: mcpSecretVars } =
    mcpRaw !== null
      ? parsePluginMcpConfig(parseJsonc(mcpRaw))
      : { servers: [], secretVars: [] };

  const hooksRawText = await readOptionalText(join(rootDir, "hooks.json"));

  const browserInjections: LoadedPluginBrowserInjection[] = [];
  for (const item of extension.browserInjections ?? []) {
    const safePath = resolveSafeSubpath(rootDir, item.script);
    if (!safePath) {
      throw new Error(
        `Unsafe browserInjection script path for "${item.id}": ${item.script}`,
      );
    }
    let buf: Buffer;
    try {
      buf = await readFile(safePath);
    } catch {
      throw new Error(
        `Missing browserInjection script for "${item.id}": ${item.script}`,
      );
    }
    if (buf.byteLength === 0) {
      throw new Error(
        `Empty browserInjection script for "${item.id}": ${item.script}`,
      );
    }
    if (buf.byteLength > MAX_BROWSER_INJECTION_SCRIPT_BYTES) {
      throw new Error(
        `browserInjection script "${item.id}" exceeds 256 KiB limit: ${item.script}`,
      );
    }
    browserInjections.push({
      id: item.id,
      matches: item.matches,
      script: item.script,
      runAt: item.runAt ?? "document_idle",
      world: item.world ?? "main",
      code: buf.toString("utf8"),
      sha256: createHash("sha256").update(buf).digest("hex"),
    });
  }

  const bundleHash = computeBundleHash({
    pluginJson: pluginJsonRaw,
    laPluginJson: laPluginRaw,
    mcpConfigJson: mcpRaw,
    hooksJson: hooksRawText,
    ...(browserInjections.length > 0 ? { browserInjections } : {}),
  });

  const requiredSecrets = [
    ...new Set([...(extension.secrets ?? []), ...mcpSecretVars]),
  ].sort();

  const assets = await scanBundledAssets(rootDir);
  const logoDataUri = await resolveLogoDataUri(rootDir, manifest.logo);
  const dockIcon = await resolveDockIconData(rootDir, extension.dockIcon);

  const cspOrigins = new Set<string>();
  for (const s of mcpServers) {
    if (s.transport.type === "http") {
      try {
        const u = new URL(s.transport.url);
        cspOrigins.add(u.origin);
      } catch {
        // placeholder URL, skip
      }
    }
  }

  return {
    rootDir,
    manifest,
    extension,
    mcpServers,
    hasHooksJson: hooksRawText !== null,
    hooksRawText,
    browserInjections,
    bundleHash,
    requiredSecrets,
    assets,
    ...(logoDataUri ? { logoDataUri } : {}),
    ...(dockIcon ? { dockIcon } : {}),
    cspOrigins: [...cspOrigins].sort(),
  };
}

export function resolveEffectiveActivation(
  bundle: LoadedPluginBundle,
  override?: PluginActivationMode,
): PluginActivationMode {
  return override ?? bundle.extension.activation ?? "on_demand";
}

export function formatBundleAuthor(author: PluginManifest["author"]): string | undefined {
  if (!author) return undefined;
  if (typeof author === "string") return author;
  return author.name;
}
