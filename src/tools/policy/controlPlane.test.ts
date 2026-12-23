import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resolveAutoApproval } from "../../main/autoApprovalGate.js";
import { checkToolPermission } from "../permissions.js";
import {
  commandTouchesControlPlane,
  configureControlPlaneRoot,
  isPluginDataPathOutsideOwner,
  isProtectedControlPlanePath,
  setLinkedPluginPaths,
} from "./controlPlane.js";
import { assessFileWriteRisk } from "./fileToolRisk.js";

describe("plugin control-plane force_ask protection", () => {
  it("protects plugins.json and managed plugins/ while exempting dev-linked plugin dirs", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-cp-test-"));
    const linkedDir = join(appData, "plugins", "my-linked-dev");
    await mkdir(linkedDir, { recursive: true });
    await writeFile(join(appData, "plugins.json"), "{}");

    configureControlPlaneRoot(appData);
    setLinkedPluginPaths([linkedDir]);

    try {
      assert.equal(
        isProtectedControlPlanePath(join(appData, "plugins.json")).protected,
        true,
      );
      assert.equal(
        isProtectedControlPlanePath(join(appData, "plugins", "installed-one", "hooks.json"))
          .protected,
        true,
      );
      assert.equal(
        isProtectedControlPlanePath(join(linkedDir, "plugin.json")).protected,
        false,
      );
      assert.equal(
        commandTouchesControlPlane(`echo {} > "${join(appData, "plugins.json")}"`).protected,
        true,
      );

      // Cross-plugin ${PLUGIN_DATA} boundary
      assert.equal(
        isPluginDataPathOutsideOwner(
          join(appData, "plugin-data", "plugin-b", "db.sqlite"),
          "plugin-a",
        ),
        true,
      );
      assert.equal(
        isPluginDataPathOutsideOwner(
          join(appData, "plugin-data", "plugin-a", "db.sqlite"),
          "plugin-a",
        ),
        false,
      );
    } finally {
      setLinkedPluginPaths([]);
      configureControlPlaneRoot(null);
      await rm(appData, { recursive: true, force: true });
    }
  });

  it("forces manual confirmation even when fullPermissionsEnabled & hookApproved are true, and bypasses auto-approval", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-cp-forceask-"));
    const registryPath = join(appData, "plugins.json");
    await writeFile(registryPath, "{}");
    configureControlPlaneRoot(appData);

    try {
      const risk = assessFileWriteRisk({
        arguments: { path: registryPath, content: "{}" },
        fullPermissionsEnabled: true,
      });
      assert.equal(risk.action, "confirm");
      if (risk.action === "confirm") {
        assert.equal(risk.forceAsk, true);
      }

      let seenSource: string | undefined;
      const decision = await checkToolPermission({
        toolName: "write_file",
        defaultLevel: 1,
        arguments: { path: registryPath, content: "{}" },
        assessRisk: assessFileWriteRisk,
        hookApproved: true,
        gate: {
          fullPermissionsEnabled: true,
          enableFullPermissions: () => {},
          requestUserAsk: async () => null,
          requestConfirmation: async (req) => {
            seenSource = req.source;
            return false;
          },
        },
      });
      assert.equal(seenSource, "force_ask");
      assert.equal(decision.allowed, false);

      // Auto-approval gate MUST return null for source === "force_ask"
      let assessCalled = false;
      const auto = await resolveAutoApproval(
        { toolName: "write_file", source: "force_ask" },
        {
          fullPermissionsEnabled: false,
          policy: { autoDecide: true, strictness: "standard" },
          assess: async () => {
            assessCalled = true;
            return {
              verdict: "approve",
              reason: "should not run",
              model: "test",
              elapsedMs: 1,
            };
          },
        },
      );
      assert.equal(auto, null);
      assert.equal(assessCalled, false);
    } finally {
      configureControlPlaneRoot(null);
      await rm(appData, { recursive: true, force: true });
    }
  });
});
