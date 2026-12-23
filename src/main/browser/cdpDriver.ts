import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import {
  normalizeSavedLoginOrigin,
} from "../../shared/computerLogins.js";
import type {
  BrowserAnnotationStyles,
  BrowserNormRect,
  BrowserPageAnnotationPick,
  BrowserRect,
} from "../../shared/browser.js";
import type {
  BrowserBatchStep,
  BrowserCapturedScreenshot,
  BrowserElementRef,
  BrowserEvalResult,
  BrowserPageSnapshot,
  BrowserSnapshotElement,
} from "../../tools/browser/types.js";

const CDP_PROTOCOL_VERSION = "1.3";
const ISOLATED_WORLD_NAME = "larry_browser_inspector";
const DEFAULT_MAX_ELEMENTS = 120;
const DEFAULT_MAX_TEXT_CHARS = 3200;
const SCREENSHOT_MAX_EDGE = 1440;
const SCREENSHOT_JPEG_QUALITY = 80;
const WAIT_POLL_MS = 120;

const attachedContents = new WeakSet<WebContents>();

export type CdpVisualCallback = (event: {
  x: number;
  y: number;
  clicking?: boolean;
  label?: string;
}) => void;

export type CdpHoverInspection = {
  viewportRect: BrowserRect;
  label: string;
  selector: string;
};

type FrameEntry = {
  frameId: string;
  url: string;
  offsetX: number;
  offsetY: number;
};

type FrameTreeNode = {
  frame: { id: string; parentId?: string; url?: string };
  childFrames?: FrameTreeNode[];
};

type IsolatedWorldEvalResult<T> = {
  ok: true;
  value: T;
} | {
  ok: false;
  error: string;
};

export async function ensureCdpAttached(webContents: WebContents): Promise<void> {
  if (!webContents || webContents.isDestroyed()) {
    throw new Error("Browser tab is closed.");
  }
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) {
    dbg.attach(CDP_PROTOCOL_VERSION);
  }
  if (!attachedContents.has(webContents)) {
    attachedContents.add(webContents);
    dbg.on("detach", () => {
      attachedContents.delete(webContents);
    });
    await dbg.sendCommand("Page.enable").catch(() => {});
    await dbg.sendCommand("DOM.enable").catch(() => {});
  }
}

async function sendCdp<T = Record<string, unknown>>(
  webContents: WebContents,
  method: string,
  params?: Record<string, unknown>,
): Promise<T> {
  await ensureCdpAttached(webContents);
  return (await webContents.debugger.sendCommand(method, params)) as T;
}

async function getMainFrameId(webContents: WebContents): Promise<string> {
  const tree = await sendCdp<{ frameTree: FrameTreeNode }>(webContents, "Page.getFrameTree");
  return tree.frameTree.frame.id;
}

async function createIsolatedWorldContextId(
  webContents: WebContents,
  frameId: string,
): Promise<number> {
  const res = await sendCdp<{ executionContextId: number }>(
    webContents,
    "Page.createIsolatedWorld",
    {
      frameId,
      worldName: ISOLATED_WORLD_NAME,
    },
  );
  return res.executionContextId;
}

