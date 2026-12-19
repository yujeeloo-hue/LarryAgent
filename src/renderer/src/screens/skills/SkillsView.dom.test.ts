import Module from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";

const extensions = (Module as unknown as {
  _extensions: Record<string, (module: { exports: unknown }, path: string) => void>;
})._extensions;
extensions[".css"] = () => {};
extensions[".svg"] = (module) => { module.exports = ""; };
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document, window: dom.window, HTMLElement: dom.HTMLElement, Event: dom.window.Event,
});
let api: typeof import("./SkillsView.js");
before(async () => { api = await import("./SkillsView.js"); });
function row(overrides: Partial<import("./SkillsView.js").SkillsRow> & { id: string; name: string }) {
  return {
    enabled: true, description: `${overrides.name} description`, body: "# Instructions\n\nVerify the result.",
    fileCount: 2, originLabel: "User", projectLabel: "Universal", project: "", usage: "Used 4×",
    successRate: null, deprecated: false, ...overrides,
  };
}
const ROWS = [
  row({ id: "1", name: "jellybot-package", project: "jellybot", projectLabel: "JellyBot" }),
  row({ id: "2", name: "zsh-equals-expansion" }),
  row({ id: "3", name: "dailywork-report", project: "dailywork", projectLabel: "DailyWork" }),
  row({ id: "4", name: "jellybot-website", project: "jellybot", projectLabel: "JellyBot" }),
];
const MANY = Array.from({ length: 14 }, (_, index) => row({ id: `${index}`, name: `skill-${index}` }));
function button(view: InstanceType<typeof api.SkillsView>, selector: string) {
  const element = view.root.querySelector<HTMLButtonElement>(selector);
  assert.ok(element, `Missing button ${selector}`);
  return element;
}
function ids(view: InstanceType<typeof api.SkillsView>) {
  return [...view.root.querySelectorAll<HTMLElement>(".skills-installed-list > .skills-card")].map(el => el.dataset.skillId);
}
function suggestion(id: string, stale = false): import("./SkillsView.js").SkillSuggestionRow {
  return { id, title: `Update ${id}`, reason: "Add a missing verification step.", meta: "Auto · 1h ago", stale, changes: [{ name: "SKILL.md", diff: [] }] };
}

