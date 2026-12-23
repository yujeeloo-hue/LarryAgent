import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveBareNodeInHookCommand } from "../hooks/commandRunner.js";
import { McpManager } from "./manager.js";
import {
  augmentUnixStdioPath,
  isBareNodeCommand,
  resolveStdioLaunch,
} from "./stdioRuntime.js";

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

describe("isBareNodeCommand", () => {
  it("matches bare node and node.exe case-insensitively and ignores explicit paths", () => {
    assert.equal(isBareNodeCommand("node"), true);
    assert.equal(isBareNodeCommand(" NODE "), true);
    assert.equal(isBareNodeCommand("node.exe"), true);
    assert.equal(isBareNodeCommand("NODE.EXE"), true);
    assert.equal(isBareNodeCommand("/usr/local/bin/node"), false);
    assert.equal(isBareNodeCommand("./node"), false);
    assert.equal(isBareNodeCommand("C:\\Program Files\\nodejs\\node.exe"), false);
    assert.equal(isBareNodeCommand("npx"), false);
    assert.equal(isBareNodeCommand(""), false);
  });
});

describe("resolveStdioLaunch", () => {
  it("uses Electron embedded Node for plugin MCP servers on macOS even when no system node exists", () => {
    const resolved = resolveStdioLaunch(
      {
        command: "node",
        args: ["/Users/alice/plugins/firebase/src/server.mjs"],
        env: { PLUGIN_ROOT: "/Users/alice/plugins/firebase" },
        preferEmbeddedNode: true,
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/Users/alice" },
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: () => false,
      },
    );

    assert.equal(resolved.command, "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent");
    assert.deepEqual(resolved.args, ["/Users/alice/plugins/firebase/src/server.mjs"]);
    assert.equal(resolved.usedEmbeddedNode, true);
    assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(resolved.env.PLUGIN_ROOT, "/Users/alice/plugins/firebase");
    assert.match(resolved.env.PATH ?? "", /^\/opt\/homebrew\/bin:/);
    assert.ok((resolved.env.PATH ?? "").split(":").includes("/Users/alice/.volta/bin"));
    assert.ok((resolved.env.PATH ?? "").split(":").includes("/usr/bin"));
  });

  it("prefers Electron embedded Node for plugin MCP servers even when a system node is present", () => {
    const resolved = resolveStdioLaunch(
      {
        command: "node",
        args: ["/Users/alice/plugins/gmail/src/server.mjs"],
        preferEmbeddedNode: true,
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin" },
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: (p) => p === "/usr/local/bin/node",
      },
    );

    assert.equal(resolved.command, "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent");
    assert.equal(resolved.usedEmbeddedNode, true);
    assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("uses Electron embedded Node for plugin MCP servers on Windows without adding Unix PATH entries", () => {
    const resolved = resolveStdioLaunch(
      {
        command: "node",
        args: ["C:\\Users\\alice\\plugins\\firebase\\src\\server.mjs"],
        preferEmbeddedNode: true,
      },
      {
        platform: "win32",
        home: "C:\\Users\\alice",
        baseEnv: { PATH: "C:\\Windows\\System32" },
        execPath: "C:\\Program Files\\Larry Agent\\Larry Agent.exe",
        isElectron: true,
        exists: () => false,
      },
    );

    assert.equal(resolved.command, "C:\\Program Files\\Larry Agent\\Larry Agent.exe");
    assert.equal(resolved.usedEmbeddedNode, true);
    assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(resolved.env.PATH, "C:\\Windows\\System32");
  });

  it("does not inject ELECTRON_RUN_AS_NODE outside Electron", () => {
    const resolved = resolveStdioLaunch(
      {
        command: "node",
        args: ["server.mjs"],
        preferEmbeddedNode: true,
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin" },
        execPath: "/opt/homebrew/bin/node",
        isElectron: false,
        exists: () => false,
      },
    );

    assert.equal(resolved.command, "/opt/homebrew/bin/node");
    assert.equal(resolved.usedEmbeddedNode, true);
    assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, undefined);
  });

  it("resolves system node from augmented macOS PATH for user MCP servers, falling back to embedded Node when absent", () => {
    const withSystemNode = resolveStdioLaunch(
      {
        command: "node",
        args: ["/Users/alice/mcp/server.js"],
        preferEmbeddedNode: false,
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin" },
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: (p) => p === "/opt/homebrew/bin/node",
      },
    );
    assert.equal(withSystemNode.command, "/opt/homebrew/bin/node");
    assert.equal(withSystemNode.usedEmbeddedNode, false);
    assert.equal(withSystemNode.env.ELECTRON_RUN_AS_NODE, undefined);

    const withoutSystemNode = resolveStdioLaunch(
      {
        command: "node",
        args: ["/Users/alice/mcp/server.js"],
        preferEmbeddedNode: false,
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin" },
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: () => false,
      },
    );
    assert.equal(
      withoutSystemNode.command,
      "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
    );
    assert.equal(withoutSystemNode.usedEmbeddedNode, true);
    assert.equal(withoutSystemNode.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("resolves bare non-node Unix commands (npx, uvx) from augmented macOS PATH while preserving explicit PATH priority", () => {
    const resolved = resolveStdioLaunch(
      {
        command: "npx",
        args: ["-y", "firebase-tools@latest", "mcp"],
        env: { PATH: "/custom/bin" },
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin" },
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: (p) => p === "/custom/bin/npx" || p === "/opt/homebrew/bin/npx",
      },
    );

    assert.equal(resolved.command, "/custom/bin/npx");
    assert.equal(resolved.usedEmbeddedNode, false);
    assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.match(resolved.env.PATH ?? "", /^\/custom\/bin:\/opt\/homebrew\/bin:/);

    const merged = augmentUnixStdioPath("/usr/bin:/bin", undefined, "/Users/alice");
    assert.ok(merged.split(":").includes("/Users/alice/.local/share/mise/shims"));
    assert.ok(merged.split(":").includes("/Users/alice/.nodenv/shims"));
  });

  it("leaves explicit absolute paths untouched", () => {
    const resolved = resolveStdioLaunch(
      {
        command: "/nonexistent/custom-mcp",
        args: ["--stdio"],
      },
      {
        platform: "darwin",
        home: "/Users/alice",
        baseEnv: { PATH: "/usr/bin:/bin" },
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: () => true,
      },
    );
    assert.equal(resolved.command, "/nonexistent/custom-mcp");
    assert.equal(resolved.usedEmbeddedNode, false);
  });

  it("connects a plugin MCP server configured with bare 'node' even when PATH is empty", { timeout: 30_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "jb-plugin-node-"));
    const sdk = join(
      repoRoot,
      "node_modules",
      "@modelcontextprotocol",
      "sdk",
      "dist",
      "esm",
    );
    const sdkUrl = (file: string): string => pathToFileURL(join(sdk, file)).href;
    const script = join(dir, "server.mjs");
    await writeFile(
      script,
      [
        `import { Server } from ${JSON.stringify(sdkUrl("server/index.js"))};`,
        `import { StdioServerTransport } from ${JSON.stringify(sdkUrl("server/stdio.js"))};`,
        `import { ListToolsRequestSchema } from ${JSON.stringify(sdkUrl("types.js"))};`,
        `const server = new Server({ name: "plugin-node-test", version: "0.0.0" }, { capabilities: { tools: {} } });`,
        `server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }] }));`,
        `await server.connect(new StdioServerTransport());`,
        `setInterval(() => {}, 1 << 30);`,
      ].join("\n"),
      "utf8",
    );

    const manager = new McpManager();
    try {
      const runtime = await manager.connectPluginServer({
        serverId: "plugin_demo_main",
        pluginDir: "demo",
        serverKey: "main",
        name: "Demo/main",
        transport: {
          type: "stdio",
          command: "node",
          args: [script],
          env: { PATH: "" },
        },
      });
      assert.equal(runtime.status, "connected");
      assert.equal(runtime.transport.type, "stdio");
      assert.equal(
        runtime.transport.command,
        "node",
        "resolved runtime command must not mutate stored plugin config",
      );
      assert.ok(runtime.tools.some((t) => t.name === "ping"));
    } finally {
      await manager.disconnectPluginServer("plugin_demo_main");
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("resolveBareNodeInHookCommand", () => {
  it("rewrites leading bare node commands for plugin hooks to Electron embedded Node", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin" };
    const res = resolveBareNodeInHookCommand(
      `node '/Users/alice/plugin/hook.mjs' --flag`,
      env,
      {
        preferEmbeddedNode: true,
        platform: "darwin",
        execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
        isElectron: true,
        exists: () => false,
      },
    );
    assert.equal(res.usedEmbeddedNode, true);
    assert.equal(
      res.commandLine,
      `'/Applications/Larry Agent.app/Contents/MacOS/Larry Agent' '/Users/alice/plugin/hook.mjs' --flag`,
    );
    assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("leaves non-node commands untouched", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin" };
    const res = resolveBareNodeInHookCommand("python3 hook.py", env, {
      preferEmbeddedNode: true,
      platform: "darwin",
      execPath: "/Applications/Larry Agent.app/Contents/MacOS/Larry Agent",
      isElectron: true,
    });
    assert.equal(res.usedEmbeddedNode, false);
    assert.equal(res.commandLine, "python3 hook.py");
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  });
});
