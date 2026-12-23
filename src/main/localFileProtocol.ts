import { createReadStream, existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { net, protocol } from "electron";
import {
  DEMO_ANNOTATE_QUERY_KEY,
  DEMO_ANNOTATE_QUERY_VALUE,
  LOCAL_FILE_SCHEME,
} from "../shared/demoAnnotateProtocol.js";
import { guessMimeType, isAudioPath, isVideoPath } from "../shared/fileMeta.js";
import {
  LOCAL_FILE_THUMB_QUERY_KEY,
  parseLocalFileThumbEdge,
} from "../shared/localFileThumb.js";
import { gateLocalFilePath, parseHttpByteRange } from "./localFileGate.js";
import { injectDemoAnnotateBridge } from "./demoAnnotateBridge.js";
import { localFileThumbnail } from "./localFileThumbnail.js";
import { MCP_APP_SCHEME_PRIVILEGES } from "./mcpAppProtocol.js";

export { LOCAL_FILE_SCHEME, parseHttpByteRange };

function serveLocalStreamResponse(
  filePath: string,
  rangeHeader: string | null,
): Response {
  const st = statSync(filePath);
  const totalSize = st.size;
  const contentType = guessMimeType(filePath);

  if (rangeHeader) {
    const range = parseHttpByteRange(rangeHeader, totalSize);
    if (!range) {
      return new Response("Range Not Satisfiable", {
        status: 416,
        headers: {
          "content-range": `bytes */${totalSize}`,
          "accept-ranges": "bytes",
        },
      });
    }
    const stream = Readable.toWeb(
      createReadStream(filePath, { start: range.start, end: range.end }),
    ) as unknown as ConstructorParameters<typeof Response>[0];
    return new Response(stream, {
      status: 206,
      headers: {
        "content-type": contentType,
        "content-length": String(range.end - range.start + 1),
        "content-range": `bytes ${range.start}-${range.end}/${totalSize}`,
        "accept-ranges": "bytes",
        "cache-control": "no-store",
      },
    });
  }

  const stream = Readable.toWeb(
    createReadStream(filePath),
  ) as unknown as ConstructorParameters<typeof Response>[0];
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": contentType,
      "content-length": String(totalSize),
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    },
  });
}

let demoWorkspaceRootsResolver: (() => Promise<readonly string[]>) | null = null;

export function setLocalFileDemoWorkspaceRootsResolver(
  resolver: () => Promise<readonly string[]>,
): void {
  demoWorkspaceRootsResolver = resolver;
}

export function registerLocalFileSchemePrivileged(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: LOCAL_FILE_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        bypassCSP: true,
        stream: true,
      },
    },
    MCP_APP_SCHEME_PRIVILEGES,
  ]);
}

export function installLocalFileProtocolHandler(): void {
  protocol.handle(LOCAL_FILE_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      const rawPath = url.searchParams.get("path");
      let workspaceRoots: readonly string[] = [];
      if (demoWorkspaceRootsResolver) {
        try {
          workspaceRoots = await demoWorkspaceRootsResolver();
        } catch {
          workspaceRoots = [];
        }
      }
      const gate = gateLocalFilePath(rawPath, [...workspaceRoots, tmpdir()]);
      if (!gate.allowed) {
        return new Response(gate.reason, { status: gate.status });
      }
      if (!existsSync(gate.filePath)) {
        return new Response("Not found", { status: 404 });
      }
      const ext = extname(gate.filePath).toLowerCase();
      if (
        url.searchParams.get(DEMO_ANNOTATE_QUERY_KEY) === DEMO_ANNOTATE_QUERY_VALUE &&
        (ext === ".html" || ext === ".htm")
      ) {
        const html = await readFile(gate.filePath, "utf8");
        return new Response(injectDemoAnnotateBridge(html), {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }
      const thumbEdge = parseLocalFileThumbEdge(
        url.searchParams.get(LOCAL_FILE_THUMB_QUERY_KEY),
      );
      if (thumbEdge !== null) {
        const thumb = await localFileThumbnail(gate.filePath, thumbEdge);
        if (thumb) {
          return new Response(new Uint8Array(thumb.bytes), {
            status: 200,
            headers: {
              "content-type": thumb.contentType,
              "cache-control": "no-store",
            },
          });
        }
      }
      const rangeHeader = request.headers.get("range");
      if (rangeHeader || isAudioPath(gate.filePath) || isVideoPath(gate.filePath)) {
        return serveLocalStreamResponse(gate.filePath, rangeHeader);
      }
      return await net.fetch(pathToFileURL(gate.filePath).href);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
  });
}
