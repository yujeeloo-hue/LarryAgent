#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const pkgPath = require.resolve("electron-builder/package.json", { paths: [root] });
const pkg = require(pkgPath);
const binRelative = typeof pkg.bin === "string" ? pkg.bin : pkg.bin["electron-builder"];
const cli = join(dirname(pkgPath), binRelative);

const shim = join(root, "scripts", "release", "electron-builder-loose-version.cjs");
// Node parses NODE_OPTIONS with its own shell-like tokenizer, which treats backslash as an
// escape character: on Windows `--require="E:\a\b.cjs"` collapses to `E:ab.cjs` and the child
// dies with MODULE_NOT_FOUND. Forward slashes need no escaping and Node resolves them on Windows.
const shimFlagPath = shim.replace(/\\/g, "/");
const flag = `--require="${shimFlagPath}"`;
const existing = process.env.NODE_OPTIONS?.trim();

const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, NODE_OPTIONS: existing ? `${existing} ${flag}` : flag },
});

child.on("error", (error) => {
  console.error(`electron-builder wrapper: ${error.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