async function evaluateInIsolatedWorld<T>(
  webContents: WebContents,
  frameId: string,
  expression: string,
): Promise<IsolatedWorldEvalResult<T>> {
  try {
    const contextId = await createIsolatedWorldContextId(webContents, frameId);
    const res = await sendCdp<{
      result?: { value?: T; description?: string; subtype?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(webContents, "Runtime.evaluate", {
      expression,
      contextId,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Evaluation failed";
      return { ok: false, error: msg };
    }
    return { ok: true, value: res.result?.value as T };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function collectAccessibleFrames(webContents: WebContents): Promise<FrameEntry[]> {
  const tree = await sendCdp<{ frameTree: FrameTreeNode }>(webContents, "Page.getFrameTree");
  const mainId = tree.frameTree.frame.id;
  const entries: FrameEntry[] = [{ frameId: mainId, url: tree.frameTree.frame.url ?? "", offsetX: 0, offsetY: 0 }];

  const walk = async (node: FrameTreeNode, parentX: number, parentY: number): Promise<void> => {
    for (const child of node.childFrames ?? []) {
      const cid = child.frame.id;
      let ox = parentX;
      let oy = parentY;
      try {
        const owner = await sendCdp<{ backendNodeId?: number }>(
          webContents,
          "DOM.getFrameOwner",
          { frameId: cid },
        );
        if (typeof owner.backendNodeId === "number") {
          const box = await sendCdp<{ model?: { content?: number[] } }>(
            webContents,
            "DOM.getBoxModel",
            { backendNodeId: owner.backendNodeId },
          );
          const quad = box.model?.content;
          if (quad && quad.length >= 2) {
            ox = parentX + (quad[0] ?? 0);
            oy = parentY + (quad[1] ?? 0);
          }
        }
      } catch {
        continue;
      }
      entries.push({ frameId: cid, url: child.frame.url ?? "", offsetX: ox, offsetY: oy });
      if (entries.length >= 8) return;
      await walk(child, ox, oy);
    }
  };

  await walk(tree.frameTree, 0, 0);
  return entries;
}

function buildSnapshotScript(params: {
  tableId: string;
  frameId: string;
  startId: number;
  offsetX: number;
  offsetY: number;
  maxElements: number;
  maxTextChars: number;
  collectText: boolean;
}): string {
  const cfg = JSON.stringify(params);
  return `(() => {
    const cfg = ${cfg};
    const rootStore = (globalThis.__larryBrowserTables = globalThis.__larryBrowserTables || { order: [], tables: {} });
    let tableMap = rootStore.tables[cfg.tableId];
    if (!tableMap) {
      tableMap = new Map();
      rootStore.tables[cfg.tableId] = tableMap;
      rootStore.order.push(cfg.tableId);
      while (rootStore.order.length > 5) {
        const old = rootStore.order.shift();
        if (old) delete rootStore.tables[old];
      }
    }

    const INTERACTIVE_TAGS = new Set(["a", "button", "input", "textarea", "select", "summary", "option"]);
    const INTERACTIVE_ROLES = new Set([
      "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio",
      "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option",
      "slider", "spinbutton", "treeitem"
    ]);
    const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "svg", "path"]);

    const vw = Math.max(1, Math.round(window.innerWidth || document.documentElement.clientWidth || 1));
    const vh = Math.max(1, Math.round(window.innerHeight || document.documentElement.clientHeight || 1));
    const scrollX = Math.round(window.scrollX || document.documentElement.scrollLeft || 0);
    const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
    const maxY = Math.max(0, Math.round((document.documentElement.scrollHeight || document.body?.scrollHeight || vh) - vh));

    function cssEscape(value) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
      return String(value).replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
    }

    function buildSelector(el) {
      if (!el || el.nodeType !== 1) return "";
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
      if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      if (el.id) return "#" + cssEscape(el.id);
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 4) {
        let seg = cur.tagName.toLowerCase();
        const nameAttr = cur.getAttribute("name");
        if (depth === 0 && nameAttr) {
          seg += '[name="' + nameAttr.replace(/"/g, '\\\\"') + '"]';
        } else {
          const cls = Array.from(cur.classList || []).filter((c) => c && c.length <= 36).slice(0, 2);
          if (cls.length) seg += "." + cls.map(cssEscape).join(".");
        }
        const parent = cur.parentElement;
        if (parent) {
          const sameTag = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
          if (sameTag.length > 1) seg += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
        }
        parts.unshift(seg);
        cur = parent;
        depth += 1;
      }
      return parts.join(" > ") || el.tagName.toLowerCase();
    }

    function cleanText(s, maxLen) {
      const t = String(s || "").replace(/\\s+/g, " ").trim();
      return t.length > maxLen ? t.slice(0, maxLen - 1) + "…" : t;
    }

    function labelledByText(el) {
      const ids = (el.getAttribute("aria-labelledby") || "").trim().split(/\\s+/).filter(Boolean);
      if (ids.length === 0) return "";
      const parts = [];
      for (const id of ids) {
        const ref = document.getElementById(id);
        if (ref) {
          const txt = cleanText(ref.textContent || "", 60);
          if (txt) parts.push(txt);
        }
      }
      return parts.join(" ");
    }

    function associatedLabel(el) {
      if (el.labels && el.labels.length > 0) {
        const txt = cleanText(Array.from(el.labels).map((l) => l.textContent || "").join(" "), 80);
        if (txt) return txt;
      }
      const id = el.id;
      if (id) {
        const lbl = document.querySelector('label[for="' + cssEscape(id) + '"]');
        if (lbl) return cleanText(lbl.textContent || "", 80);
      }
      return "";
    }

    function elementRole(el) {
      const explicit = (el.getAttribute("role") || "").trim().toLowerCase();
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === "a") return "link";
      if (tag === "button" || tag === "summary") return "button";
      if (tag === "textarea") return "textbox";
      if (tag === "select") return "combobox";
      if (tag === "input") {
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (type === "button" || type === "submit" || type === "reset") return "button";
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "search") return "searchbox";
        if (type === "file") return "file_input";
        return "textbox";
      }
      if (el.isContentEditable) return "textbox";
      return tag;
    }

    function elementName(el) {
      const aria = cleanText(el.getAttribute("aria-label") || "", 90);
      if (aria) return aria;
      const lby = labelledByText(el);
      if (lby) return lby;
      const lbl = associatedLabel(el);
      if (lbl) return lbl;
      const tag = el.tagName.toLowerCase();
      if (tag === "input") {
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (type === "button" || type === "submit" || type === "reset") {
          const val = cleanText(el.value || "", 80);
          if (val) return val;
        }
        const ph = cleanText(el.getAttribute("placeholder") || "", 80);
        if (ph) return ph;
      }
      if (tag === "textarea") {
        const ph = cleanText(el.getAttribute("placeholder") || "", 80);
        if (ph) return ph;
      }
      const title = cleanText(el.getAttribute("title") || "", 80);
      const inner = cleanText(el.innerText || el.textContent || "", 90);
      if (inner) return inner;
      if (title) return title;
      const img = el.querySelector && el.querySelector("img[alt], svg[aria-label]");
      if (img) {
        const alt = cleanText(img.getAttribute("alt") || img.getAttribute("aria-label") || "", 80);
        if (alt) return alt;
      }
      return "";
    }

    function isVisibleRect(r, cs) {
      if (r.width < 2 || r.height < 2) return false;
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") <= 0.01) return false;
      if (r.bottom < -12 || r.top > vh + 12 || r.right < -12 || r.left > vw + 12) return false;
      return true;
    }

    function isInteractive(el, cs) {
      const tag = el.tagName.toLowerCase();
      if (tag === "input" && (el.getAttribute("type") || "").toLowerCase() === "hidden") return false;
      if (tag === "a" && !el.hasAttribute("href") && !el.hasAttribute("onclick") && cs.cursor !== "pointer") return false;
      if (INTERACTIVE_TAGS.has(tag)) return true;
      const role = (el.getAttribute("role") || "").trim().toLowerCase();
      if (role && INTERACTIVE_ROLES.has(role)) return true;
      if (el.isContentEditable && (!el.parentElement || !el.parentElement.isContentEditable)) return true;
      const tabIndexAttr = el.getAttribute("tabindex");
      if (tabIndexAttr !== null && Number(tabIndexAttr) >= 0) return true;
      if (cs.cursor === "pointer" && el.childElementCount <= 4) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= vw * 0.85 && rect.height <= 140) {
          const hasInteractiveChild = el.querySelector && el.querySelector("a[href], button, input, textarea, select, [role='button'], [role='link']");
          if (!hasInteractiveChild) return true;
        }
      }
      return false;
    }

    const elements = [];
    let totalFound = 0;
    let nextId = cfg.startId;
    const activeEl = document.activeElement;

    function visitNode(root) {
      const stack = [];
      const children = root.children ? Array.from(root.children) : [];
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);

      while (stack.length > 0) {
        const el = stack.pop();
        if (!el || el.nodeType !== 1) continue;
        const tag = el.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) continue;
        if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") continue;

        let cs;
        try { cs = getComputedStyle(el); } catch { continue; }
        if (cs.display === "none" || cs.visibility === "hidden") continue;

        if (isInteractive(el, cs)) {
          const r = el.getBoundingClientRect();
          if (isVisibleRect(r, cs)) {
            totalFound += 1;
            if (elements.length < cfg.maxElements) {
              const id = nextId++;
              tableMap.set(id, el);
              const inputType = tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : "";
              const isPassword = tag === "input" && inputType === "password";
              const role = elementRole(el);
              const name = elementName(el);
              const item = {
                id,
                role,
                name,
                tag,
                frameId: cfg.frameId,
                selector: buildSelector(el),
                frame: {
                  x: Math.round(r.left + cfg.offsetX),
                  y: Math.round(r.top + cfg.offsetY),
                  width: Math.round(r.width),
                  height: Math.round(r.height),
                },
                center: {
                  x: Math.round(r.left + r.width / 2 + cfg.offsetX),
                  y: Math.round(r.top + r.height / 2 + cfg.offsetY),
                },
              };
              if (isPassword) {
                item.protected = true;
                if (typeof el.value === "string" && el.value.length > 0) item.passwordPresent = true;
              } else if (tag === "input" || tag === "textarea") {
                const v = cleanText(el.value || "", 80);
                if (v) item.value = v;
                const ph = cleanText(el.getAttribute("placeholder") || "", 60);
                if (ph) item.placeholder = ph;
              } else if (tag === "select") {
                const opt = el.selectedOptions && el.selectedOptions[0];
                const v = cleanText((opt && opt.textContent) || el.value || "", 60);
                if (v) item.value = v;
              } else if (el.isContentEditable) {
                const v = cleanText(el.textContent || "", 80);
                if (v) item.value = v;
              }
              if (tag === "a") {
                const href = el.getAttribute("href");
                if (href && !href.startsWith("javascript:")) item.href = cleanText(href, 120);
              }
              if (el.disabled || el.getAttribute("aria-disabled") === "true") item.disabled = true;
              if (el === activeEl) item.focused = true;
              if (inputType === "checkbox" || inputType === "radio") {
                item.checked = Boolean(el.checked);
              } else if (el.hasAttribute("aria-checked")) {
                item.checked = el.getAttribute("aria-checked") === "true";
              }
              if (el.hasAttribute("aria-expanded")) {
                item.expanded = el.getAttribute("aria-expanded") === "true";
              }
              if (el.hasAttribute("aria-selected")) {
                item.selected = el.getAttribute("aria-selected") === "true";
              }
              elements.push(item);
            }
          }
        }

        if (el.shadowRoot) visitNode(el.shadowRoot);
        const kids = el.children;
        if (kids && kids.length > 0) {
          for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
        }
      }
    }

    if (document.body) visitNode(document.body);
    else if (document.documentElement) visitNode(document.documentElement);

    let textDigest = "";
    if (cfg.collectText && document.body) {
      const blocks = [];
      const seen = new Set();
      let chars = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && chars < cfg.maxTextChars) {
        const raw = (node.nodeValue || "").replace(/\\s+/g, " ").trim();
        if (raw.length < 2) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        const pTag = parent.tagName.toLowerCase();
        if (SKIP_TAGS.has(pTag)) continue;
        let cs;
        try { cs = getComputedStyle(parent); } catch { continue; }
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") <= 0.01) continue;
        const r = parent.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > vh + 120) continue;
        if (seen.has(raw)) continue;
        seen.add(raw);
        const prefix = /^h[1-3]$/.test(pTag) ? "## " : "";
        const line = prefix + raw;
        blocks.push(line);
        chars += line.length + 1;
      }
      textDigest = blocks.join("\\n");
      if (textDigest.length > cfg.maxTextChars) {
        textDigest = textDigest.slice(0, cfg.maxTextChars) + "…";
      }
    }

    return {
      url: location.href,
      title: document.title || "",
      viewport: { width: vw, height: vh },
      scroll: { x: scrollX, y: scrollY, maxY },
      elements,
      totalFound,
      nextId,
      textDigest,
    };
  })()`;
}

export async function captureCleanPagePngDataUrl(
  webContents: WebContents,
): Promise<string | null> {
  if (!webContents || webContents.isDestroyed()) return null;
  try {
    const img = await webContents.capturePage();
    if (img.isEmpty()) return null;
    const png = img.toPNG();
    if (png.byteLength === 0) return null;
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return null;
  }
}

async function captureSavedScreenshot(
  webContents: WebContents,
  cacheDir: string,
): Promise<BrowserCapturedScreenshot | undefined> {
  if (!webContents || webContents.isDestroyed()) return undefined;
  try {
    let img = await webContents.capturePage();
    if (img.isEmpty()) return undefined;
    const orig = img.getSize();
    const maxEdge = Math.max(orig.width, orig.height);
    if (maxEdge > SCREENSHOT_MAX_EDGE) {
      const scale = SCREENSHOT_MAX_EDGE / maxEdge;
      img = img.resize({
        width: Math.max(1, Math.round(orig.width * scale)),
        height: Math.max(1, Math.round(orig.height * scale)),
        quality: "good",
      });
    }
    const size = img.getSize();
    const jpeg = img.toJPEG(SCREENSHOT_JPEG_QUALITY);
    if (jpeg.byteLength === 0) return undefined;
    await mkdir(cacheDir, { recursive: true });
    const filePath = join(cacheDir, `browser-${Date.now()}-${randomUUID().slice(0, 8)}.jpg`);
    await writeFile(filePath, jpeg);
    return {
      path: filePath,
      bytes: jpeg.byteLength,
      width: size.width,
      height: size.height,
      mimeType: "image/jpeg",
    };
  } catch {
    return undefined;
  }
}

export async function captureBrowserSnapshot(
  webContents: WebContents,
  options: {
    tabId: string;
    tableId: string;
    maxElements?: number;
    maxTextChars?: number;
    includeScreenshot?: boolean;
    screenshotCacheDir?: string;
  },
): Promise<BrowserPageSnapshot> {
  const startedAt = performance.now();
  const maxElements = Math.max(10, Math.min(240, options.maxElements ?? DEFAULT_MAX_ELEMENTS));
  const maxTextChars = Math.max(400, Math.min(8000, options.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS));

  const frames = await collectAccessibleFrames(webContents);
  const allElements: BrowserSnapshotElement[] = [];
  let totalFound = 0;
  let nextId = 1;
  let mainMeta = {
    url: webContents.getURL(),
    title: webContents.getTitle(),
    viewport: { width: 1024, height: 768 },
    scroll: { x: 0, y: 0, maxY: 0 },
    textDigest: "",
  };

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]!;
    const remaining = Math.max(0, maxElements - allElements.length);
    if (i > 0 && remaining === 0) break;

    const evalRes = await evaluateInIsolatedWorld<{
      url: string;
      title: string;
      viewport: { width: number; height: number };
      scroll: { x: number; y: number; maxY: number };
      elements: BrowserSnapshotElement[];
      totalFound: number;
      nextId: number;
      textDigest: string;
    }>(
      webContents,
      frame.frameId,
      buildSnapshotScript({
        tableId: options.tableId,
        frameId: frame.frameId,
        startId: nextId,
        offsetX: frame.offsetX,
        offsetY: frame.offsetY,
        maxElements: remaining,
        maxTextChars,
        collectText: i === 0,
      }),
    );

    if (!evalRes.ok || !evalRes.value) continue;
    const data = evalRes.value;
    if (i === 0) {
      mainMeta = {
        url: data.url || webContents.getURL(),
        title: data.title || webContents.getTitle(),
        viewport: data.viewport,
        scroll: data.scroll,
        textDigest: data.textDigest,
      };
    }
    totalFound += data.totalFound;
    nextId = data.nextId;
    for (const el of data.elements) {
      allElements.push(el);
    }
  }

  const screenshot =
    options.includeScreenshot && options.screenshotCacheDir
      ? await captureSavedScreenshot(webContents, options.screenshotCacheDir)
      : undefined;

  return {
    tabId: options.tabId,
    tableId: options.tableId,
    url: mainMeta.url,
    title: mainMeta.title,
    viewport: mainMeta.viewport,
    scroll: mainMeta.scroll,
    elements: allElements,
    totalFound,
    truncated: totalFound > allElements.length,
    textDigest: mainMeta.textDigest,
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
    ...(screenshot ? { screenshot } : {}),
  };
}

type ResolvedTarget = {
  x: number;
  y: number;
  rect: BrowserRect;
  frameId: string;
  tag: string;
  name: string;
  protected: boolean;
  editable: boolean;
};

async function resolveElementTarget(
  webContents: WebContents,
  input: { ref?: BrowserElementRef; selector?: string; allowedOrigin?: string },
): Promise<{ ok: true; target: ResolvedTarget } | { ok: false; error: string }> {
  const frames = await collectAccessibleFrames(webContents);

  for (const frame of frames) {
    if (input.allowedOrigin && frame.url && frame.url !== "about:blank") {
      if (normalizeSavedLoginOrigin(frame.url) !== input.allowedOrigin) continue;
    }
    const expr = `(() => {
      const ref = ${JSON.stringify(input.ref ?? null)};
      const selector = ${JSON.stringify(input.selector ?? null)};
      const offsetX = ${frame.offsetX};
      const offsetY = ${frame.offsetY};

      function deepQuery(root, sel) {
        try {
          const hit = root.querySelector(sel);
          if (hit) return hit;
        } catch {
          return null;
        }
        const all = root.querySelectorAll("*");
        for (const el of all) {
          if (el.shadowRoot) {
            const inner = deepQuery(el.shadowRoot, sel);
            if (inner) return inner;
          }
        }
        return null;
      }

      let el = null;
      if (ref) {
        const store = globalThis.__larryBrowserTables;
        const map = store && store.tables && store.tables[ref.table_id];
        if (!map) return { status: "table_missing" };
        el = map.get(ref.id) || null;
        if (!el) return { status: "not_in_frame" };
        if (!el.isConnected) return { status: "stale" };
      } else if (selector) {
        el = deepQuery(document, selector);
        if (!el) return { status: "not_in_frame" };
      } else {
        return { status: "missing_locator" };
      }

      const r0 = el.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth || 1;
      const vh = window.innerHeight || document.documentElement.clientHeight || 1;
      if (r0.top < 0 || r0.bottom > vh || r0.left < 0 || r0.right > vw) {
        try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
      }
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return { status: "hidden" };
      const tag = el.tagName.toLowerCase();
      const inputType = tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : "";
      const isProtected = tag === "input" && inputType === "password";
      const editable =
        tag === "textarea" ||
        el.isContentEditable ||
        (tag === "input" && !["button", "submit", "reset", "checkbox", "radio", "file", "hidden", "image"].includes(inputType));
      const label = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || tag).replace(/\\s+/g, " ").trim().slice(0, 48);
      return {
        status: "ok",
        x: Math.round(r.left + r.width / 2 + offsetX),
        y: Math.round(r.top + r.height / 2 + offsetY),
        rect: {
          x: Math.round(r.left + offsetX),
          y: Math.round(r.top + offsetY),
          w: Math.round(r.width),
          h: Math.round(r.height),
        },
        tag,
        name: label,
        protected: isProtected,
        editable,
      };
    })()`;

    const res = await evaluateInIsolatedWorld<{
      status: string;
      x?: number;
      y?: number;
      rect?: BrowserRect;
      tag?: string;
      name?: string;
      protected?: boolean;
      editable?: boolean;
    }>(webContents, frame.frameId, expr);

    if (!res.ok || !res.value) continue;
    if (res.value.status === "ok" && typeof res.value.x === "number" && typeof res.value.y === "number" && res.value.rect) {
      return {
        ok: true,
        target: {
          x: res.value.x,
          y: res.value.y,
          rect: res.value.rect,
          frameId: frame.frameId,
          tag: res.value.tag ?? "element",
          name: res.value.name ?? "",
          protected: Boolean(res.value.protected),
          editable: Boolean(res.value.editable),
        },
      };
    }
    if (res.value.status === "stale") {
      return {
        ok: false,
        error: "Element ref is stale (page DOM changed). Call browser_snapshot to refresh refs.",
      };
    }
    if (res.value.status === "hidden") {
      return {
        ok: false,
        error: "Target element is currently hidden or zero-sized.",
      };
    }
  }

  return {
    ok: false,
    error: input.ref
      ? `Element ref #${input.ref.id} in table ${input.ref.table_id} not found. Call browser_snapshot for fresh refs.`
      : `Selector "${input.selector ?? ""}" matched no visible element.`,
  };
}

type KeySpec = {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
};

const SPECIAL_KEYS: Record<string, KeySpec> = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
};

function resolveKeySpec(rawKey: string): KeySpec {
  const lower = rawKey.trim().toLowerCase();
  const special = SPECIAL_KEYS[lower];
  if (special) return special;
  if (/^f([1-9]|1[0-2])$/.test(lower)) {
    const n = Number(lower.slice(1));
    return { key: `F${n}`, code: `F${n}`, windowsVirtualKeyCode: 111 + n };
  }
  const ch = rawKey.length === 1 ? rawKey : rawKey.trim()[0] ?? " ";
  const upper = ch.toUpperCase();
  const vk = upper.charCodeAt(0);
  const code = /^[A-Z]$/.test(upper)
    ? `Key${upper}`
    : /^[0-9]$/.test(upper)
      ? `Digit${upper}`
      : "";
  return { key: ch, code, windowsVirtualKeyCode: vk, text: ch };
}

function modifierBitmask(
  modifiers: readonly ("cmd" | "ctrl" | "alt" | "shift" | "meta")[] | undefined,
): number {
  let mask = 0;
  for (const mod of modifiers ?? []) {
    if (mod === "alt") mask |= 1;
    else if (mod === "ctrl") mask |= 2;
    else if (mod === "meta") mask |= 4;
    else if (mod === "shift") mask |= 8;
    else if (mod === "cmd") mask |= process.platform === "darwin" ? 4 : 2;
  }
  return mask;
}

export async function dispatchCdpKeyPress(
  webContents: WebContents,
  key: string,
  modifiers?: readonly ("cmd" | "ctrl" | "alt" | "shift" | "meta")[],
): Promise<void> {
  const spec = resolveKeySpec(key);
  const mask = modifierBitmask(modifiers);
  await sendCdp(webContents, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
    modifiers: mask,
    ...(spec.text && mask === 0 ? { text: spec.text, unmodifiedText: spec.text } : {}),
  });
  await sendCdp(webContents, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
    modifiers: mask,
  });
}

