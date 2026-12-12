import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const { renderSessionList } = await import("../src/render.js");
type Summary = Parameters<typeof renderSessionList>[0][number];

function session(id: string, title: string): Summary {
  return {
    id,
    title,
    updatedAt: Date.now(),
    status: "idle",
    progressText: "",
    type: "agent",
    messageCount: 2,
    workspaceId: "w1",
    archived: false,
    archivedAt: null,
  } as Summary;
}

const SESSIONS = [session("s1", "First"), session("s2", "Second")];

test("Show more sits after the workspace rows and exposes its state for the phone sentinel", () => {
  let requested = 0;
  const onClick = () => { requested += 1; };
  const render = (status: "more" | "loading" | "retry") => renderSessionList(SESSIONS, null, () => {}, undefined, undefined, {
    workspaceId: "w1", name: "First workspace", status, onClick,
  }).querySelector<HTMLButtonElement>(".session-show-more")!;

  const more = render("more");
  assert.equal(more.parentElement?.lastElementChild, more);
  assert.equal(more.dataset.state, "more");
  assert.equal(more.getAttribute("aria-label"), "Show more sessions in First workspace");
  assert.equal(more.textContent, "Show more");
  const face = more.firstElementChild!;
  assert.equal(face.className, "session-show-more-face");
  assert.equal(face.childElementCount, 2);
  assert.ok(face.querySelector(".session-show-more-icon svg"), "the idle face carries a chevron");
  assert.equal(face.querySelector(".session-show-more-spinner"), null);
  assert.equal(face.querySelector(".session-show-more-label")!.textContent, "Show more");
  more.click();
  assert.equal(requested, 1);

  const loading = render("loading");
  assert.equal(loading.dataset.state, "loading");
  assert.equal(loading.getAttribute("aria-disabled"), "true");
  assert.equal(loading.getAttribute("aria-label"), "Loading sessions in First workspace");
  assert.equal(loading.querySelector(".session-show-more-spinner")?.getAttribute("aria-hidden"), "true");
  assert.equal(loading.querySelector(".session-show-more-icon"), null, "the spinner replaces the icon while loading");
  assert.equal(loading.querySelector(".session-show-more-label")!.textContent, "Loading…");
  loading.click();
  assert.equal(requested, 1, "a loading footer ignores taps");

  const retry = render("retry");
  assert.equal(retry.dataset.state, "retry");
  assert.equal(retry.getAttribute("aria-label"), "Retry loading sessions in First workspace");
  assert.equal(retry.querySelector(".session-show-more-label")!.textContent, "Retry");
  assert.ok(retry.querySelector(".session-show-more-icon svg"), "the retry face carries a refresh icon");
  retry.click();
  assert.equal(requested, 2);
});

