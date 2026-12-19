import skillsArtwork from "../../../src/renderer/src/assets/agent-nav/active/skills.svg?raw";
import auditArtwork from "../../../src/renderer/src/assets/dev-tools/logs.svg?raw";
import promptsArtwork from "../../../src/renderer/src/assets/setting-categories/composer.svg?raw";
import accountArtwork from "../../../src/renderer/src/assets/setting-categories/memory.svg?raw";
import serverArtwork from "../../../src/renderer/src/assets/setting-categories/models.svg?raw";
import devicesArtwork from "../../../src/renderer/src/assets/setting-categories/remote.svg?raw";
import securityArtwork from "../../../src/renderer/src/assets/composer-menu/safe.svg?raw";
import mcpArtwork from "../../../src/renderer/src/assets/tools-categories/mcp.svg?raw";
import memoryArtwork from "../../../src/renderer/src/assets/tools-categories/memory.svg?raw";
import providersArtwork from "../../../src/renderer/src/assets/tools-categories/skills.svg?raw";
import { cardHeaderIcon } from "./cardHeaderIcons.js";
import { icon } from "./icons.js";
import { el } from "./render.js";
import { inlineArtwork } from "./workspaceIcons.js";

const groups = [
  { label: "Resources", entries: [
    { id: "providers", label: "LLM Provider Hub", artwork: providersArtwork },
    { id: "decision", label: "Decision Model Hub", symbol: "decision" },
    { id: "imagegen", label: "Image Gen Hub", symbol: "imagegen" },
    { id: "mcp", label: "MCP Hub", artwork: mcpArtwork },
    { id: "skills", label: "Skill Hub", artwork: skillsArtwork },
    { id: "s3", label: "S3 Storage", symbol: "storage" },
    { id: "memory", label: "Memory", artwork: memoryArtwork },
  ] },
  { label: "Access", entries: [
    { id: "account", label: "Console Account", artwork: accountArtwork },
    { id: "keys", label: "API Keys", symbol: "keys" },
    { id: "devices", label: "Devices", artwork: devicesArtwork },
    { id: "security", label: "Security", artwork: securityArtwork },
  ] },
  { label: "Relay", entries: [
    { id: "relay", label: "Relay Server", artwork: serverArtwork },
    { id: "prompts", label: "Remote Prompts", artwork: promptsArtwork },
    { id: "audit", label: "Audit Log", artwork: auditArtwork },
  ] },
] as const;

export type ManageSection = (typeof groups)[number]["entries"][number]["id"];
export type ManagePage = ManageSection | "directory";

/** Sections that are a single scrolling list: it fills the panel height instead of a fixed cap. */
const LIST_SECTIONS = new Set<string>(["prompts", "audit"]);

const sections = new Set<string>();
const sectionLabels = new Map<string, string>();
for (const group of groups) {
  for (const entry of group.entries) {
    sections.add(entry.id);
    sectionLabels.set(entry.id, entry.label);
  }
}

export function isManageSection(value: string): value is ManageSection {
  return sections.has(value);
}

export function manageSectionLabel(page: ManagePage): string {
  return page === "directory" ? "Manage" : sectionLabels.get(page) ?? "Manage";
}

export function readManagePage(hash: string): ManagePage | null {
  if (hash === "#manage") return "directory";
  if (!hash.startsWith("#manage/")) return null;
  const page = hash.slice("#manage/".length);
  if (page === "memory/overview") return "memory";
  return isManageSection(page) ? page : null;
}

export function managePageHash(page: ManagePage): string {
  return page === "directory" ? "#manage" : `#manage/${page}`;
}

export function parentManagePage(page: ManagePage, mobile: boolean): ManagePage | null {
  return mobile && page !== "directory" ? "directory" : null;
}

