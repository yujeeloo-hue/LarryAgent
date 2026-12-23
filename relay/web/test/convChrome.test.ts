import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const { buildConvHead, convLoadingBody, convNoticeBody } = await import("../src/convChrome.js");

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const styleCss = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");

function section(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing ${start} … ${end}`);
  return source.slice(from, to);
}

test("the head is one line: back, the session title, files", () => {
  const back: string[] = [];
  const files: string[] = [];
  const titles: string[] = [];
  const { head, titleBtn, titleText } = buildConvHead({
    title: "Fix the build",
    onBack: () => back.push("back"),
    onFiles: () => files.push("files"),
    onTitle: () => titles.push("title"),
  });
  assert.equal(head.className, "conv-head");
  assert.equal(titleText.className, "conv-title-text");
  assert.equal(titleText.textContent, "Fix the build");
  assert.ok(titleBtn.contains(titleText), "the title text sits inside the tap target");
  assert.equal(
    titleBtn.disabled,
    true,
    "the title only opens the task sheet while a phone turn is running",
  );
  assert.equal(head.querySelector(".conv-live"), null, "the header never grows a second row");
  assert.equal(head.children.length, 3);

  const backBtn = head.querySelector<HTMLButtonElement>("button.m-back");
  assert.ok(backBtn, "the mobile back gesture looks for .m-back inside the visible view");
  assert.equal(backBtn!.disabled, false);
  backBtn!.click();
  assert.deepEqual(back, ["back"]);
  const filesBtn = head.querySelector<HTMLButtonElement>("button.conv-files-btn");
  assert.ok(filesBtn);
  filesBtn!.click();
  assert.deepEqual(files, ["files"]);

  titleBtn.disabled = false;
  titleBtn.click();
  assert.deepEqual(titles, ["title"]);
});

test("tapping the title toggles the task sheet", async () => {
  const { createConvTaskSheet } = await import("../src/convTaskSheet.js");
  const sheet = createConvTaskSheet();
  const { titleBtn } = buildConvHead({
    title: "Fix the build",
    onBack: () => {},
    onFiles: () => {},
    onTitle: () => { if (sheet.isOpen()) sheet.close(); else sheet.open(); },
  });
  titleBtn.disabled = false;
  titleBtn.click();
  assert.equal(sheet.isOpen(), true);
  titleBtn.click();
  assert.equal(sheet.isOpen(), false);
});

test("the loading body keeps the spinner slot the conversation view used to own", () => {
  const body = convLoadingBody("Loading session…");
  assert.equal(body.className, "conv-loading");
  assert.ok(body.querySelector(".spinner"));
  assert.match(body.textContent ?? "", /Loading session…/);
  const notice = convNoticeBody(document.createElement("div"));
  assert.equal(notice.className, "conv-loading");
});

test("one head implementation feeds both the loading shell and the rendered conversation", () => {
  assert.doesNotMatch(main, /class: "conv-head"/, "main.ts must not build a second .conv-head");
  assert.doesNotMatch(main, /class: "conv-title-text"/, "the header title is single-sourced");
  assert.equal((main.match(/mountConvHead\(/g) ?? []).length, 3, "definition + two call sites");
});

test("the task sheet is mounted with the head, not rebuilt per render", () => {
  const mount = section(main, "function mountConvHead", "function showConvChrome");
  assert.match(mount, /createConvTaskSheet\(\{ onOpen: \(\) => syncConvTask\(\) \}\)/);
  assert.match(mount, /refs\.convSheet = sheet;/);
  assert.match(mount, /onTitle: \(\) => toggleConvTaskSheet\(\)/);
  assert.match(main, /refs\.convView\.replaceChildren\(head, body, refs\.convSheet!\.root\)/);
  assert.match(main, /refs\.convView\.append\(refs\.convSheet!\.root\)/);
  assert.match(
    styleCss,
    /\.conv-task \{[^}]*position: absolute; inset: 0;/,
    "the sheet covers the conversation view it is mounted in",
  );
});

test("opening a session paints the head first and lets the body load behind it", () => {
  const openSession = section(main, "async function openSession", "function sessionTitle");
  assert.match(
    openSession,
    /showConvChrome\(sessionId, sessionTitle\(sessionId\), convLoadingBody\("Loading session…"\)\);/,
  );
  assert.ok(
    openSession.indexOf("showConvChrome(") < openSession.indexOf("await loadSession("),
    "the title + back button must exist before the session round-trip resolves",
  );
  assert.doesNotMatch(
    openSession,
    /convView\.replaceChildren\(el\("div", \{ class: "loading-center" \}/,
    "the loading body must not wipe the head",
  );
});

test("a failed load keeps the head so the user can still go back", () => {
  const loadSession = section(main, "async function loadSession", "function retrySessionLoad");
  assert.match(loadSession, /showConvChrome\(\s*sessionId,\s*sessionTitle\(sessionId\),\s*convNoticeBody\(sessionLoadErrorView/);
  assert.doesNotMatch(loadSession, /convView\.replaceChildren\(sessionLoadErrorView/);
  const retry = section(main, "function retrySessionLoad", "function renderConvView");
  assert.match(retry, /showConvChrome\(sessionId, sessionTitle\(sessionId\), convLoadingBody\("Loading session…"\)\);/);
});

test("the view paints cached data before the device answers", () => {
  const loadSession = section(main, "async function loadSession", "function retrySessionLoad");
  assert.ok(
    loadSession.indexOf("renderCachedSession(deviceId, sessionId, restore);") <
      loadSession.indexOf("await Promise.all"),
    "cached content renders before the network round-trip",
  );
  assert.match(loadSession, /cacheSessionSnapshot\(deviceId, session, convWindow\);/, "a fresh snapshot refreshes the cache");

  const openSession = section(main, "async function openSession", "function sessionTitle");
  assert.match(openSession, /promptQueue = \[\];/, "a switched session never paints the previous queue");
});

test("the session list shows cached rows, then a loading placeholder instead of an empty state", () => {
  const selectDevice = section(main, "function selectDevice", "function ordinarySessions");
  assert.match(selectDevice, /deviceSessionPagers\.get\(deviceId\)\?\.rows \?\? paginateWorkspaceSessions\(/);
  assert.match(selectDevice, /readCachedSessions\(deviceId\) \?\? \[\],/);
  assert.match(selectDevice, /sessionsLoading = Boolean\(client\);/);

  const refresh = section(main, "async function refreshSessions", "function pickDefaultProject");
  assert.match(refresh, /writeCachedSessions\(pullDeviceId, latestSessions\);/);
  assert.match(refresh, /if \(sessions\.length === 0 && !sessionsLoading\)/);

  const column = section(main, "function renderSessionColumn", "function sessionListLoadingView");
  assert.match(column, /: sessionsLoading\s*\?\s*sessionListLoadingView\(\)/);
  const placeholder = section(main, "function sessionListLoadingView", "async function refreshSessions");
  assert.match(placeholder, /class: "list-loading"/, "the placeholder is not the empty state");
  assert.match(placeholder, /Loading sessions…/);
});

test("deleting a session drops its cached snapshot", () => {
  assert.match(main, /dropCachedSession\(deviceId, s\.id\);/);
  assert.match(main, /if \(selectedDeviceId\) \{\s*dropCachedSession\(selectedDeviceId, sessionId\);/);
  assert.match(main, /clearViewCache\(\);/, "signing out wipes cached conversations");
});

test("the loading placeholders flex into the remaining view height", () => {
  const convLoading = styleCss.match(/\.conv-loading \{([^}]*)\}/)?.[1] ?? "";
  assert.match(convLoading, /flex: 1;/);
  assert.match(convLoading, /min-height: 0;/);
  const listLoading = styleCss.match(/\.list-loading \{([^}]*)\}/)?.[1] ?? "";
  assert.match(listLoading, /flex-direction: column;/);
});

test("workspace names are cached and never populated as Removed project while loading", () => {
  const hydrate = section(main, "function hydrateCachedWorkspaces", "function selectDevice");
  assert.match(hydrate, /readCachedWorkspaces\(deviceId\)/);
  assert.match(hydrate, /deviceWorkspaceNames\.set\(/);

  const loadData = section(main, "async function loadDeviceData", "async function fetchDeviceProjects");
  assert.match(loadData, /writeCachedWorkspaces\(deviceId, ws\)/);
  assert.doesNotMatch(
    loadData,
    /deviceWorkspaceNames\.delete\(deviceId\)/,
    "a failed listWorkspaces call must not wipe known or cached workspace names",
  );

  const refine = section(main, "async function refineAutoPick", "function applyCurrentProject");
  assert.match(
    refine,
    /if \(deviceWorkspaceNames\.has\(e\.deviceId\)\) applyDeviceSessions\(e\.deviceId, e\.sessions\);/,
    "refineAutoPick must not populate deviceProjects before workspace names exist",
  );
});