export async function dispatchCdpWheel(
  webContents: WebContents,
  x: number,
  y: number,
  deltaX: number,
  deltaY: number,
): Promise<void> {
  await sendCdp(webContents, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: Math.round(x),
    y: Math.round(y),
    deltaX: Math.round(deltaX),
    deltaY: Math.round(deltaY),
  });
}

function delayAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function executeBrowserStep(
  webContents: WebContents,
  step: Exclude<BrowserBatchStep, { action: "handoff" | "fill_login" }>,
  options: {
    onVisual?: CdpVisualCallback;
    signal?: AbortSignal;
    assertUploadPaths?: (paths: string[]) => void;
  } = {},
): Promise<{ ok: true; detail?: string; x?: number; y?: number } | { ok: false; error: string }> {
  if (options.signal?.aborted) {
    return { ok: false, error: "Aborted" };
  }

  switch (step.action) {
    case "click": {
      let x = step.x;
      let y = step.y;
      let label = "";
      if (step.ref || step.selector) {
        const resolved = await resolveElementTarget(webContents, {
          ...(step.ref ? { ref: step.ref } : {}),
          ...(step.selector ? { selector: step.selector } : {}),
        });
        if (!resolved.ok) return resolved;
        x = resolved.target.x;
        y = resolved.target.y;
        label = resolved.target.name;
      }
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
        return { ok: false, error: "click requires ref, selector, or finite x/y coordinates." };
      }
      const button = step.button ?? "left";
      const clicks = step.clicks ?? 1;
      options.onVisual?.({ x, y, clicking: false, ...(label ? { label } : {}) });
      await sendCdp(webContents, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
      });
      await delayAbortable(55, options.signal);
      options.onVisual?.({ x, y, clicking: true, ...(label ? { label } : {}) });
      for (let c = 1; c <= clicks; c += 1) {
        await sendCdp(webContents, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button,
          clickCount: c,
        });
        await sendCdp(webContents, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button,
          clickCount: c,
        });
      }
      return { ok: true, x, y, ...(label ? { detail: label } : {}) };
    }

    case "hover": {
      let x = step.x;
      let y = step.y;
      let label = "";
      if (step.ref || step.selector) {
        const resolved = await resolveElementTarget(webContents, {
          ...(step.ref ? { ref: step.ref } : {}),
          ...(step.selector ? { selector: step.selector } : {}),
        });
        if (!resolved.ok) return resolved;
        x = resolved.target.x;
        y = resolved.target.y;
        label = resolved.target.name;
      }
      if (typeof x !== "number" || typeof y !== "number") {
        return { ok: false, error: "hover requires ref, selector, or x/y." };
      }
      options.onVisual?.({ x, y, clicking: false, ...(label ? { label } : {}) });
      await sendCdp(webContents, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
      });
      return { ok: true, x, y, ...(label ? { detail: label } : {}) };
    }

    case "type": {
      let x: number | undefined;
      let y: number | undefined;
      if (step.ref || step.selector) {
        const resolved = await resolveElementTarget(webContents, {
          ...(step.ref ? { ref: step.ref } : {}),
          ...(step.selector ? { selector: step.selector } : {}),
        });
        if (!resolved.ok) return resolved;
        if (resolved.target.protected) {
          return {
            ok: false,
            error:
              'Refused to type into a password field. Use action="fill_login" if a saved login is available for this site, or use a handoff step so the user can enter credentials directly.',
          };
        }
        x = resolved.target.x;
        y = resolved.target.y;
        options.onVisual?.({
          x,
          y,
          clicking: false,
          label: resolved.target.name || "input",
        });
        await sendCdp(webContents, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await delayAbortable(45, options.signal);
        options.onVisual?.({
          x,
          y,
          clicking: true,
          label: resolved.target.name || "input",
        });
        await sendCdp(webContents, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await sendCdp(webContents, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      } else {
        // Verify currently focused element is not a password field.
        const mainId = await getMainFrameId(webContents);
        const focusedCheck = await evaluateInIsolatedWorld<{ protected: boolean }>(
          webContents,
          mainId,
          `(() => {
            const el = document.activeElement;
            const isPw = Boolean(el && el.tagName && el.tagName.toLowerCase() === "input" && (el.getAttribute("type") || "").toLowerCase() === "password");
            return { protected: isPw };
          })()`,
        );
        if (focusedCheck.ok && focusedCheck.value?.protected) {
          return {
            ok: false,
            error:
              'Focused element is a password field. Use action="fill_login" if a saved login is available for this site, or use a handoff step so the user can sign in directly.',
          };
        }
      }

      if (step.clear) {
        await dispatchCdpKeyPress(webContents, "a", ["cmd"]);
        await dispatchCdpKeyPress(webContents, "Backspace");
      }
      if (step.text.length > 0) {
        await sendCdp(webContents, "Input.insertText", { text: step.text });
      }
      if (step.submit) {
        await dispatchCdpKeyPress(webContents, "Enter");
      }
      return {
        ok: true,
        ...(x !== undefined ? { x } : {}),
        ...(y !== undefined ? { y } : {}),
        detail: `${step.text.length} chars${step.submit ? " + Enter" : ""}`,
      };
    }

    case "press": {
      await dispatchCdpKeyPress(webContents, step.key, step.modifiers);
      return {
        ok: true,
        detail: step.modifiers?.length ? `${step.modifiers.join("+")}+${step.key}` : step.key,
      };
    }

    case "select": {
      if (!step.ref && !step.selector) {
        return { ok: false, error: "select requires ref or selector." };
      }
      const resolved = await resolveElementTarget(webContents, {
        ...(step.ref ? { ref: step.ref } : {}),
        ...(step.selector ? { selector: step.selector } : {}),
      });
      if (!resolved.ok) return resolved;
      options.onVisual?.({
        x: resolved.target.x,
        y: resolved.target.y,
        clicking: true,
        label: resolved.target.name,
      });
      const expr = `(() => {
        const ref = ${JSON.stringify(step.ref ?? null)};
        const selector = ${JSON.stringify(step.selector ?? null)};
        const wantVal = ${JSON.stringify(step.value ?? null)};
        const wantLabel = ${JSON.stringify(step.label ?? null)};
        let el = null;
        if (ref) {
          const map = globalThis.__larryBrowserTables?.tables?.[ref.table_id];
          el = map ? map.get(ref.id) : null;
        } else if (selector) {
          el = document.querySelector(selector);
        }
        if (!el || el.tagName.toLowerCase() !== "select") {
          return { ok: false, error: "Target is not a <select> element." };
        }
        const opts = Array.from(el.options || []);
        const match = opts.find((o) =>
          (wantVal !== null && o.value === wantVal) ||
          (wantLabel !== null && (o.textContent || "").trim().toLowerCase() === wantLabel.trim().toLowerCase())
        );
        if (!match) return { ok: false, error: "Option not found in <select>." };
        el.value = match.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, selected: match.textContent?.trim() || match.value };
      })()`;
      const res = await evaluateInIsolatedWorld<{ ok: boolean; error?: string; selected?: string }>(
        webContents,
        resolved.target.frameId,
        expr,
      );
      if (!res.ok) return { ok: false, error: res.error };
      if (!res.value?.ok) return { ok: false, error: res.value?.error ?? "select failed" };
      return {
        ok: true,
        x: resolved.target.x,
        y: resolved.target.y,
        ...(res.value.selected ? { detail: res.value.selected } : {}),
      };
    }

    case "scroll": {
      if (step.ref || step.selector) {
        const resolved = await resolveElementTarget(webContents, {
          ...(step.ref ? { ref: step.ref } : {}),
          ...(step.selector ? { selector: step.selector } : {}),
        });
        if (!resolved.ok) return resolved;
        return {
          ok: true,
          x: resolved.target.x,
          y: resolved.target.y,
          detail: `scrolled to ${resolved.target.name || resolved.target.tag}`,
        };
      }
      const mainId = await getMainFrameId(webContents);
      if (step.direction === "top" || step.direction === "bottom") {
        await evaluateInIsolatedWorld(
          webContents,
          mainId,
          step.direction === "top"
            ? "window.scrollTo({ top: 0, behavior: 'instant' })"
            : "window.scrollTo({ top: document.documentElement.scrollHeight || document.body.scrollHeight || 0, behavior: 'instant' })",
        );
        return { ok: true, detail: `scrolled to ${step.direction}` };
      }
      const dx = step.delta_x ?? 0;
      const dy =
        step.delta_y !== undefined
          ? step.delta_y
          : step.direction === "up"
            ? -480
            : 480;
      const vp = await evaluateInIsolatedWorld<{ w: number; h: number }>(
        webContents,
        mainId,
        "({ w: window.innerWidth || 800, h: window.innerHeight || 600 })",
      );
      const cx = Math.round((vp.ok ? vp.value.w : 800) / 2);
      const cy = Math.round((vp.ok ? vp.value.h : 600) / 2);
      await dispatchCdpWheel(webContents, cx, cy, dx, dy);
      return { ok: true, x: cx, y: cy, detail: `wheel (${dx}, ${dy})` };
    }

    case "wait_for": {
      const timeoutMs = Math.max(250, Math.min(20_000, Math.round((step.timeout_s ?? 5) * 1000)));
      if (step.until === "ms") {
        const waitMs = Math.max(50, Math.min(10_000, Math.round(step.ms ?? 500)));
        await delayAbortable(waitMs, options.signal);
        return { ok: true, detail: `${waitMs}ms` };
      }
      const deadline = Date.now() + timeoutMs;
      while (Date.now() <= deadline) {
        if (options.signal?.aborted) return { ok: false, error: "Aborted" };
        if (step.until === "url_includes") {
          const needle = (step.url ?? "").trim();
          if (!needle || webContents.getURL().includes(needle)) {
            return { ok: true, detail: webContents.getURL() };
          }
        } else if (step.until === "network_idle") {
          if (!webContents.isLoading()) {
            await delayAbortable(250, options.signal);
            if (!webContents.isLoading()) return { ok: true, detail: "page idle" };
          }
        } else {
          const mainId = await getMainFrameId(webContents);
          const checkExpr =
            step.until === "selector"
              ? `Boolean(document.querySelector(${JSON.stringify(step.selector ?? "")}))`
              : `(() => {
                  const needle = ${JSON.stringify((step.text ?? "").toLowerCase())};
                  if (!needle) return true;
                  return (document.body?.innerText || "").toLowerCase().includes(needle);
                })()`;
          const res = await evaluateInIsolatedWorld<boolean>(webContents, mainId, checkExpr);
          if (res.ok && res.value === true) {
            const detail = step.until === "selector" ? step.selector : step.text;
            return {
              ok: true,
              ...(detail ? { detail } : {}),
            };
          }
        }
        await delayAbortable(WAIT_POLL_MS, options.signal);
      }
      return {
        ok: false,
        error: `wait_for (${step.until}) timed out after ${Math.round(timeoutMs / 1000)}s.`,
      };
    }

    case "upload_file": {
      if (!step.ref && !step.selector) {
        return { ok: false, error: "upload_file requires ref or selector pointing to an <input type='file'>." };
      }
      if (!Array.isArray(step.paths) || step.paths.length === 0) {
        return { ok: false, error: "upload_file requires at least one file path." };
      }
      options.assertUploadPaths?.(step.paths);
      const mainId = await getMainFrameId(webContents);
      const contextId = await createIsolatedWorldContextId(webContents, mainId);
      const expr = `(() => {
        const ref = ${JSON.stringify(step.ref ?? null)};
        const selector = ${JSON.stringify(step.selector ?? null)};
        let el = null;
        if (ref) {
          el = globalThis.__larryBrowserTables?.tables?.[ref.table_id]?.get(ref.id) || null;
        } else if (selector) {
          el = document.querySelector(selector);
        }
        return el;
      })()`;
      const evalObj = await sendCdp<{ result?: { objectId?: string; subtype?: string } }>(
        webContents,
        "Runtime.evaluate",
        { expression: expr, contextId, returnByValue: false },
      );
      const objectId = evalObj.result?.objectId;
      if (!objectId) {
        return { ok: false, error: "File input element not found." };
      }
      const described = await sendCdp<{ node?: { backendNodeId?: number } }>(
        webContents,
        "DOM.describeNode",
        { objectId },
      );
      const backendNodeId = described.node?.backendNodeId;
      if (typeof backendNodeId !== "number") {
        return { ok: false, error: "Unable to resolve DOM node for file input." };
      }
      await sendCdp(webContents, "DOM.setFileInputFiles", {
        backendNodeId,
        files: step.paths,
      });
      return { ok: true, detail: `${step.paths.length} file(s)` };
    }
  }
}

type DiscoveredLoginField = {
  x: number;
  y: number;
  frameId: string;
  label: string;
};

type DiscoveredLoginTargets = {
  account: DiscoveredLoginField | null;
  password: DiscoveredLoginField | null;
  submit: DiscoveredLoginField | null;
};

async function discoverLoginTargetsInSameOriginFrames(
  webContents: WebContents,
  expectedOrigin: string,
): Promise<DiscoveredLoginTargets> {
  const frames = await collectAccessibleFrames(webContents);
  let fallbackAccount: DiscoveredLoginField | null = null;
  let fallbackSubmit: DiscoveredLoginField | null = null;

  for (const frame of frames) {
    if (frame.url && frame.url !== "about:blank") {
      const frameOrigin = normalizeSavedLoginOrigin(frame.url);
      if (frameOrigin !== expectedOrigin) continue;
    }

    const expr = `(() => {
      const offsetX = ${frame.offsetX};
      const offsetY = ${frame.offsetY};
      const OTP_RE = /\\b(otp|totp|2fa|mfa|pin|captcha|verify|verification|sms|passcode|one[-_ ]?time)\\b|验证码|动态码|短信码|安全码/i;
      const ACCOUNT_RE = /\\b(user(name)?|e?mail|login|account|identifier|phone|mobile|member|uid|handle|passport)\\b|账号|帐号|邮箱|手机|用户名|登录名/i;
      const SUBMIT_RE = /\\b(log\\s*in|sign\\s*in|submit|continue|next|enter|confirm)\\b|登录|登陆|提交|下一步|继续/i;

      function hints(el) {
        const parts = [
          el.getAttribute("autocomplete") || "",
          el.getAttribute("name") || "",
          el.id || "",
          el.getAttribute("placeholder") || "",
          el.getAttribute("aria-label") || "",
        ];
        if (el.labels && el.labels.length > 0) {
          for (const lbl of Array.from(el.labels)) {
            if (lbl.textContent) parts.push(lbl.textContent);
          }
        }
        return parts.join(" ").trim();
      }

      function isVisible(el) {
        if (!el || !el.isConnected || el.disabled) return false;
        if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
        let cs;
        try { cs = getComputedStyle(el); } catch { return false; }
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") <= 0.01) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 2 && r.height >= 2;
      }

      function isOtp(el) {
        const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
        if (ac.includes("one-time-code")) return true;
        return OTP_RE.test(hints(el));
      }

      function collectDeep(root, predicate, out = []) {
        const all = root.querySelectorAll("*");
        for (const el of all) {
          if (predicate(el)) out.push(el);
          if (el.shadowRoot) collectDeep(el.shadowRoot, predicate, out);
        }
        return out;
      }

      function toPoint(el, fallbackLabel) {
        if (!el) return null;
        try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return null;
        const label = (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || fallbackLabel || "").replace(/\\s+/g, " ").trim().slice(0, 48);
        return {
          x: Math.round(r.left + r.width / 2 + offsetX),
          y: Math.round(r.top + r.height / 2 + offsetY),
          label,
        };
      }

      function findScope(el) {
        const form = el.closest && el.closest("form");
        if (form) return form;
        let cur = el.parentElement;
        for (let d = 0; d < 6 && cur; d += 1) {
          const hasBtn = cur.querySelector && cur.querySelector('button, input[type="submit"], [role="button"]');
          if (hasBtn) return cur;
          cur = cur.parentElement;
        }
        return document;
      }

      function isAccountInput(el) {
        if (el.tagName.toLowerCase() !== "input" || !isVisible(el)) return false;
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (!["text", "email", "tel", ""].includes(type)) return false;
        if (el.getAttribute("role") === "searchbox" || isOtp(el)) return false;
        if (type === "email") return true;
        const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
        if (ac.includes("username") || ac.includes("email")) return true;
        return ACCOUNT_RE.test(hints(el));
      }

      function findSubmitInScope(scope) {
        const btns = collectDeep(scope, (el) => {
          const tag = el.tagName.toLowerCase();
          if (!isVisible(el)) return false;
          if (tag === "button") return true;
          if (tag === "input" && ["submit", "button"].includes((el.getAttribute("type") || "").toLowerCase())) return true;
          if (el.getAttribute("role") === "button") return true;
          return false;
        });
        const explicitSubmit = btns.find((b) => {
          const tag = b.tagName.toLowerCase();
          const type = (b.getAttribute("type") || "").toLowerCase();
          return (tag === "input" && type === "submit") || (tag === "button" && type === "submit");
        });
        if (explicitSubmit) return explicitSubmit;
        return btns.find((b) => {
          const label = (b.getAttribute("aria-label") || b.textContent || b.value || "").trim();
          return SUBMIT_RE.test(label);
        }) || null;
      }

      const passwords = collectDeep(document, (el) =>
        el.tagName.toLowerCase() === "input" &&
        (el.getAttribute("type") || "").toLowerCase() === "password" &&
        !isOtp(el) &&
        isVisible(el)
      );

      if (passwords.length > 0) {
        const pw = passwords[0];
        const scope = findScope(pw);
        const inputs = collectDeep(scope, (el) => el.tagName.toLowerCase() === "input" && isVisible(el));
        const pwIdx = inputs.indexOf(pw);
        const before = pwIdx >= 0 ? inputs.slice(0, pwIdx) : inputs;
        let acc = null;
        for (let i = before.length - 1; i >= 0; i -= 1) {
          if (isAccountInput(before[i])) { acc = before[i]; break; }
        }
        if (!acc) {
          for (let i = before.length - 1; i >= 0; i -= 1) {
            const el = before[i];
            const type = (el.getAttribute("type") || "text").toLowerCase();
            if (["text", "email", "tel", ""].includes(type) && !isOtp(el) && el.getAttribute("role") !== "searchbox") {
              acc = el;
              break;
            }
          }
        }
        const submit = findSubmitInScope(scope);
        return {
          account: toPoint(acc, "Account"),
          password: toPoint(pw, "Password"),
          submit: toPoint(submit, "Sign in"),
        };
      }

      // Two-step login step 1: no password field yet, locate explicit account/email field
      const accounts = collectDeep(document, isAccountInput);
      if (accounts.length > 0) {
        const acc = accounts[0];
        const scope = findScope(acc);
        const submit = findSubmitInScope(scope);
        return {
          account: toPoint(acc, "Account"),
          password: null,
          submit: toPoint(submit, "Continue"),
        };
      }
      return { account: null, password: null, submit: null };
    })()`;

    const res = await evaluateInIsolatedWorld<{
      account: { x: number; y: number; label: string } | null;
      password: { x: number; y: number; label: string } | null;
      submit: { x: number; y: number; label: string } | null;
    }>(webContents, frame.frameId, expr);

    if (!res.ok || !res.value) continue;
    const { account, password, submit } = res.value;
    if (password) {
      return {
        account: account ? { ...account, frameId: frame.frameId } : null,
        password: { ...password, frameId: frame.frameId },
        submit: submit ? { ...submit, frameId: frame.frameId } : null,
      };
    }
    if (account && !fallbackAccount) {
      fallbackAccount = { ...account, frameId: frame.frameId };
      fallbackSubmit = submit ? { ...submit, frameId: frame.frameId } : null;
    }
  }

  return {
    account: fallbackAccount,
    password: null,
    submit: fallbackSubmit,
  };
}

async function focusAndInsertViaCdp(
  webContents: WebContents,
  target: { x: number; y: number; frameId: string; label: string },
  text: string,
  options: {
    requirePasswordFocused?: boolean;
    expectedOrigin: string;
    onVisual?: CdpVisualCallback;
    signal?: AbortSignal;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (normalizeSavedLoginOrigin(webContents.getURL()) !== options.expectedOrigin) {
    return { ok: false, error: "Page origin changed during login fill." };
  }
  options.onVisual?.({ x: target.x, y: target.y, clicking: false, label: target.label });
  await sendCdp(webContents, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: target.x,
    y: target.y,
  });
  await delayAbortable(45, options.signal);
  options.onVisual?.({ x: target.x, y: target.y, clicking: true, label: target.label });
  await sendCdp(webContents, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: target.x,
    y: target.y,
    button: "left",
    clickCount: 1,
  });
  await sendCdp(webContents, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: target.x,
    y: target.y,
    button: "left",
    clickCount: 1,
  });
  await delayAbortable(35, options.signal);

  if (options.requirePasswordFocused) {
    const check = await evaluateInIsolatedWorld<{ isPassword: boolean }>(
      webContents,
      target.frameId,
      `(() => {
        let active = document.activeElement;
        while (active && active.shadowRoot && active.shadowRoot.activeElement) {
          active = active.shadowRoot.activeElement;
        }
        const isPw = Boolean(
          active &&
          active.tagName &&
          active.tagName.toLowerCase() === "input" &&
          (active.getAttribute("type") || "").toLowerCase() === "password"
        );
        return { isPassword: isPw };
      })()`,
    );
    if (!check.ok || !check.value?.isPassword) {
      return {
        ok: false,
        error: "Could not focus the password input safely; aborted password insertion.",
      };
    }
  }

  if (normalizeSavedLoginOrigin(webContents.getURL()) !== options.expectedOrigin) {
    return { ok: false, error: "Page origin changed before inserting credentials." };
  }

  await dispatchCdpKeyPress(webContents, "a", ["cmd"]);
  await dispatchCdpKeyPress(webContents, "Backspace");
  await sendCdp(webContents, "Input.insertText", { text });
  return { ok: true };
}

