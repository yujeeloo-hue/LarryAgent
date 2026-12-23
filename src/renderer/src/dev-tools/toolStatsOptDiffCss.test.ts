import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./tool-stats.css", import.meta.url), "utf8");
const tokensCss = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
const themeSrc = readFileSync(new URL("../state/theme.ts", import.meta.url), "utf8");

/** Merged bodies of every rule for `selector` (a selector may also sit in a grouped rule). */
function rules(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bodies = [
    ...css.matchAll(new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{([\\s\\S]*?)\\}`, "g")),
  ].map((match) => match[2]);
  assert.ok(bodies.length > 0, `missing rule: ${selector}`);
  return bodies.join("\n");
}

test("override diff blocks tint with the saturated VCS pair on the panel surface", () => {
  // `--danger-muted` / `--success-text` are muted *text* colors: a 10% wash of them over the
  // tinted banner painted the deleted block as neutral grey (measured #2f2d29, saturation 0.13).
  for (const [selector, token] of [
    [".tool-stats-opt-diff-before", "--vcs-deleted"],
    [".tool-stats-opt-diff-after", "--vcs-added"],
  ] as const) {
    const body = rules(selector);
    const background = body.match(/background:\s*([^;]+);/)?.[1];
    assert.ok(background, `missing background in ${selector}`);
    assert.match(
      background,
      new RegExp(
        `^color-mix\\(in srgb, var\\(${token}\\) (\\d+)%, var\\(--bg-elevated\\)\\)$`,
      ),
    );
    assert.doesNotMatch(background, /--danger-muted|--success-text|transparent/);
    const alpha = Number(background.match(/var\(--vcs-(?:deleted|added)\) (\d+)%/)?.[1]);
    assert.ok(alpha >= 12, `tint too weak to read as a diff: ${alpha}%`);
  }
});

test("the diff tints resolve in both themes", () => {
  for (const token of ["--vcs-deleted", "--vcs-added"]) {
    assert.match(tokensCss, new RegExp(`${token}:\\s*#[0-9a-f]{6}`, "i"));
    const themed = themeSrc.match(new RegExp(`"${token}":\\s*"#[0-9a-f]{6}"`, "gi")) ?? [];
    assert.ok(themed.length >= 2, `${token} needs a dark and a light value in theme.ts`);
  }
});
