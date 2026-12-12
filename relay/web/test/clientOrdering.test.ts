import assert from "node:assert/strict";
import test from "node:test";
import { FrameCipher as ServerFrameCipher, STREAM_CAP } from "../../src/streamCipher.js";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static latest: FakeWebSocket | null = null;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = FakeWebSocket.OPEN;
  sent: string[] = [];
  private listeners = new Map<string, Set<(ev: { data?: string }) => void>>();

  constructor(public readonly url: string) {
    FakeWebSocket.latest = this;
  }

  addEventListener(type: string, cb: (ev: { data?: string }) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (ev: { data?: string }) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", {});
  }

  emit(type: string, ev: { data?: string }): void {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(ev);
  }
}

test("RelayClient serializes outgoing E2EE frames when a large payload encrypts slower", async () => {
  const origWebSocket = globalThis.WebSocket;
  const origWindow = (globalThis as { window?: unknown }).window;
  const origLocation = (globalThis as { location?: unknown }).location;
  const subtle = globalThis.crypto.subtle;
  const origEncrypt = subtle.encrypt.bind(subtle);

  const timers = new Set<ReturnType<typeof setTimeout>>();
  Object.assign(globalThis, {
    WebSocket: FakeWebSocket,
    window: {
      setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => {
        const handle = setTimeout(() => {
          timers.delete(handle);
          fn();
        }, ms);
        timers.add(handle);
        return handle;
      },
      clearTimeout: (handle: ReturnType<typeof setTimeout>) => {
        timers.delete(handle);
        clearTimeout(handle);
      },
    },
    location: { protocol: "https:", host: "relay.example" },
  });
  let encryptCalls = 0;
  subtle.encrypt = (async (algorithm, key, data) => {
    const call = ++encryptCalls;
    const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (call === 1 && view.byteLength > 200) {
      await new Promise((r) => setTimeout(r, 40));
    }
    return origEncrypt(algorithm, key, data);
  }) as typeof subtle.encrypt;

  try {
    const { RelayClient } = await import("../src/client.js");
    const client = new RelayClient({
      onDevices: () => {},
      onEvent: () => {},
      onConnectionChange: () => {},
      onResubscribed: () => {},
    });
    (client as unknown as { wsUrl: () => string }).wsUrl = () => "wss://relay.example/ws/viewer";
    client.connect("tok");
    const ws = FakeWebSocket.latest!;
    const rawKey = Buffer.alloc(32, 7);
    const serverReader = new ServerFrameCipher(rawKey, "v2r");

    ws.emit("open", {});
    ws.emit("message", { data: JSON.stringify({ type: "authOk", caps: [STREAM_CAP] }) });
    client.subscribe("dev-1");
    ws.emit("message", { data: JSON.stringify({ type: "streamKey", deviceId: "dev-1", key: rawKey.toString("base64") }) });
    await new Promise((r) => setTimeout(r, 10));

    ws.sent.length = 0;
    const p1 = client.request("dev-1", "uploadAttachment", {
      name: "big.png",
      mimeType: "image/png",
      contentBase64: "A".repeat(1024),
    }, 5000);
    const p2 = client.request("dev-1", "startTurn", {
      sessionId: "s1",
      userText: "check image",
    }, 5000);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(ws.sent.length, 2);

    const firstFrame = JSON.parse(ws.sent[0]!) as { requestId: string; action: string; enc: unknown };
    const secondFrame = JSON.parse(ws.sent[1]!) as { requestId: string; action: string; enc: unknown };
    assert.equal(firstFrame.action, "uploadAttachment");
    assert.equal(secondFrame.action, "startTurn");

    const opened1 = serverReader.open(firstFrame.enc);
    const opened2 = serverReader.open(secondFrame.enc);
    assert.ok(opened1, "first encrypted frame must open cleanly");
    assert.ok(opened2, "second encrypted frame must open cleanly");

    ws.emit("message", { data: JSON.stringify({ type: "res", requestId: firstFrame.requestId, ok: true, result: { path: "/tmp/big.png" } }) });
    ws.emit("message", { data: JSON.stringify({ type: "res", requestId: secondFrame.requestId, ok: true, result: { sessionId: "s1" } }) });
    assert.deepEqual(await p1, { path: "/tmp/big.png" });
    assert.deepEqual(await p2, { sessionId: "s1" });

    ws.close();
    await assert.rejects(
      client.request("dev-1", "uploadAttachment", { name: "x.png", mimeType: "image/png", contentBase64: "AA==" }, 5000),
      /connection closed/,
    );
  } finally {
    for (const handle of timers) clearTimeout(handle);
    timers.clear();
    subtle.encrypt = origEncrypt;
    Object.assign(globalThis, {
      WebSocket: origWebSocket,
      window: origWindow,
      location: origLocation,
    });
  }
});