export async function fillBrowserLoginViaCdp(
  webContents: WebContents,
  input: {
    expectedOrigin: string;
    account: string;
    password: string;
    accountRef?: BrowserElementRef;
    accountSelector?: string;
    passwordRef?: BrowserElementRef;
    passwordSelector?: string;
    submit?: boolean;
    onVisual?: CdpVisualCallback;
    signal?: AbortSignal;
  },
): Promise<{
  ok: true;
  filledAccount: boolean;
  filledPassword: boolean;
  submitted: boolean;
  x?: number;
  y?: number;
  detail: string;
} | { ok: false; error: string }> {
  if (input.signal?.aborted) {
    return { ok: false, error: "Aborted" };
  }
  const currentOrigin = normalizeSavedLoginOrigin(webContents.getURL());
  if (!currentOrigin || currentOrigin !== input.expectedOrigin) {
    return {
      ok: false,
      error: "Current page origin does not match saved login origin.",
    };
  }

  let accountTarget: DiscoveredLoginField | null = null;
  let passwordTarget: DiscoveredLoginField | null = null;
  let submitTarget: DiscoveredLoginField | null = null;

  if (input.accountRef || input.accountSelector) {
    const res = await resolveElementTarget(webContents, {
      ...(input.accountRef ? { ref: input.accountRef } : {}),
      ...(input.accountSelector ? { selector: input.accountSelector } : {}),
      allowedOrigin: input.expectedOrigin,
    });
    if (!res.ok) return res;
    if (res.target.protected) {
      return { ok: false, error: "account_ref/account_selector resolved to a password field." };
    }
    accountTarget = {
      x: res.target.x,
      y: res.target.y,
      frameId: res.target.frameId,
      label: res.target.name || "Account",
    };
  }

  if (input.passwordRef || input.passwordSelector) {
    const res = await resolveElementTarget(webContents, {
      ...(input.passwordRef ? { ref: input.passwordRef } : {}),
      ...(input.passwordSelector ? { selector: input.passwordSelector } : {}),
      allowedOrigin: input.expectedOrigin,
    });
    if (!res.ok) return res;
    if (!res.target.protected) {
      return {
        ok: false,
        error: "password_ref/password_selector must point to an <input type=\"password\"> field.",
      };
    }
    passwordTarget = {
      x: res.target.x,
      y: res.target.y,
      frameId: res.target.frameId,
      label: "Password",
    };
  }

  if (!accountTarget || !passwordTarget || input.submit !== false) {
    const discovered = await discoverLoginTargetsInSameOriginFrames(
      webContents,
      input.expectedOrigin,
    );
    if (!accountTarget && !input.passwordRef && !input.passwordSelector) {
      accountTarget = discovered.account;
    } else if (!accountTarget && discovered.account && discovered.password) {
      accountTarget = discovered.account;
    }
    if (!passwordTarget) {
      passwordTarget = discovered.password;
    }
    submitTarget = discovered.submit;
  }

  if (!accountTarget && !passwordTarget) {
    return {
      ok: false,
      error: "No visible login input field found on this page.",
    };
  }

  let lastX: number | undefined;
  let lastY: number | undefined;
  let filledAccount = false;
  let filledPassword = false;

  if (accountTarget) {
    const accRes = await focusAndInsertViaCdp(webContents, accountTarget, input.account, {
      expectedOrigin: input.expectedOrigin,
      ...(input.onVisual ? { onVisual: input.onVisual } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!accRes.ok) return accRes;
    filledAccount = true;
    lastX = accountTarget.x;
    lastY = accountTarget.y;
    await delayAbortable(50, input.signal);
  }

  if (passwordTarget) {
    const pwRes = await focusAndInsertViaCdp(
      webContents,
      { ...passwordTarget, label: "Password" },
      input.password,
      {
        requirePasswordFocused: true,
        expectedOrigin: input.expectedOrigin,
        ...(input.onVisual ? { onVisual: input.onVisual } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      },
    );
    if (!pwRes.ok) return pwRes;
    filledPassword = true;
    lastX = passwordTarget.x;
    lastY = passwordTarget.y;
  }

  let submitted = false;
  if (input.submit !== false) {
    await delayAbortable(60, input.signal);
    if (submitTarget) {
      input.onVisual?.({
        x: submitTarget.x,
        y: submitTarget.y,
        clicking: false,
        label: submitTarget.label || "Sign in",
      });
      await sendCdp(webContents, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: submitTarget.x,
        y: submitTarget.y,
      });
      await delayAbortable(45, input.signal);
      input.onVisual?.({
        x: submitTarget.x,
        y: submitTarget.y,
        clicking: true,
        label: submitTarget.label || "Sign in",
      });
      await sendCdp(webContents, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: submitTarget.x,
        y: submitTarget.y,
        button: "left",
        clickCount: 1,
      });
      await sendCdp(webContents, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: submitTarget.x,
        y: submitTarget.y,
        button: "left",
        clickCount: 1,
      });
      lastX = submitTarget.x;
      lastY = submitTarget.y;
      submitted = true;
    } else {
      await dispatchCdpKeyPress(webContents, "Enter");
      submitted = true;
    }
  }

  const parts: string[] = [];
  if (filledAccount && filledPassword) {
    parts.push(`filled login for ${input.account}`);
  } else if (filledPassword) {
    parts.push(`filled password for ${input.account}`);
  } else {
    parts.push(`filled account ${input.account} (no password field visible yet)`);
  }
  if (submitted) parts.push("submitted");

  return {
    ok: true,
    filledAccount,
    filledPassword,
    submitted,
    ...(lastX !== undefined ? { x: lastX } : {}),
    ...(lastY !== undefined ? { y: lastY } : {}),
    detail: parts.join(" · "),
  };
}

