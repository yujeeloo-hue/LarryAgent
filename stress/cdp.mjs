import { createWriteStream } from "node:fs";
import WebSocket from "ws";

export function connectCdp(url) {
  const ws = new WebSocket(url);
  let next = 1;
  const pending = new Map();
  const listeners = new Map();
  const ready = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  ws.on("message", (buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || "cdp error"));
      else resolve(msg.result ?? {});
      return;
    }
    if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params ?? {});
    }
  });
  return {
    ready,
    send(method, params = {}) {
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      const set = listeners.get(method) ?? new Set();
      set.add(fn);
      listeners.set(method, set);
      return () => {
        set.delete(fn);
        if (set.size === 0) listeners.delete(method);
      };
    },
    close() {
      ws.close();
    },
  };
}

export async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    const text = result.exceptionDetails.exception?.description
      || result.exceptionDetails.text
      || "evaluate failed";
    throw new Error(text);
  }
  return result.result?.value;
}

export async function captureHeapSnapshot(cdp, filePath) {
  const stream = createWriteStream(filePath, { encoding: "utf8" });
  const off = cdp.on("HeapProfiler.addHeapSnapshotChunk", (params) => {
    if (typeof params?.chunk === "string") stream.write(params.chunk);
  });
  try {
    await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  } finally {
    off();
    await new Promise((resolve) => stream.end(resolve));
  }
}