export function createManageNavigation(
  root: HTMLElement,
  opts: { connection: HTMLElement; onNavigate: (page: ManagePage) => void; onBack: () => void; onRefresh: () => void },
) {
  const back = el("button", { type: "button", class: "m-back", onclick: opts.onBack }, icon("back", 18));
  const heading = el("h1", { tabindex: "-1" }, "Manage");
  const refresh = el("button", {
    class: "ghost-btn head-refresh", type: "button", title: "Refresh", "aria-label": "Refresh", onclick: opts.onRefresh,
  }, icon("refresh"), el("span", { class: "btn-label" }, "Refresh"));
  const head = el("div", { class: "view-head" }, back,
    el("div", { class: "standalone-head-title" }, heading), opts.connection, refresh);
  const nav = el("nav", { class: "manage-navigation", "aria-label": "Manage sections" });
  const content = el("div", { class: "manage-navigation-layout" }, nav);
  const links = new Map<ManageSection, HTMLAnchorElement>();
  const panels = new Map<ManageSection, HTMLElement>();
  const panelScroll = new Map<ManageSection, number>();
  let previousPanel: ManageSection | null = null;
  let directoryScroll = 0;
  let resetTransition: (() => void) | null = null;

  function addPanel(id: ManageSection, label: string): HTMLElement {
    const panel = el("section", {
      class: "manage-body", id: `manage-${id}`,
      "aria-label": label, hidden: true, tabindex: "0",
      ...(LIST_SECTIONS.has(id) ? { "data-list-fill": "1" } : {}),
    });
    panels.set(id, panel);
    content.append(panel);
    return panel;
  }

  for (const group of groups) {
    const groupId = `manage-nav-${group.label.toLowerCase()}`;
    const rows = el("div", { class: "manage-nav-rows" });
    for (const entry of group.entries) {
      const { id, label } = entry;
      const panel = addPanel(id, label);
      const link = el("a", {
        class: "side-item", href: managePageHash(id), "aria-controls": panel.id,
        onclick: (event: Event) => {
          const click = event as MouseEvent;
          if (click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return;
          event.preventDefault();
          opts.onNavigate(id);
        },
      }, "symbol" in entry ? cardHeaderIcon(entry.symbol) : inlineArtwork(entry.artwork, 17),
      el("span", { class: "name" }, label),
      el("span", { class: "manage-nav-chevron", "aria-hidden": "true" }, icon("chevronRight", 15)));
      links.set(id, link);
      rows.append(link);
    }
    nav.append(el("div", { role: "group", "aria-labelledby": groupId },
      el("div", { class: "side-label", id: groupId }, group.label), rows));
  }
  const footer = el("footer", { class: "manage-footer" }, "relay");
  nav.append(footer);
  root.append(head, content);

  function panel(id: ManageSection): HTMLElement {
    return panels.get(id)!;
  }

  function focusPanelTitle(element: HTMLElement): void {
    const title = element.querySelector<HTMLElement>(".card-head .t");
    if (title) {
      title.classList.add("manage-card-title");
      title.setAttribute("role", "heading");
      title.setAttribute("aria-level", "2");
      title.tabIndex = -1;
    }
    (title ?? element).focus({ preventScroll: true });
  }

  function animatePages(outgoing: HTMLElement, incoming: HTMLElement, returning: boolean): void {
    const front = returning ? outgoing : incoming;
    const underlay = returning ? incoming : outgoing;
    content.classList.add("is-transitioning");
    front.classList.add("manage-page-front");
    outgoing.inert = true;

    const rest = { transform: "translateX(0)" };
    const right = { transform: "translateX(100%)" };
    const left = { transform: "translateX(-18%)" };
    const timing: KeyframeAnimationOptions = {
      duration: returning ? 280 : 340,
      easing: "cubic-bezier(0.32, 0.72, 0, 1)",
      fill: "both",
    };
    const animations = [
      front.animate(returning ? [rest, right] : [right, rest], timing),
      underlay.animate(returning ? [left, rest] : [rest, left], timing),
    ];
    const reset = () => {
      resetTransition = null;
      outgoing.hidden = true;
      outgoing.inert = false;
      for (const animation of animations) animation.cancel();
      front.classList.remove("manage-page-front");
      content.classList.remove("is-transitioning");
    };
    resetTransition = reset;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (resetTransition === reset) reset();
    });
  }

  function setPage(page: ManagePage, mobile: boolean, moveFocus: boolean, animate = false): void {
    resetTransition?.();
    const skipSwipeAnimation = content.dataset.swipeCommitted === "1";
    if (skipSwipeAnimation) delete content.dataset.swipeCommitted;
    const active = page === "directory" ? (mobile ? null : "providers") : page;
    const previous = previousPanel;
    const outgoing = previous ? panel(previous) : nav;
    const incoming = active ? panel(active) : nav;
    const transitioning = !skipSwipeAnimation && animate && mobile && outgoing !== incoming && !outgoing.hidden
      && typeof outgoing.animate === "function" && typeof incoming.animate === "function"
      && window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches === true;

    if (previous && previous !== active) panelScroll.set(previous, panel(previous).scrollTop);
    if (!nav.hidden && mobile) directoryScroll = nav.scrollTop;
    nav.hidden = mobile && active !== null && !(transitioning && outgoing === nav);
    for (const [id, element] of panels) {
      element.hidden = id !== active && !(transitioning && outgoing === element);
    }
    if (transitioning) animatePages(outgoing, incoming, page === "directory");
    for (const [id, link] of links) {
      if (id === active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (!active) nav.scrollTop = directoryScroll;
    else if (active !== previous) panel(active).scrollTop = panelScroll.get(active) ?? 0;
    previousPanel = active;

    const parent = parentManagePage(page, mobile);
    const backLabel = parent === "directory" ? "Back to Manage sections" : "Back to Relay";
    back.title = backLabel;
    back.setAttribute("aria-label", backLabel);

    // Phones replace the directory with one section, so the page title becomes that section's name.
    heading.textContent = mobile && active ? manageSectionLabel(active) : "Manage";

    if (!moveFocus) return;
    if (!active && previous) {
      links.get(previous)?.focus({ preventScroll: true });
    } else if (active && mobile) {
      heading.focus({ preventScroll: true });
    } else if (page === "directory") {
      heading.focus({ preventScroll: true });
    }
  }

  return {
    panel,
    setPage,
    cancelTransition: () => resetTransition?.(),
    replacePanel(id: ManageSection, ...children: Node[]): void {
      const element = panel(id);
      const active = root.ownerDocument.activeElement;
      const restoreFocus = active?.classList.contains("manage-card-title") && element.contains(active);
      const scrollTop = element.scrollTop;
      element.replaceChildren(...children);
      element.scrollTop = scrollTop;
      if (restoreFocus) focusPanelTitle(element);
    },
    setVersion(version?: string): void {
      const next = version ? `relay v${version}` : "relay";
      if (footer.textContent !== next) footer.textContent = next;
    },
  };
}
