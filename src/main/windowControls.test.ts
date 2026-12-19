import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";

type IpcHandler = (event: { sender: unknown }) => unknown;

type FakeWindowListener = () => void;

class FakeBrowserWindow {
  visible = false;
  maximized = false;
  destroyed = false;
  maximizeCalls = 0;
  readonly webContents = {
    send: () => {},
    isFocused: () => false,
    focus: () => {},
  };
  private readonly listeners = new Map<string, FakeWindowListener[]>();

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isMaximized(): boolean {
    return this.maximized;
  }

  isFocused(): boolean {
    return false;
  }

  maximize(): void {
    this.maximizeCalls += 1;
    this.visible = true;
    this.maximized = true;
    this.emit("maximize");
  }

  show(): void {
    this.visible = true;
    this.emit("show");
  }

  on(event: string, handler: FakeWindowListener): void {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
  }

  once(event: string, handler: FakeWindowListener): void {
    const wrapped = (): void => {
      this.listeners.set(event, (this.listeners.get(event) ?? []).filter((item) => item !== wrapped));
      handler();
    };
    this.on(event, wrapped);
  }

  emit(event: string): void {
    for (const handler of [...(this.listeners.get(event) ?? [])]) handler();
  }

  static fromWebContents(sender: unknown): FakeBrowserWindow | null {
    const win = (sender as { win?: FakeBrowserWindow } | null)?.win;
    return win ?? null;
  }
}

const handlers = new Map<string, IpcHandler>();
const electronStub = {
  app: { focus: () => {} },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      handlers.set(channel, handler);
    },
  },
  BrowserWindow: FakeBrowserWindow,
};

let registerWindowControlsIpc: typeof import("./windowControls.js")["registerWindowControlsIpc"];

test.before(async () => {
  const modules = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const originalLoad = modules._load;
  modules._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "electron") return electronStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    ({ registerWindowControlsIpc } = await import("./windowControls.js"));
  } finally {
    modules._load = originalLoad;
  }
  registerWindowControlsIpc();
});

const maximize = (win: FakeBrowserWindow) => {
  const handler = handlers.get("window:maximize");
  assert.ok(handler, "window:maximize should be registered");
  return handler({ sender: { win } }) as { ok: boolean; maximized: boolean };
};

test("window:maximize is wired up on platforms without the Windows caption controls", () => {
  assert.ok(handlers.has("window:maximize"));
  if (process.platform !== "win32") assert.ok(!handlers.has("window:minimize"));
});

test("a visible window is maximized immediately", () => {
  const win = new FakeBrowserWindow();
  win.visible = true;
  assert.deepEqual(maximize(win), { ok: true, maximized: true });
  assert.equal(win.maximizeCalls, 1);
});

test("a hidden window waits for its first show so startup is not revealed early", () => {
  const win = new FakeBrowserWindow();
  assert.deepEqual(maximize(win), { ok: true, maximized: false });
  assert.equal(win.maximizeCalls, 0);
  assert.equal(win.visible, false);
  win.show();
  assert.equal(win.maximizeCalls, 1);
  assert.equal(win.isMaximized(), true);
});

test("an already maximized window is left alone", () => {
  const win = new FakeBrowserWindow();
  win.visible = true;
  win.maximized = true;
  assert.deepEqual(maximize(win), { ok: true, maximized: true });
  assert.equal(win.maximizeCalls, 0);
});

test("a destroyed window is ignored", () => {
  const win = new FakeBrowserWindow();
  win.destroyed = true;
  assert.deepEqual(maximize(win), { ok: false, maximized: false });
  assert.equal(win.maximizeCalls, 0);
});