test("on phones the Show more footer is an invisible sentinel that only paints while loading or retrying", () => {
  const mobile = readFileSync(new URL("../src/mobile.css", import.meta.url), "utf8");
  const idle = mobile.match(/^\s*\.session-show-more\[data-state="more"\]\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(idle, /height:\s*8px;/, "the idle sentinel stays a thin strip inside the list flow");
  assert.match(idle, /opacity:\s*0;/);
  assert.match(idle, /pointer-events:\s*none;/, "an invisible footer must not swallow taps");
  const hiddenFace = mobile.match(/\.session-show-more\[data-state="more"\] \.session-show-more-face\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(hiddenFace, /display:\s*none;/);
  const focus = mobile.match(/\.session-show-more\[data-state="more"\]:focus\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(focus, /opacity:\s*1;/);
  assert.match(focus, /pointer-events:\s*auto;/);
  assert.match(focus, /min-height:\s*44px;/, "keyboard / screen-reader focus still gets a real target");
  const face = mobile.match(/^\s*\.session-show-more-face\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(face, /min-height:\s*44px;/);
  assert.match(face, /border-radius:\s*999px;/);
  const loading = mobile.match(/^\s*\.session-show-more\[data-state="loading"\]\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(loading, /min-height:\s*56px;/);
  const loadingLabel = mobile.match(/\.session-show-more\[data-state="loading"\] \.session-show-more-label\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(loadingLabel, /display:\s*none;/, "a loading footer shows the spinner only");
  const retry = mobile.match(/^\s*\.session-show-more\[data-state="retry"\] \.session-show-more-face\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(retry, /color:\s*var\(--danger\);/);

  const desktop = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  assert.match(desktop, /\.session-show-more-icon \{ display: none; \}/, "desktop keeps the text-only row");
  assert.doesNotMatch(desktop, /\.session-show-more\[aria-disabled="true"\]::before/, "the spinner is a real element now");
  assert.match(desktop, /\.session-show-more-spinner \{/);
});

test("renders div rows with keyboard affordances; no trash without onDelete", () => {
  const opened: string[] = [];
  const list = renderSessionList(SESSIONS, "s1", (s) => opened.push(s.id));
  const rows = list.querySelectorAll(".session-row");
  assert.equal(rows.length, 2);
  const [r1, r2] = rows;
  assert.equal(r1!.tagName, "DIV");
  assert.equal(r1!.getAttribute("role"), "button");
  assert.equal(r1!.getAttribute("tabindex"), "0");
  assert.ok(r1!.classList.contains("active"), "activeId marks the open row");
  assert.equal(r1!.getAttribute("aria-current"), "true");
  assert.ok(!r2!.classList.contains("active"));
  assert.equal(
    list.querySelectorAll(".session-delete").length,
    0,
    "legacy devices (no onDelete) render no trash buttons",
  );
  (r2 as HTMLElement).click();
  assert.deepEqual(opened, ["s2"]);
});

test("unread rows get a dot and running rows show a trailing spinner", () => {
  const running = { ...session("s3", "Running task"), status: "running" } as const;
  const list = renderSessionList([...SESSIONS, running], "s1", () => {}, undefined, new Set(["s1", "s2"]));
  const [active, unread, pending] = list.querySelectorAll(".session-row");
  assert.equal(list.querySelectorAll(".session-unread").length, 1);
  assert.equal(active!.querySelector(".session-unread"), null);
  assert.equal(active!.querySelector(".session-meta")!.textContent, "just now");
  assert.ok(unread!.querySelector(".session-unread"));
  assert.match(unread!.getAttribute("aria-label") ?? "", /Unread/);
  assert.ok(pending!.querySelector(".session-meta .session-running"));
  assert.equal(pending!.querySelector(".session-meta")!.textContent, "");
  assert.match(pending!.getAttribute("aria-label") ?? "", /Running/);
});

test("trash click deletes without opening the row", () => {
  const opened: string[] = [];
  const deleted: string[] = [];
  const list = renderSessionList(
    SESSIONS,
    null,
    (s) => opened.push(s.id),
    (s) => deleted.push(s.id),
  );
  const trashes = list.querySelectorAll(".session-delete");
  assert.equal(trashes.length, 2, "one trash per row when onDelete is wired");
  const first = trashes[0] as HTMLElement;
  assert.equal(first.getAttribute("type"), "button");
  assert.match(first.getAttribute("aria-label") ?? "", /Delete session First/);
  assert.ok(first.querySelector("svg"), "lucide trash2 icon renders as svg");
  assert.equal(first.className, "session-delete", "square trash keeps its original component appearance");

  first.click();
  assert.deepEqual(deleted, ["s1"]);
  assert.deepEqual(opened, [], "stopPropagation keeps the row closed");

  (list.querySelectorAll(".session-row")[1] as HTMLElement).click();
  assert.deepEqual(opened, ["s2"]);
  assert.deepEqual(deleted, ["s1"], "row click does not delete");
});

test("on mobile a left swipe reveals Delete, another row closes it, and a full swipe invokes deletion", (t) => {
  const matchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: true }) as MediaQueryList;
  t.after(() => { window.matchMedia = matchMedia; });
  const opened: string[] = [];
  const deleted: string[] = [];
  const list = renderSessionList(SESSIONS, null, s => opened.push(s.id), s => deleted.push(s.id));
  const [first, second] = Array.from(list.querySelectorAll<HTMLElement>(".session-swipe-row"));
  assert.ok(first && second);
  const action = first.querySelector<HTMLButtonElement>(".session-swipe-delete")!;
  assert.equal(action.textContent, "Delete");
  assert.ok(action.querySelector("svg"), "the delete action carries a lucide trash icon");
  assert.equal(action.firstElementChild?.tagName.toLowerCase(), "svg", "icon sits above the label");
  assert.equal(action.querySelector(".session-swipe-delete-label")?.textContent, "Delete");
  const rect = (width: number) => ({ width }) as DOMRect;
  for (const row of [first, second]) {
    row.getBoundingClientRect = () => rect(320);
    row.querySelector<HTMLButtonElement>(".session-swipe-delete")!.getBoundingClientRect = () => rect(76);
  }
  const pointer = (target: HTMLElement, type: string, x: number, y: number) => {
    const event = new window.Event(type, { bubbles: true });
    Object.assign(event, { isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y });
    target.dispatchEvent(event);
  };
  const swipe = (row: HTMLElement, x: number, to: number, y = 100) => {
    const foreground = row.querySelector<HTMLElement>(".session-row")!;
    pointer(foreground, "pointerdown", x, 100);
    pointer(foreground, "pointermove", to, y);
    pointer(foreground, "lostpointercapture", to, y);
    pointer(foreground, "pointerup", to, y);
  };

  swipe(first, 200, 122);
  assert.ok(first.classList.contains("is-open"));
  assert.equal(deleted.length, 0);
  swipe(first, 120, 200);
  assert.ok(!first.classList.contains("is-open"));
  swipe(first, 200, 186, 180);
  assert.ok(!first.classList.contains("is-open"), "vertical scroll leaves the row closed");
  swipe(first, 200, 122);
  swipe(second, 200, 122);
  assert.ok(!first.classList.contains("is-open"));
  assert.ok(second.classList.contains("is-open"));
  swipe(first, 290, 55);
  assert.ok(!first.classList.contains("is-open"));
  assert.deepEqual(deleted, ["s1"]);
  assert.deepEqual(opened, []);
});

test("the swipe delete stays unpainted until the row is swiped open", () => {
  const css = readFileSync(new URL("../src/mobile.css", import.meta.url), "utf8");
  const row = css.match(/\.session-swipe-row\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(row, /background:\s*var\(--danger\)/,
    "an idle row must not paint the red strip under the content (it flashed on fast scroll)");
  assert.match(row, /transition:\s*background-color 0s 220ms;/);
  assert.match(row, /overflow:\s*hidden;\s*border-radius:\s*7px;/);

  const openRow = css.match(/\.session-swipe-row:is\(\.is-open, \.is-swiping\)\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(openRow, /background-color:\s*var\(--danger\);/);

  const action = css.match(/\.session-swipe-delete\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(action, /opacity:\s*0;/);
  assert.match(action, /pointer-events:\s*none;/);

  const shown = css.match(/\.session-swipe-row:is\(\.is-open, \.is-swiping\) \.session-swipe-delete\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(shown, /opacity:\s*1;/);
  assert.match(shown, /pointer-events:\s*auto;/);
});

test("the swipe delete mirrors the CoCo roster Edit action: trash over label, same size and placement", () => {
  const mobile = readFileSync(new URL("../src/mobile.css", import.meta.url), "utf8");
  const coco = readFileSync(new URL("../src/coco.css", import.meta.url), "utf8");
  const editRule = coco.match(/\.coco-roster-item > \.coco-member-edit\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(editRule, /flex-direction:\s*column;/, "the Edit action is the stacked reference");
  assert.match(coco, /--coco-edit-width:\s*76px;/, "reference reveal width");

  const action = mobile.match(/\.session-swipe-delete\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(action, /display:\s*flex;/, "the action lays out its own icon and label");
  assert.match(action, /flex-direction:\s*column;/, "icon above label, like Edit");
  assert.match(action, /align-items:\s*center;/, "both parts centre horizontally");
  assert.match(action, /justify-content:\s*center;/, "both parts centre vertically");
  assert.match(action, /gap:\s*5px;/, "icon-to-label gap matches Edit");
  assert.match(action, /font-size:\s*12px;/, "label size matches Edit");
  assert.match(action, /font-weight:\s*600;/, "label weight matches Edit");
  assert.match(action, /inset:\s*0 0 0 auto;/, "pinned to the trailing edge like Edit");
  assert.match(mobile, /--session-swipe-action-width:\s*76px;/, "same reveal width as the Edit action");
});

test("on phones a long session title truncates with an ellipsis instead of wrapping", () => {
  const css = readFileSync(new URL("../src/mobile.css", import.meta.url), "utf8");
  const title = css.match(/\.session-title\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(title, /white-space:\s*nowrap;/, "the title stays on one line");
  assert.match(title, /overflow:\s*hidden;/);
  assert.match(title, /text-overflow:\s*ellipsis;/);
  assert.doesNotMatch(title, /white-space:\s*normal;/, "wrapping must not come back");
  assert.doesNotMatch(title, /-webkit-line-clamp/, "a multi-line clamp would re-wrap long titles");
});
