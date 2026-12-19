import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parse } from "@babel/parser";
import { getUiLanguage, setUiLanguage, t } from "./t.js";
import { uiMessages } from "./messages.js";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") walk(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

function messageKeys(): Set<string> {
  const keys = new Set<string>();
  const root = join(import.meta.dirname, "..");
  const files = ["renderer/src", "main", "settings/backup"].flatMap((dir) => walk(join(root, dir)));
  for (const file of files) {
    const ast = parse(readFileSync(file, "utf8"), {
      sourceType: "module",
      plugins: ["typescript", "decorators"],
      errorRecovery: true,
    });
    const visit = (node: { type?: string; [key: string]: unknown }): void => {
      if (!node || typeof node !== "object" || !node.type) return;
      const callee = node.callee as { type?: string; name?: string } | undefined;
      const args = node.arguments as Array<{ type?: string; value?: string }> | undefined;
      if (
        (node.type === "CallExpression" || node.type === "OptionalCallExpression")
        && callee?.type === "Identifier"
        && (callee.name === "t" || callee.name === "uiText")
        && args?.[0]?.type === "StringLiteral"
        && typeof args[0].value === "string"
      ) {
        keys.add(args[0].value);
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
          for (const child of value) if (child && typeof child === "object") visit(child as { type?: string });
        } else if (value && typeof value === "object" && "type" in value) {
          visit(value as { type?: string });
        }
      }
    };
    visit(ast as unknown as { type?: string });
  }
  return keys;
}

describe("UI language catalog", () => {
  it("defaults to English and translates known copy", () => {
    setUiLanguage("en");
    try {
      assert.equal(getUiLanguage(), "en");
      assert.equal(t("New Task"), "New Task");
      assert.equal(t("Updated {seconds}s ago", { seconds: 3 }), "Updated 3s ago");
      setUiLanguage("zh");
      assert.equal(t("New Task"), "新任务");
      assert.equal(t("Settings"), "设置");
      assert.equal(t("Appearance"), "外观");
      assert.match(t("Could not save settings."), /无法/);
    } finally {
      setUiLanguage("en");
    }
  });

  it("covers every interface string and keeps placeholders", () => {
    const missing: string[] = [];
    const broken: string[] = [];
    for (const key of messageKeys()) {
      const value = uiMessages[key];
      if (typeof value !== "string" || value.length === 0) {
        missing.push(key);
        continue;
      }
      for (const slot of key.match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) ?? []) {
        if (!value.includes(slot)) broken.push(`${key} missing ${slot}`);
      }
    }
    assert.deepEqual(missing, []);
    assert.deepEqual(broken, []);
  });
});