export async function evalBrowserExpression(
  webContents: WebContents,
  tabId: string,
  expression: string,
  timeoutMs = 5000,
): Promise<BrowserEvalResult> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let res: {
    result?: { value?: unknown; description?: string };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  };
  try {
    res = await Promise.race([
      sendCdp<{
        result?: { value?: unknown; description?: string };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>(webContents, "Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`browser_eval timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Evaluation threw an error",
    );
  }
  const value = res.result?.value;
  let serialized = "";
  try {
    serialized = JSON.stringify(value) ?? "";
  } catch {
    serialized = String(value);
  }
  const MAX_EVAL_CHARS = 16_000;
  if (serialized.length > MAX_EVAL_CHARS) {
    return {
      tabId,
      url: webContents.getURL(),
      value: `${serialized.slice(0, MAX_EVAL_CHARS)}… (truncated)`,
      truncated: true,
    };
  }
  return {
    tabId,
    url: webContents.getURL(),
    value,
  };
}

// ------------------------------------------------------------------ Zero-Pollution Annotation Inspection

const ANNOTATION_HELPERS_SOURCE = `
  function docScrollX() { return window.scrollX || document.documentElement.scrollLeft || 0; }
  function docScrollY() { return window.scrollY || document.documentElement.scrollTop || 0; }
  function viewportSize() {
    return {
      viewportW: Math.max(1, Math.round(document.documentElement.clientWidth || window.innerWidth || 1)),
      viewportH: Math.max(1, Math.round(document.documentElement.clientHeight || window.innerHeight || 1)),
    };
  }
  function cssEscape(value) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
    return String(value).replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
  }
  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-anno-name");
    if (testId) return el.tagName.toLowerCase() + '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
    if (el.id) return "#" + cssEscape(el.id);
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 4) {
      let seg = cur.tagName.toLowerCase();
      const cls = Array.from(cur.classList || []).filter((c) => c && c.length <= 36).slice(0, 2);
      if (cls.length) seg += "." + cls.map(cssEscape).join(".");
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
        if (sameTag.length > 1) seg += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
      }
      parts.unshift(seg);
      cur = parent;
      depth += 1;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  }
  function shortLabel(el) {
    const custom = el.getAttribute("data-testid") || el.getAttribute("aria-label");
    if (custom) return custom.slice(0, 48);
    if (el.id) return "#" + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = Array.from(el.classList || []).find((c) => c && c.length <= 36);
    return cls ? tag + "." + cls : tag;
  }
  function deepElementAt(x, y) {
    let el = document.elementFromPoint(x, y);
    let guard = 0;
    while (el && el.shadowRoot && guard < 6) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
      guard += 1;
    }
    return el;
  }
  function extractMeta(el) {
    const r = el.getBoundingClientRect();
    const sx = docScrollX();
    const sy = docScrollY();
    const cs = getComputedStyle(el);
    const rawText = (el.textContent || "").replace(/\\s+/g, " ").trim();
    const text = rawText.length > 64 ? rawText.slice(0, 64) + "…" : rawText;
    const rawHtml = (el.outerHTML || "").replace(/\\s+/g, " ").trim();
    const outerHtml = rawHtml.length > 220 ? rawHtml.slice(0, 220) + "…" : rawHtml;
    const { viewportW, viewportH } = viewportSize();
    const rect = {
      x: Math.round(r.left + sx),
      y: Math.round(r.top + sy),
      w: Math.max(4, Math.round(r.width)),
      h: Math.max(4, Math.round(r.height)),
    };
    const viewportRect = {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: rect.w,
      h: rect.h,
    };
    return {
      rect,
      normRect: { xRatio: rect.x / viewportW, wRatio: rect.w / viewportW },
      viewportRect,
      scrollTop: Math.round(sy),
      viewportW,
      viewportH,
      selector: buildSelector(el),
      label: shortLabel(el),
      tag: el.tagName.toLowerCase(),
      ...(text ? { text } : {}),
      ...(outerHtml ? { outerHtml } : {}),
      styles: {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderRadius: cs.borderRadius,
        padding: cs.padding,
      },
    };
  }
`;

export async function inspectWebHoverPoint(
  webContents: WebContents,
  x: number,
  y: number,
): Promise<CdpHoverInspection | null> {
  const mainId = await getMainFrameId(webContents);
  const res = await evaluateInIsolatedWorld<CdpHoverInspection | null>(
    webContents,
    mainId,
    `(() => {
      ${ANNOTATION_HELPERS_SOURCE}
      const el = deepElementAt(${Math.round(x)}, ${Math.round(y)});
      if (!el || el === document.documentElement || el === document.body) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      return {
        viewportRect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.max(4, Math.round(r.width)), h: Math.max(4, Math.round(r.height)) },
        label: shortLabel(el),
        selector: buildSelector(el),
      };
    })()`,
  );
  return res.ok ? res.value : null;
}

export async function inspectWebPickPoint(
  webContents: WebContents,
  tabId: string,
  x: number,
  y: number,
): Promise<BrowserPageAnnotationPick | null> {
  const mainId = await getMainFrameId(webContents);
  const res = await evaluateInIsolatedWorld<{
    rect: BrowserRect;
    normRect: BrowserNormRect;
    viewportRect: BrowserRect;
    scrollTop: number;
    viewportW: number;
    viewportH: number;
    selector: string;
    label: string;
    tag: string;
    text?: string;
    outerHtml?: string;
    styles?: BrowserAnnotationStyles | null;
  } | null>(
    webContents,
    mainId,
    `(() => {
      ${ANNOTATION_HELPERS_SOURCE}
      const el = deepElementAt(${Math.round(x)}, ${Math.round(y)});
      if (!el) return null;
      return extractMeta(el);
    })()`,
  );
  if (!res.ok || !res.value) return null;
  return {
    kind: "element",
    tabId,
    url: webContents.getURL(),
    title: webContents.getTitle(),
    ...res.value,
  };
}

export async function inspectWebPickRegion(
  webContents: WebContents,
  tabId: string,
  vpRect: BrowserRect,
): Promise<BrowserPageAnnotationPick | null> {
  const mainId = await getMainFrameId(webContents);
  const res = await evaluateInIsolatedWorld<{
    rect: BrowserRect;
    normRect: BrowserNormRect;
    viewportRect: BrowserRect;
    scrollTop: number;
    viewportW: number;
    viewportH: number;
    selector: string;
    label: string;
    tag: string;
    enclosedLabels: string[];
  } | null>(
    webContents,
    mainId,
    `(() => {
      ${ANNOTATION_HELPERS_SOURCE}
      const rx = ${Math.round(vpRect.x)};
      const ry = ${Math.round(vpRect.y)};
      const rw = Math.max(8, ${Math.round(vpRect.w)});
      const rh = Math.max(8, ${Math.round(vpRect.h)});
      const sx = docScrollX();
      const sy = docScrollY();
      const { viewportW, viewportH } = viewportSize();
      const labels = [];
      const seen = new Set();
      const nodes = document.querySelectorAll("button, a, input, textarea, select, h1, h2, h3, h4, img, [role], label, p");
      for (const el of nodes) {
        if (labels.length >= 10) break;
        const er = el.getBoundingClientRect();
        if (er.width < 2 || er.height < 2) continue;
        const ix = Math.max(rx, er.left);
        const iy = Math.max(ry, er.top);
        const iw = Math.min(rx + rw, er.right) - ix;
        const ih = Math.min(ry + rh, er.bottom) - iy;
        if (iw <= 0 || ih <= 0) continue;
        const lbl = shortLabel(el);
        if (lbl && !seen.has(lbl)) {
          seen.add(lbl);
          labels.push(lbl);
        }
      }
      const rect = { x: Math.round(rx + sx), y: Math.round(ry + sy), w: rw, h: rh };
      const viewportRect = { x: rx, y: ry, w: rw, h: rh };
      return {
        rect,
        normRect: { xRatio: rect.x / viewportW, wRatio: rect.w / viewportW },
        viewportRect,
        scrollTop: Math.round(sy),
        viewportW,
        viewportH,
        selector: "region(" + rect.x + "," + rect.y + "," + rect.w + "x" + rect.h + ")",
        label: labels.length > 0 ? "Region (" + labels.slice(0, 2).join(", ") + ")" : "Region " + rect.w + "×" + rect.h,
        tag: "region",
        enclosedLabels: labels,
      };
    })()`,
  );
  if (!res.ok || !res.value) return null;
  return {
    kind: "region",
    tabId,
    url: webContents.getURL(),
    title: webContents.getTitle(),
    ...res.value,
  };
}

export async function resolveAnnotationViewportRects(
  webContents: WebContents,
  items: ReadonlyArray<{ id: string; selector: string; rect: BrowserRect }>,
): Promise<Map<string, BrowserRect>> {
  const out = new Map<string, BrowserRect>();
  if (items.length === 0) return out;
  const mainId = await getMainFrameId(webContents);
  const res = await evaluateInIsolatedWorld<Array<{ id: string; viewportRect: BrowserRect }>>(
    webContents,
    mainId,
    `(() => {
      const items = ${JSON.stringify(items)};
      const sx = window.scrollX || document.documentElement.scrollLeft || 0;
      const sy = window.scrollY || document.documentElement.scrollTop || 0;
      return items.map((item) => {
        if (item.selector && !item.selector.startsWith("region(")) {
          try {
            const el = document.querySelector(item.selector);
            if (el) {
              const r = el.getBoundingClientRect();
              if (r.width >= 2 && r.height >= 2) {
                return {
                  id: item.id,
                  viewportRect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
                };
              }
            }
          } catch {}
        }
        return {
          id: item.id,
          viewportRect: {
            x: Math.round(item.rect.x - sx),
            y: Math.round(item.rect.y - sy),
            w: Math.round(item.rect.w),
            h: Math.round(item.rect.h),
          },
        };
      });
    })()`,
  );
  if (res.ok && Array.isArray(res.value)) {
    for (const entry of res.value) {
      out.set(entry.id, entry.viewportRect);
    }
  }
  return out;
}

export async function scrollToWebAnnotation(
  webContents: WebContents,
  target: { selector?: string; rect: BrowserRect },
): Promise<BrowserRect | null> {
  const mainId = await getMainFrameId(webContents);
  const res = await evaluateInIsolatedWorld<BrowserRect | null>(
    webContents,
    mainId,
    `(() => {
      const sel = ${JSON.stringify(target.selector ?? "")};
      const rect = ${JSON.stringify(target.rect)};
      let el = null;
      if (sel && !sel.startsWith("region(")) {
        try { el = document.querySelector(sel); } catch {}
      }
      if (el) {
        try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" }); } catch {}
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.max(4, Math.round(r.width)), h: Math.max(4, Math.round(r.height)) };
      }
      const vh = window.innerHeight || 600;
      const targetTop = Math.max(0, Math.round(rect.y - vh / 3));
      window.scrollTo({ top: targetTop, behavior: "smooth" });
      const sy = window.scrollY || document.documentElement.scrollTop || 0;
      const sx = window.scrollX || document.documentElement.scrollLeft || 0;
      return { x: Math.round(rect.x - sx), y: Math.round(rect.y - sy), w: Math.round(rect.w), h: Math.round(rect.h) };
    })()`,
  );
  return res.ok ? res.value : null;
}
