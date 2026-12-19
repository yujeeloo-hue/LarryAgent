import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { elfArchMismatch, selectAgentdManifestFile } from "./packageArch.js";

const base = mkdtempSync(join(tmpdir(), "jb-arch-"));

after(() => {
  rmSync(base, { recursive: true, force: true });
});

function writeElf(name: string, machine: number): string {
  const path = join(base, name);
  const header = Buffer.alloc(64);
  header[0] = 0x7f;
  header.write("ELF", 1, "ascii");
  header[4] = 2;
  header[5] = 1;
  header.writeUInt16LE(machine, 18);
  writeFileSync(path, header);
  return path;
}

describe("selectAgentdManifestFile", () => {
  const armOnly = {
    agentd: {
      version: "1.7.8",
      arch: "linux-arm64",
      file: "jellybot-agentd-1.7.8-linux-arm64.tar.gz",
      sha256: "a".repeat(64),
    },
  };

  it("returns the single entry when its arch matches the host", () => {
    assert.equal(selectAgentdManifestFile(armOnly, "arm64")?.file, armOnly.agentd.file);
  });

  it("returns null when the only published build is for another CPU", () => {
    assert.equal(selectAgentdManifestFile(armOnly, "x64"), null);
  });

  it("prefers the matching builds entry and ignores the legacy arm64 file", () => {
    const picked = selectAgentdManifestFile(
      {
        agentd: {
          ...armOnly.agentd,
          builds: {
            "linux-arm64": { file: armOnly.agentd.file, sha256: armOnly.agentd.sha256 },
            "linux-x64": { file: "jellybot-agentd-1.7.8-linux-x64.tar.gz", sha256: "b".repeat(64) },
          },
        },
      },
      "x64",
    );
    assert.deepEqual(picked, {
      version: "1.7.8",
      file: "jellybot-agentd-1.7.8-linux-x64.tar.gz",
      sha256: "b".repeat(64),
    });
  });
});

describe("elfArchMismatch", () => {
  it("rejects an arm64 ELF on an x64 host and accepts a matching ELF", () => {
    const arm = writeElf("node-arm", 183);
    const x64 = writeElf("node-x64", 62);
    assert.match(elfArchMismatch(arm, "x64") ?? "", /refusing linux-arm64 package on linux-x64 host/);
    assert.equal(elfArchMismatch(x64, "x64"), null);
    assert.equal(elfArchMismatch(arm, "arm64"), null);
  });

  it("ignores a non-ELF launcher so script-based smoke tests still run", () => {
    const script = join(base, "node-sh");
    writeFileSync(script, "#!/bin/sh\nprintf ok\n");
    assert.equal(elfArchMismatch(script, "x64"), null);
  });
});
