import { link, lstat, open, readdir, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { findUprojects, type UprojectHit } from "../unreal/uproject.js";
import { discoverFiles } from "../unreal/workspace.js";
import { resolveUeEngineSourceRoot } from "../unreal/engineRoot.js";
import { maskCpp } from "../renderer/src/devmode/unrealNetScan.js";
import { isCppHeaderPath, isCppSourcePath } from "../renderer/src/devmode/cppHeaderOutline.js";
import { DEVMODE_PROJECT_FILE_EXTENSIONS, devModeFileExtensions, validDevModeFileName, validUnrealClassName, type DevModeFileProject, type DevModeFileResult, type UnrealClassParent, type UnrealClassParentsResult } from "../shared/devModeFiles.js";

function isUnder(child: string, root: string): boolean {
  const rel = relative(root, child);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export function owningUnrealProject(workspace: string, directory: string): UprojectHit | null {
  const hits = findUprojects(workspace).filter(hit => isUnder(directory, hit.projectRoot));
  return hits.sort((a, b) => b.projectRoot.length - a.projectRoot.length || a.uproject.localeCompare(b.uproject))[0] ?? null;
}

function isUnrealSourceDir(directory: string, projectRoot: string): boolean {
  const parts = relative(projectRoot, directory).split(sep).map(part => part.toLowerCase());
  return parts[0] === "source" || (parts[0] === "plugins" && parts.slice(2).includes("source"));
}

async function workspaceDirectory(root: unknown, directory: unknown, roots: readonly string[]): Promise<{ workspace: string; directory: string }> {
  if (typeof root !== "string" || typeof directory !== "string" || !isAbsolute(root) || !isAbsolute(directory)) {
    throw new Error("Expected absolute workspace and directory paths.");
  }
  const workspace = resolve(root);
  const target = resolve(directory);
  if (!roots.some(registered => resolve(registered) === workspace) || !isUnder(target, workspace)) {
    throw new Error("Path is outside the selected workspace.");
  }
  const [realRoot, realDirectory] = await Promise.all([realpath(workspace), realpath(target)]);
  if (!isUnder(realDirectory, realRoot) || !(await stat(realDirectory)).isDirectory()) {
    throw new Error("Target is not a writable workspace directory.");
  }
  return { workspace, directory: target };
}

const PROJECT_MARKERS: ReadonlyArray<readonly [DevModeFileProject, RegExp]> = [
  ["unreal", /\.uproject$|\.build\.cs$/i],
  ["web", /^(?:package\.json|deno\.jsonc?|tsconfig(?:\.[\w-]+)?\.json|(?:vite|next|nuxt|astro|svelte|webpack)\.config\.[\w.]+|index\.html)$/i],
  ["dotnet", /\.(?:cs|fs|vb)proj$|\.slnx?$/i],
  ["cpp", /^(?:CMakeLists\.txt|compile_commands\.json|meson\.build)$/i],
  ["python", /^(?:pyproject\.toml|requirements\.txt|setup\.py|Pipfile)$/i],
  ["rust", /^Cargo\.toml$/i],
  ["go", /^go\.mod$/i],
  ["swift", /^Package\.swift$/i],
  ["jvm", /^(?:pom\.xml|(?:settings|build)\.gradle(?:\.kts)?)$/i],
  ["lua", /^(?:\.luarc\.jsonc?|[^/]+\.rockspec)$/i],
];

export async function listDevModeFileExtensions(root: unknown, path: unknown, roots: readonly string[]): Promise<string[]> {
  const { workspace, directory } = await workspaceDirectory(root, path, roots);
  let inferredProject: DevModeFileProject | undefined;
  for (let current = directory; ; current = dirname(current)) {
    const entries = await readdir(current, { withFileTypes: true });
    const names = entries.filter(entry => entry.isFile()).map(entry => entry.name);
    const project = PROJECT_MARKERS.find(([, marker]) => names.some(name => marker.test(name)))?.[0];
    if (project) return devModeFileExtensions(project);
    if (!inferredProject) {
      const found = new Set(names.map(name => extname(name).toLowerCase()));
      inferredProject = PROJECT_MARKERS.find(([kind]) => kind !== "unreal" &&
        DEVMODE_PROJECT_FILE_EXTENSIONS[kind].some(extension => found.has(extension)))?.[0];
    }
    if (current === workspace) return devModeFileExtensions(inferredProject);
  }
}

type SourceModule = { root: string; name: string; rules: string };

async function moduleAt(root: string): Promise<SourceModule | null> {
  const rules = join(root, basename(root) + ".Build.cs");
  return (await stat(rules).catch(() => null))?.isFile() ? { root, name: basename(root), rules } : null;
}

async function targetModule(directory: string, project: UprojectHit): Promise<SourceModule> {
  for (let current = directory; isUnrealSourceDir(current, project.projectRoot); current = dirname(current)) {
    const module = await moduleAt(current);
    if (module) return module;
  }
  throw new Error("Select a directory inside an Unreal C++ module.");
}

function moduleDependencies(text: string, publicHeader: boolean): Set<string> {
  const dependencies = new Set<string>();
  const calls = /\b(Public|Private)DependencyModuleNames\s*\.\s*Add(?:Range)?\s*\([^;]*\)/g;
  for (const match of maskCpp(text).matchAll(calls)) {
    if (publicHeader && match[1] !== "Public") continue;
    for (const value of text.slice(match.index, match.index + match[0].length).matchAll(/"([A-Za-z_]\w*)"/g)) {
      dependencies.add(value[1]!);
    }
  }
  return dependencies;
}

function reflectedClasses(text: string, exported: boolean): string[] {
  if (!text.includes("UCLASS")) return [];
  const masked = maskCpp(text);
  const result: string[] = [];
  const macro = /\bUCLASS\s*\(/g;
  for (const match of masked.matchAll(macro)) {
    let end = match.index + match[0].length;
    let depth = 1;
    for (; end < masked.length && depth > 0; end++) {
      if (masked[end] === "(") depth++;
      else if (masked[end] === ")") depth--;
    }
    const specifiers = masked.slice(match.index, end);
    const decl = /^\s*class\s+(?:([A-Z_][A-Z0-9_]*_API)\s+)?([AU][A-Za-z_]\w*)\s*:\s*public\s+[AU][A-Za-z_]\w*\b[^;{}]*\{/.exec(masked.slice(end, end + 1600));
    if (decl && !/\b(?:Deprecated|Intrinsic)\b/i.test(specifiers) && !decl[2]!.includes("DEPRECATED_") &&
        (!exported || decl[1] || /\bMinimalAPI\b/.test(specifiers))) result.push(decl[2]!);
  }
  return result;
}

function includePath(module: SourceModule, header: string, directory: string): string {
  const local = relative(module.root, header);
  return (/^(Public|Classes)[\\/]/i.test(local) ? local.replace(/^[^\\/]+[\\/]/, "") : relative(directory, header))
    .replace(/\\/g, "/");
}

async function candidatesIn(module: SourceModule, target: SourceModule, directory: string, source: UnrealClassParent["source"]): Promise<UnrealClassParent[]> {
  const own = module.root === target.root;
  const roots = own ? [module.root] : [join(module.root, "Public"), join(module.root, "Classes")];
  const headers = (await Promise.all(roots.map(root => discoverFiles(root, isCppHeaderPath)))).flat();
  const parents: UnrealClassParent[] = [];
  for (let start = 0; start < headers.length; start += 32) {
    const found = await Promise.all(headers.slice(start, start + 32).map(async header => {
      const text = await readFile(header, "utf8").catch(() => "");
      return reflectedClasses(text, !own).map(name => ({ name, module: module.name, source, include: includePath(module, header, directory) }));
    }));
    parents.push(...found.flat());
  }
  return parents;
}

async function sourcesFor(project: UprojectHit, target: SourceModule, dependencies: Set<string>): Promise<Array<{ module: SourceModule; source: UnrealClassParent["source"] }>> {
  const engine = await resolveUeEngineSourceRoot(project.projectRoot, project.uproject);
  const locations = [
    { source: "project" as const, dirs: [join(project.projectRoot, "Source"), join(project.projectRoot, "Plugins")] },
    ...(engine ? [{ source: "engine" as const, dirs: [join(engine, "Source"), join(engine, "Plugins")] }] : []),
  ];
  const results = await Promise.all(locations.map(async ({ source, dirs }) => {
    const modules = await Promise.all(dirs.map(dir => discoverFiles(dir, file => file.endsWith(".Build.cs") && dependencies.has(file.slice(0, -9)))));
    return modules.flat().filter(rules => dirname(rules) !== target.root).map(rules => ({
      module: { rules, root: dirname(rules), name: basename(rules, ".Build.cs") }, source,
    }));
  }));
  return [{ module: target, source: "project" }, ...results.flat()];
}

async function listClassParents(project: UprojectHit, directory: string): Promise<UnrealClassParent[]> {
  const target = await targetModule(directory, project);
  const isPublic = /^(Public|Classes)(?:[\\/]|$)/i.test(relative(target.root, directory));
  const deps = moduleDependencies(await readFile(target.rules, "utf8"), isPublic);
  const sources = await sourcesFor(project, target, deps);
  const parents: UnrealClassParent[] = [];
  // UObject is declared by hand in Object.h and does not use the regular UCLASS declaration macro.
  if (deps.has("CoreUObject")) parents.push({ name: "UObject", module: "CoreUObject", source: "engine", include: "UObject/Object.h" });
  for (const { module, source } of sources) parents.push(...await candidatesIn(module, target, directory, source));
  const preferred = ["UObject", "AActor", "UActorComponent", "APawn", "ACharacter", "USceneComponent", "UDataAsset", "UGameInstanceSubsystem", "UUserWidget"];
  const rank = (name: string) => preferred.includes(name) ? preferred.indexOf(name) : preferred.length;
  const unique = new Map(parents.map(parent => [parent.name + "\0" + parent.module + "\0" + parent.include, parent]));
  return [...unique.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name) || a.module.localeCompare(b.module));
}

export async function unrealClassParents(root: unknown, path: unknown, roots: readonly string[]): Promise<UnrealClassParentsResult> {
  try {
    const { workspace, directory } = await workspaceDirectory(root, path, roots);
    const project = owningUnrealProject(workspace, directory);
    if (!project || !isUnrealSourceDir(directory, project.projectRoot)) throw new Error("Select an Unreal C++ source directory.");
    return { ok: true, parents: await listClassParents(project, directory) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function pickParent(value: unknown): UnrealClassParent {
  const candidate = value as Partial<UnrealClassParent> | null;
  if (!candidate || typeof candidate.name !== "string" || !/^[AU]\w+$/.test(candidate.name) ||
      typeof candidate.module !== "string" || !/^\w+$/.test(candidate.module) ||
      typeof candidate.include !== "string" || !/^[\w./+ -]+\.(?:h|hh|hpp|hxx)$/i.test(candidate.include) ||
      (candidate.source !== "engine" && candidate.source !== "project")) {
    throw new Error("Select a valid Unreal parent class.");
  }
  return candidate as UnrealClassParent;
}

async function createFiles(contents: ReadonlyArray<readonly [string, string]>): Promise<void> {
  const created: string[] = [];
  try {
    for (const [path, text] of contents) {
      const file = await open(path, "wx");
      created.push(path);
      try { await file.writeFile(text, "utf8"); }
      finally { await file.close(); }
    }
  } catch (error) {
    await Promise.all(created.map(path => unlink(path)));
    throw error;
  }
}

async function renameFile(oldPath: string, nextPath: string): Promise<void> {
  if (!(await lstat(oldPath)).isFile()) throw new Error("Only regular files can be renamed.");
  if (oldPath === nextPath) return;
  const from = basename(oldPath);
  const to = basename(nextPath);
  if (from.toLowerCase() === to.toLowerCase()) {
    const names = await readdir(dirname(oldPath));
    const next = await lstat(nextPath).catch(() => null);
    const prior = await lstat(oldPath);
    if (!names.includes(to) && names.includes(from) && next?.ino === prior.ino && next.dev === prior.dev) {
      await rename(oldPath, nextPath);
      return;
    }
  }
  // A same-directory link reserves the destination without replacing any file.
  await link(oldPath, nextPath);
  try { await unlink(oldPath); }
  catch (error) {
    await unlink(nextPath);
    throw error;
  }
}

export async function regenerateDevModeProjectFiles(
  root: unknown,
  path: unknown,
  roots: readonly string[],
  updateProjectFiles: (project: UprojectHit, workspace: string) => Promise<void>,
): Promise<string | null> {
  try {
    const { workspace, directory } = await workspaceDirectory(root, path, roots);
    const project = owningUnrealProject(workspace, directory);
    if (!project) throw new Error("The Unreal project could not be found.");
    await updateProjectFiles(project, workspace);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function mutateDevModeFiles(
  root: unknown,
  raw: unknown,
  roots: readonly string[],
  updateProjectFiles: (project: UprojectHit, workspace: string) => Promise<void>,
): Promise<DevModeFileResult> {
  try {
    if (!raw || typeof raw !== "object") throw new Error("Invalid file request.");
    const request = raw as Record<string, unknown>;
    const { kind, name } = request;
    if (typeof name !== "string" || !validDevModeFileName(name)) throw new Error("Enter a valid file name.");
    const oldPath = kind === "rename" && typeof request.path === "string" && isAbsolute(request.path) ? resolve(request.path) : null;
    const { workspace, directory } = await workspaceDirectory(root, oldPath ? dirname(oldPath) : request.directory, roots);
    const path = join(directory, name);
    const cpp = (file: string) => isCppHeaderPath(file) || isCppSourcePath(file);
    const addsCpp = kind === "unreal-class" || cpp(path);
    const project = addsCpp || (oldPath && cpp(oldPath)) ? owningUnrealProject(workspace, directory) : null;
    const module = project && addsCpp ? await targetModule(directory, project) : null;
    let paths = [path];
    if (kind === "unreal-class") {
      if (!validUnrealClassName(name)) throw new Error("Start with a letter and use only letters and numbers.");
      if (!module) throw new Error("Select an Unreal C++ source directory.");
      const parent = pickParent(request.parent);
      const className = parent.name[0] + name;
      paths = [path + ".h", path + ".cpp"];
      await createFiles([
        [paths[0]!, `#pragma once\n\n#include "${parent.include}"\n#include "${name}.generated.h"\n\nUCLASS()\nclass ${module.name.toUpperCase()}_API ${className} : public ${parent.name}\n{\n    GENERATED_BODY()\n};\n`],
        [paths[1]!, `#include "${name}.h"\n`],
      ]);
    } else if (kind === "file") {
      await createFiles([[path, ""]]);
    } else if (oldPath) {
      await renameFile(oldPath, path);
    } else {
      throw new Error("Invalid file request.");
    }
    if (project && oldPath !== path) {
      try { await updateProjectFiles(project, workspace); }
      catch (error) {
        return { ok: true, paths, projectFilesError: error instanceof Error ? error.message : String(error) };
      }
    }
    return { ok: true, paths };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") return { ok: false, message: "A file with that name already exists." };
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