describe("SkillsView library", () => {
  it("shares Tools navigation, groups projects and keeps the library in one card", () => {
    const view = new api.SkillsView(); view.setSkills(ROWS);
    assert.deepEqual([...view.root.querySelectorAll(".tools-category-label")].map(el => el.textContent), ["All skills", "Universal", "DailyWork", "JellyBot"]);
    assert.deepEqual([...view.root.querySelectorAll(".tools-category-count")].map(el => el.textContent), ["4", "1", "1", "2"]);
    assert.deepEqual([...view.root.querySelectorAll(".tools-category-group")].map(el => el.textContent), ["Library", "Projects"]);
    assert.equal(view.root.querySelectorAll(".tools-category-artwork").length, 4);
    const library = view.root.querySelector(".skills-library")!;
    assert.ok(library.contains(view.root.querySelector(".skills-library-tabs")));
    assert.ok(library.contains(view.root.querySelector(".skills-installed-list")));
    assert.ok(view.root.querySelector(".tools-header .tools-search-input"));
    assert.equal(view.root.querySelector(".skills-library-tabs .tools-search-input"), null);
    assert.deepEqual(
      [...view.root.querySelectorAll(".skills-library-actions button .skills-action-label")].map((el) => el.textContent),
      ["Curate now", "Install ZIP", "Add skill"],
    );
    assert.equal(view.root.querySelector(".skills-library-toolbar"), null);
    assert.equal(view.root.querySelector(".skills-pagination"), null);
    assert.equal(view.root.querySelector(".screen-subtitle"), null);
  });

  it("renders every skill in one list without pagination controls", () => {
    const view = new api.SkillsView(); view.setSkills(MANY);
    assert.deepEqual(ids(view), MANY.map(row => row.id));
    view.setBusy(true); view.setBusy(false);
    assert.deepEqual(ids(view), MANY.map(row => row.id));
    assert.equal(view.root.querySelectorAll('[aria-label$="page"]').length, 0);
  });

  it("keeps project selection and global counts while search returns no rows", () => {
    const view = new api.SkillsView(); view.setSkills(ROWS);
    button(view, '[data-scope="jellybot"]').click();
    assert.deepEqual(ids(view), ["1", "4"]);
    view.setSkills([], { allSkills: ROWS, emptyMessage: "No matches." });
    assert.equal(button(view, '[data-scope="jellybot"]').getAttribute("aria-selected"), "true");
    assert.equal(view.root.querySelector('.skills-installed-list .tools-mcp-empty')?.textContent, "No skills in this scope.");
    assert.equal(view.root.querySelector('.skills-library-tab .skills-count')?.textContent, "4");
    assert.equal(view.root.querySelector('[data-scope="jellybot"] .tools-category-count')?.textContent, "2");
    view.setSkills(ROWS, { allSkills: ROWS }); assert.deepEqual(ids(view), ["1", "4"]);
    view.setSkills(ROWS.filter(row => row.project !== "jellybot"));
    assert.equal(button(view, '[data-scope="*"]').getAttribute("aria-selected"), "true");
  });

  it("reports the search query through the existing callback and shows only matches", () => {
    const view = new api.SkillsView(); view.setSkills(MANY);
    let query = "";
    view.setOnQueryChange(value => { query = value; view.setSkills([MANY[0]!], { allSkills: MANY }); });
    const search = view.root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = "skill-0"; search.dispatchEvent(new dom.window.Event("input"));
    assert.equal(query, "skill-0"); assert.deepEqual(ids(view), ["0"]);
  });

  it("fills the scope pill from the success rate and keeps usage in the details", () => {
    const view = new api.SkillsView();
    view.setSkills([
      row({ id: "good", name: "good-skill", projectLabel: "Good", successRate: 95, usage: "Used 23× · last 1h ago" }),
      row({ id: "warn", name: "warn-skill", projectLabel: "Warn", successRate: 74 }),
      row({ id: "bad", name: "bad-skill", projectLabel: "Bad", successRate: 40 }),
      row({ id: "unknown", name: "unknown-skill", projectLabel: "Unknown", successRate: null }),
    ]);
    for (const [id, tone, rate] of [
      ["good", "good", "95"],
      ["warn", "warn", "74"],
      ["bad", "bad", "40"],
      ["unknown", "none", "0"],
    ] as const) {
      const card = view.root.querySelector<HTMLElement>(`[data-skill-id="${id}"]`)!;
      const pill = card.querySelector<HTMLElement>(".skills-scope-pill")!;
      assert.equal(pill.dataset.rate, tone);
      assert.equal(pill.dataset.rateValue, rate === "0" ? "" : rate);
      assert.equal(pill.style.getPropertyValue("--rate"), `${rate}%`);
      assert.equal(pill.querySelector(".skills-scope-fill") !== null, tone !== "none");
      assert.equal(card.querySelector(".skills-card-rate"), null);
      assert.equal(card.querySelector(".skills-card-name-row")?.textContent?.includes("Used"), false);
      assert.equal(card.querySelector(".skills-card-name-row")?.textContent?.includes("%"), false);
    }
    assert.equal(
      view.root.querySelector<HTMLElement>('[data-skill-id="good"] .skills-scope-pill')?.title,
      "95% success",
    );
    assert.equal(
      view.root.querySelector<HTMLElement>('[data-skill-id="unknown"] .skills-scope-pill')?.title,
      "No usage yet",
    );
    button(view, '[aria-label="Show details for good-skill"]').click();
    const details = view.root.querySelector<HTMLElement>('[data-skill-id="good"] .skills-card-details')!;
    assert.match(details.textContent ?? "", /Used 23× · last 1h ago/);
    assert.equal(details.querySelector(".skills-detail-usage")?.textContent, "Used 23× · last 1h ago");
    assert.equal(view.root.querySelector(".skills-rate-tag"), null);
  });

  it("preserves expanded content and all management callbacks through refresh and search", () => {
    const view = new api.SkillsView(); view.setSkills(ROWS);
    const calls: string[] = [];
    view.setOnEdit(id => calls.push(`edit:${id}`));
    view.setOnHistory(id => calls.push(`history:${id}`));
    view.setOnDeprecate((id, value) => calls.push(`deprecate:${id}:${value}`));
    view.setOnRemove(id => calls.push(`delete:${id}`));
    button(view, '[aria-label="Show details for jellybot-package"]').click();
    view.setSkills([], { allSkills: ROWS }); view.setSkills(ROWS, { allSkills: ROWS });
    const details = view.root.querySelector<HTMLElement>('[data-skill-id="1"] .skills-card-details')!;
    assert.equal(details.hidden, false); assert.ok(details.textContent?.includes("Supporting files: 2"));
    assert.equal(details.querySelector("pre")?.textContent, ROWS[0]!.body);
    const clickAction = (label: string) => {
      const action = details.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      assert.ok(action, `Missing action ${label}`);
      action.click();
    };
    clickAction("Edit skill");
    clickAction("Version history");
    clickAction("Deprecate skill");
    clickAction("Delete skill");
    assert.deepEqual(calls, ["edit:1", "history:1", "deprecate:1:true", "delete:1"]);
  });

  it("merges info and the editor into one surface with the action tab", () => {
    const view = new api.SkillsView();
    view.setSkills([row({ id: "surfaced", name: "surfaced", workflowCount: 2 })]);
    button(view, '[aria-label="Show details for surfaced"]').click();
    const details = view.root.querySelector<HTMLElement>('[data-skill-id="surfaced"] .skills-card-details')!;
    const frame = details.querySelector(".skills-detail-frame");
    const surface = details.querySelector(".skills-detail-surface");
    assert.ok(frame && surface);
    assert.equal(frame.parentElement, details);
    assert.ok(surface.querySelector(".skills-detail-info .skills-card-description"));
    assert.equal(surface.querySelector(".skills-detail-editor > pre.skills-card-body")?.textContent, "# Instructions\n\nVerify the result.");
    const tab = details.querySelector<HTMLElement>(".skills-detail-tab")!;
    assert.equal(tab.parentElement, frame);
    assert.equal(tab.getAttribute("role"), "group");
    assert.equal(tab.querySelectorAll(".skills-action-btn").length, 5);
    assert.equal(
      tab.querySelector(".skills-detail-tab-fillet-fill")?.getAttribute("d"),
      "M8 0 A8 8 0 0 1 0 8 L0 9 L8 9 Z",
    );
    assert.equal(
      tab.querySelector(".skills-detail-tab-fillet-arc")?.getAttribute("d"),
      "M8 0 A8 8 0 0 1 0 8",
    );
    assert.equal(details.querySelector(".skills-detail-facts")?.textContent, "2 workflows · Supporting files: 2");
    assert.equal(details.querySelector(".skills-detail-usage")?.textContent, "Used 4×");
    assert.equal(tab.querySelector('[aria-label="Delete skill"]')?.classList.contains("is-danger"), true);
  });

  it("keeps enable changes controlled by the controller until persistence succeeds", () => {
    const view = new api.SkillsView(); view.setSkills(ROWS);
    let changed: unknown;
    view.setOnToggle((id, enabled) => { changed = [id, enabled]; });
    const toggle = view.root.querySelector<HTMLInputElement>('[aria-label="Enable jellybot-package"]')!;
    toggle.checked = false; toggle.dispatchEvent(new dom.window.Event("change"));
    assert.deepEqual(changed, ["1", false]); assert.equal(toggle.checked, true);
  });

  it("shows an icon-free empty Suggestions panel and retains the selected tab after resolving", () => {
    const view = new api.SkillsView(); view.setSkills(ROWS); view.setSuggestions([suggestion("a")]);
    button(view, '.skills-library-tab[aria-controls$="suggestions-panel"]').click();
    view.setSuggestions([]);
    assert.equal((view.root.querySelector('.skills-suggestions-section') as HTMLElement).hidden, false);
    assert.equal(view.root.querySelector('.skills-suggestions-section')?.textContent, "No suggestions.");
    assert.equal(view.root.querySelector('.skills-suggestions-section svg'), null);
    button(view, '[data-scope=""]').click();
    assert.equal((view.root.querySelector('.skills-installed-panel') as HTMLElement).hidden, false);
  });

  it("keeps outdated suggestions unapplyable and diffs expanded after reload", () => {
    const view = new api.SkillsView(); view.setSuggestions([suggestion("a"), suggestion("stale", true)]);
    const calls: string[] = [];
    view.setOnResolveSuggestion((id, decision) => calls.push(`${id}:${decision}`));
    button(view, '.skills-review-changes').click();
    view.setSuggestions([suggestion("a"), suggestion("stale", true)]); view.setBusy(true); view.setBusy(false);
    assert.equal((view.root.querySelector('.skills-suggestion-diff') as HTMLElement).hidden, false);
    assert.equal(button(view, '[aria-label="Apply suggestion: Update stale"]').disabled, true);
    button(view, '[aria-label="Apply suggestion: Update a"]').click();
    button(view, '[aria-label="Dismiss suggestion: Update stale"]').click();
    assert.deepEqual(calls, ["a:accept", "stale:reject"]);
  });

  it("retains scoped deprecated skills and their reactivation action", () => {
    const view = new api.SkillsView();
    const archived = row({ id: "old", name: "old-skill", project: "old-project", projectLabel: "Old project", deprecated: true });
    view.setSkills(ROWS, { allSkills: [...ROWS, archived] }); view.setDeprecated([archived]);
    button(view, '[data-scope="old-project"]').click();
    assert.equal((view.root.querySelector('.skills-deprecated-section') as HTMLElement).hidden, false);
    button(view, '.skills-section-toggle').click();
    assert.equal((view.root.querySelector('.skills-deprecated-section .tools-mcp-list') as HTMLElement).hidden, false);
    let restored: unknown; view.setOnDeprecate((id, value) => { restored = [id, value]; });
    button(view, '[aria-label="Reactivate skill"]').click(); assert.deepEqual(restored, ["old", false]);
  });

  it("renders minimal inline curation progress bar, stop, jump, and dismiss inside the library", () => {
    const view = new api.SkillsView();
    let cancelled = 0;
    let dismissed = 0;
    view.setOnCancelCuration(() => { cancelled += 1; });
    view.setOnDismissCuration(() => { dismissed += 1; });

    const strip = view.root.querySelector<HTMLElement>(".skills-curate-strip")!;
    assert.ok(strip);
    assert.equal(strip.hidden, true);

    view.setCuration({
      text: "Reviewing 2/4 · deploy-staging + deploy-preview",
      primary: "Reviewing 2/4",
      detail: "deploy-staging + deploy-preview",
      percent: 42,
      running: true,
      showBar: true,
    });
    view.setBusy(true);
    view.setBusy(false);
    const curate = button(view, ".skills-library-actions .skills-curate-btn");
    assert.equal(curate.disabled, true);
    assert.equal(curate.classList.contains("is-curating"), true);
    assert.equal(curate.querySelector(".skills-action-label")?.textContent, "Curating…");
    assert.equal(strip.hidden, false);
    assert.equal(strip.dataset.status, "running");
    assert.equal(strip.querySelector(".skills-curate-primary")?.textContent, "Reviewing 2/4");
    assert.equal(strip.querySelector(".skills-curate-detail")?.textContent, " · deploy-staging + deploy-preview");
    assert.equal(strip.querySelector<HTMLElement>(".skills-curate-bar-fill")?.style.getPropertyValue("--progress"), "42%");
    assert.equal(strip.querySelector(".skills-curate-bar")?.getAttribute("aria-valuenow"), "42");
    button(view, ".skills-curate-strip .is-danger").click();
    assert.equal(cancelled, 1);

    view.setCuration({
      text: "Curated · 2 applied · 3 suggestions",
      primary: "Curated",
      detail: "2 applied · 3 suggestions",
      percent: 100,
      running: false,
      kind: "success",
      showBar: true,
      jump: { label: "Suggestions", target: "suggestions" },
    });
    assert.equal(curate.disabled, false);
    assert.equal(curate.classList.contains("is-curating"), false);
    assert.equal(curate.querySelector(".skills-action-label")?.textContent, "Curate now");
    assert.equal(strip.dataset.status, "completed");
    button(view, ".skills-curate-strip .is-accent").click();
    assert.equal((view.root.querySelector(".skills-suggestions-section") as HTMLElement).hidden, false);
    button(view, '.skills-curate-strip [aria-label="Dismiss"]').click();
    assert.equal(strip.hidden, true);
    assert.equal(dismissed, 1);

    view.setCuration({
      text: "No LLM provider configured",
      primary: "Curation failed",
      detail: "No LLM provider configured",
      running: false,
      kind: "error",
      percent: 100,
      showBar: true,
    });
    assert.equal(view.root.querySelector(".skills-curation"), null);
    assert.equal(strip.hidden, false);
    assert.equal(strip.dataset.status, "error");
    assert.equal(strip.querySelector(".skills-curate-primary")?.textContent, "Curation failed");
    assert.equal(strip.querySelector(".skills-curate-detail")?.textContent, " · No LLM provider configured");
  });

  it("uses the final Gallery artwork with identical upper bars", () => {
    const svg = readFileSync(join(import.meta.dirname, "../../assets/skills/all-skills.svg"), "utf8");
    const bars = [...svg.matchAll(/<rect x="(?:6\.3|4\.2)"[^>]+>/g)].map(match => match[0]);
    assert.equal(bars.length, 2);
    for (const bar of bars) { assert.match(bar, /height="2\.4"/); assert.match(bar, /fill="#368cff"/); }
  });

  it("renders the Workflows tab with active workflows, inline test reports, and auto-compilation log", () => {
    const view = new api.SkillsView();
    view.setSkills([
      row({ id: "sk1", name: "jellybot-docs-tidy", workflowCount: 1 }),
      row({ id: "sk2", name: "css-tips", workflowSkipped: true }),
    ]);
    const calls: string[] = [];
    view.setOnTestWorkflow((skillId, wfId) => calls.push(`test:${skillId}/${wfId}`));
    view.setOnCompileWorkflow((skillId) => calls.push(`compile:${skillId}`));

    assert.equal(view.root.querySelector('[data-skill-id="sk1"] .skills-card-name-row .skills-wf-badge'), null);
    button(view, '[aria-label="Show details for jellybot-docs-tidy"]').click();
    assert.equal(view.root.querySelector('[data-skill-id="sk1"] .skills-detail-facts')?.textContent, "1 workflow · Supporting files: 2");
    button(view, '[data-skill-id="sk1"] [aria-label="Compile workflow"]').click();
    assert.equal(view.root.querySelector('[data-skill-id="css-tips"] [aria-label="Compile workflow"]'), null);

    view.setWorkflows(
      [
        {
          key: "sk1/preflight",
          skillId: "sk1",
          skillName: "jellybot-docs-tidy",
          projectLabel: "JellyBot",
          workflowId: "preflight",
          title: "Working-docs tidy preflight",
          description: "Fast-path docs check",
          mode: "preflight",
          relativePath: "workflows/preflight.ts",
          hasTests: true,
          testCount: 4,
          source: "export const meta = {};",
          testReport: {
            ok: true,
            total: 4,
            passed: 4,
            failed: 0,
            results: [{ name: "zero drift", passed: true, durationMs: 8, failures: [] }],
          },
        },
      ],
      [
        {
          skillId: "sk2",
          skillName: "css-tips",
          status: "skipped",
          statusLabel: "Skipped",
          reason: "Pure CSS guidance.",
          meta: "rev 1 · 1h ago",
        },
        {
          skillId: "sk3",
          skillName: "mail-check",
          status: "failed",
          statusLabel: "Failed",
          reason: "Transient mock error.",
          meta: "rev 2 · 5m ago",
        },
      ],
    );

    button(view, '.skills-library-tab[aria-controls$="workflows-panel"]').click();
    assert.equal((view.root.querySelector(".skills-workflows-section") as HTMLElement).hidden, false);
    assert.equal(view.root.querySelector(".skills-wf-test-pill")?.textContent, "4/4 passed");
    button(view, '[aria-label="Run tests for jellybot-docs-tidy preflight"]').click();
    button(view, '[aria-label="Show source for jellybot-docs-tidy preflight"]').click();
    assert.equal(
      view.root.querySelector('[data-workflow-key="sk1/preflight"] pre.skills-card-body')?.textContent,
      "export const meta = {};",
    );
    assert.equal(view.root.querySelector('[data-eval-skill-id="sk2"] .skills-wf-status-pill')?.textContent, "Skipped");
    assert.equal(view.root.querySelector('[data-eval-skill-id="sk2"] button'), null);
    button(view, '[aria-label="Retry workflow compilation for mail-check"]').click();
    assert.deepEqual(calls, ["compile:sk1", "test:sk1/preflight", "compile:sk3"]);
  });
});
