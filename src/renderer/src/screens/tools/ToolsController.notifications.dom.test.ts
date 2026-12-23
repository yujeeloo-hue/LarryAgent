import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis,{ document:dom.document, window:dom.window, Event:dom.window.Event, requestAnimationFrame:()=>0 });
if (!globalThis.CSS?.escape) Object.assign(globalThis,{CSS:{escape:(value:string)=>value.replace(/["\\\]]/g,"\\$&")}});

let ToolsView: typeof import("./ToolsView.js").ToolsView;
let ToolsController: typeof import("./ToolsController.js").ToolsController;
before(async()=>{
  ({ToolsView}=await import("./ToolsView.js"));
  ({ToolsController}=await import("./ToolsController.js"));
});

type NcHandler = (payload: { eventName: string; params: unknown }) => void;

async function mountCounting() {
  let listCalls = 0;
  let ncHandler: NcHandler | undefined;
  let unsubscribed = false;
  Object.assign(window,{jellybot:{
    listTools:async()=>{ listCalls+=1; return []; },
    listMcpServers:async()=>[],
    onNotificationCenterEvent:(handler:NcHandler)=>{
      ncHandler=handler;
      return ()=>{ unsubscribed=true; };
    },
  }});
  const view=new ToolsView();
  const controller=new ToolsController(view);
  controller.mount();
  await new Promise(resolve=>setImmediate(resolve));
  return {
    controller,
    calls:()=>listCalls,
    handler:():NcHandler=>{
      if(!ncHandler) throw new Error("nc:event handler was not registered");
      return ncHandler;
    },
    unsubscribed:()=>unsubscribed,
  };
}

test("bridged events trigger one debounced reload; unrelated events do not",{timeout:5000},async()=>{
  const h=await mountCounting();
  try {
    assert.equal(h.calls(),1);
    h.handler()({eventName:"tools/config_changed",params:{section:"mcpServers"}});
    h.handler()({eventName:"mcp/server_status",params:{serverId:"x",status:"connected"}});
    await new Promise(resolve=>setTimeout(resolve,60));
    assert.equal(h.calls(),1);
    await new Promise(resolve=>setTimeout(resolve,340));
    assert.equal(h.calls(),2);
    h.handler()({eventName:"something/else",params:{}});
    await new Promise(resolve=>setTimeout(resolve,400));
    assert.equal(h.calls(),2);
  } finally { h.controller.destroy(); }
});

test("destroy() unsubscribes and cancels the pending debounced reload",{timeout:5000},async()=>{
  const h=await mountCounting();
  h.handler()({eventName:"tools/config_changed",params:{section:"skills"}});
  h.controller.destroy();
  assert.ok(h.unsubscribed());
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(h.calls(),1);
});

test("background plugin status/registry events reload silently without toggling is-busy",{timeout:5000},async()=>{
  const busyStates:boolean[]=[];
  let ncHandler:NcHandler|undefined;
  let resolveSecond:(()=>void)|undefined;
  let callCount=0;
  Object.assign(window,{jellybot:{
    listTools:async()=>{
      callCount+=1;
      if(callCount===2){
        await new Promise<void>(resolve=>{resolveSecond=resolve;});
      }
      return [];
    },
    listMcpServers:async()=>[],
    listPlugins:async()=>[],
    onNotificationCenterEvent:(handler:NcHandler)=>{
      ncHandler=handler;
      return ()=>{};
    },
  }});
  const view=new ToolsView();
  const origSetBusy=view.setBusy.bind(view);
  view.setBusy=(busy:boolean)=>{
    busyStates.push(busy);
    origSetBusy(busy);
  };
  const controller=new ToolsController(view);
  try{
    controller.mount();
    await new Promise(resolve=>setImmediate(resolve));
    busyStates.length=0;
    ncHandler?.({eventName:"plugin/status_changed",params:{dir:"demo",status:"running"}});
    ncHandler?.({eventName:"plugin/registry_changed",params:{count:1}});
    await new Promise(resolve=>setTimeout(resolve,350));
    assert.equal(callCount,2);
    assert.deepEqual(busyStates,[]);
    resolveSecond?.();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(busyStates,[]);
  } finally {
    resolveSecond?.();
    controller.destroy();
  }
});

test("plugin actions emit unified appNotify toasts instead of showing inline status banner", async () => {
  const notices: Array<{ title: string; body: string; inbox?: boolean }> = [];
  Object.assign(window, {
    jellybot: {
      listTools: async () => [],
      listMcpServers: async () => [],
      listPlugins: async () => [],
      reloadPlugins: async () => [],
      appNotify: async (req: { title: string; body: string; inbox?: boolean }) => {
        notices.push(req);
      },
      onNotificationCenterEvent: () => () => {},
    },
  });
  const view = new ToolsView();
  const controller = new ToolsController(view);
  try {
    controller.mount();
    await new Promise((resolve) => setImmediate(resolve));
    const reloadBtn = view.root.querySelector<HTMLButtonElement>(
      "#tools-panel-plugins .plugin-btn-outlined",
    )!;
    reloadBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.title, "Plugins");
    assert.equal(notices[0]!.inbox, false);
    const statusBanner = view.root.querySelector<HTMLElement>(".tools-status")!;
    assert.equal(statusBanner.hidden, true);
  } finally {
    controller.destroy();
  }
});

test("official plugin install prepares archive, opens preloaded dialog, commits install, and cleans up stage", async () => {
  const notices: Array<{ title: string; body: string; inbox?: boolean }> = [];
  const discarded: string[] = [];
  const committed: unknown[] = [];

  Object.assign(window, {
    jellybot: {
      listTools: async () => [],
      listMcpServers: async () => [],
      listPlugins: async () => [],
      listOfficialPluginCatalog: async () => ({
        items: [
          {
            slug: "firebase",
            name: "Firebase",
            summary: "Official Firebase plugin",
            author: "Larry Team",
            version: "0.1.0",
            size: "≈ 212 KB",
            url: "https://larryagent.net/download/firebase.zip",
            sha256: "a".repeat(64),
          },
        ],
        updatedAt: "2026-12-23",
        catalogHost: "larryagent.net",
        catalogPageUrl: "https://larryagent.net/plugins/",
      }),
      prepareOfficialPluginInstall: async (req: { slug: string }) => ({
        slug: req.slug,
        stagePath: "/tmp/firebase-stage.zip",
        sha256: "a".repeat(64),
        sha256Verified: true,
        sizeBytes: 216792,
        catalogHost: "larryagent.net",
        preview: {
          dir: "firebase",
          name: "firebase",
          displayName: "Firebase",
          version: "0.1.0",
          description: "Official Firebase plugin",
          source: "archive",
          sourcePath: "/tmp/firebase-stage.zip",
          activation: "on_workspace",
          bundleHash: "b".repeat(64),
          declaredPermissions: ["notify"],
          defaultPermissions: { notify: "allow" },
          requiredSecrets: [],
          cspOrigins: [],
          assets: [],
          hookCount: 0,
          mcpServerCount: 1,
          entrypointTypes: [],
        },
      }),
      discardPreparedOfficialPluginInstall: async (stagePath: string) => {
        discarded.push(stagePath);
        return true;
      },
      commitPluginInstall: async (req: unknown) => {
        committed.push(req);
        return {
          dir: "firebase",
          name: "firebase",
          displayName: "Firebase",
          version: "0.1.0",
        };
      },
      appNotify: async (req: { title: string; body: string; inbox?: boolean }) => {
        notices.push(req);
      },
      onNotificationCenterEvent: () => () => {},
    },
  });

  const view = new ToolsView();
  const controller = new ToolsController(view);
  try {
    controller.mount();
    await new Promise((resolve) => setTimeout(resolve, 25));

    const installBtn = view.root.querySelector<HTMLButtonElement>(
      'table.plugin-official-table button[data-official-action="install"]',
    )!;
    assert.ok(installBtn);
    installBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 25));

    const dialog = document.body.querySelector<HTMLElement>(".plugin-install-dialog")!;
    assert.ok(dialog);
    assert.equal(dialog.querySelector(".plugin-source-seg"), null);
    assert.equal(dialog.textContent?.includes("SHA-256 Verified"), true);

    const form = dialog.querySelector<HTMLFormElement>("form")!;
    form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 35));

    assert.equal(committed.length, 1);
    assert.deepEqual(discarded, ["/tmp/firebase-stage.zip"]);
    assert.equal(notices.some((n) => n.body.includes("Firebase")), true);
  } finally {
    controller.destroy();
  }
});
