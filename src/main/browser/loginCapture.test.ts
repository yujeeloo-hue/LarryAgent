import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BrowserLoginCaptureTracker,
  isLikelyAuthErrorUrl,
  isNavigationAwayFromLogin,
  parseBrowserTabLoginEvent,
} from "./loginCapture.js";

function createFakeVault() {
  const saved: Array<{ site: string; account: string; password: string }> = [];
  return {
    saved,
    vault: {
      remember: async (site: string, account: string, password: string) => {
        saved.push({ site, account, password });
        return true;
      },
    },
  };
}

describe("BrowserLoginCaptureTracker", () => {
  it("validates event payloads and auth-error URLs", () => {
    assert.equal(parseBrowserTabLoginEvent(null), null);
    assert.equal(
      parseBrowserTabLoginEvent({
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "alice@example.com",
        password: "",
      }),
      null,
    );
    assert.ok(
      parseBrowserTabLoginEvent({
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "alice@example.com",
        password: "pw",
      }),
    );
    assert.equal(isLikelyAuthErrorUrl("https://app.example.com/login?error=invalid_grant"), true);
    assert.equal(isLikelyAuthErrorUrl("https://app.example.com/dashboard"), false);
    assert.equal(
      isNavigationAwayFromLogin("https://app.example.com/login", "https://app.example.com/dashboard"),
      true,
    );
    assert.equal(
      isNavigationAwayFromLogin("https://app.example.com/login", "https://app.example.com/login?error=bad"),
      false,
    );
  });

  it("silently saves credentials after verified navigation away from login page", async () => {
    const { saved, vault } = createFakeVault();
    const committed: Array<{ origin: string; account: string }> = [];
    const tracker = new BrowserLoginCaptureTracker({
      vault,
      commitGraceMs: 25,
      verifyTimeoutMs: 500,
      onCommitted: (entry) => committed.push(entry),
    });
    try {
      tracker.handleEvent(10, {
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "alice@example.com",
        password: "secret-password",
      });
      // Not saved yet before verification
      assert.equal(saved.length, 0);

      tracker.onNavigation(10, "https://app.example.com/dashboard");
      await new Promise((r) => setTimeout(r, 60));

      assert.deepEqual(saved, [
        {
          site: "https://app.example.com",
          account: "alice@example.com",
          password: "secret-password",
        },
      ]);
      assert.deepEqual(committed, [
        { origin: "https://app.example.com", account: "alice@example.com" },
      ]);
    } finally {
      tracker.dispose();
    }
  });

  it("supports two-step login by carrying remembered account from step 1 into SPA step 2", async () => {
    const { saved, vault } = createFakeVault();
    const tracker = new BrowserLoginCaptureTracker({
      vault,
      commitGraceMs: 20,
      verifyTimeoutMs: 500,
    });
    try {
      tracker.handleEvent(11, {
        type: "account_input",
        origin: "http://localhost:3000",
        account: "dev@localhost",
      });
      tracker.handleEvent(11, {
        type: "candidate",
        origin: "http://localhost:3000",
        url: "http://localhost:3000/signin",
        account: "",
        password: "local-dev-password",
      });
      tracker.handleEvent(11, {
        type: "form_gone",
        origin: "http://localhost:3000",
        url: "http://localhost:3000/signin",
      });
      await new Promise((r) => setTimeout(r, 50));

      assert.deepEqual(saved, [
        {
          site: "http://localhost:3000",
          account: "dev@localhost",
          password: "local-dev-password",
        },
      ]);
    } finally {
      tracker.dispose();
    }
  });

  it("cancels tentative save on HTTP 401/403, form_error, or SPA login form re-appearance", async () => {
    const { saved, vault } = createFakeVault();
    const tracker = new BrowserLoginCaptureTracker({
      vault,
      commitGraceMs: 60,
      verifyTimeoutMs: 500,
    });
    try {
      // Case 1: SPA spinner removes form, then POST returns 401 within grace window
      tracker.handleEvent(20, {
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "alice@example.com",
        password: "wrong-password",
      });
      tracker.handleEvent(20, {
        type: "form_gone",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
      });
      tracker.onHttpResponse(20, {
        url: "https://app.example.com/api/auth/login",
        method: "POST",
        statusCode: 401,
      });

      // Case 2: Page shows inline form_error
      tracker.handleEvent(21, {
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "bob@example.com",
        password: "wrong-password-2",
      });
      tracker.handleEvent(21, {
        type: "form_error",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
      });

      // Case 3: Spinner hides form briefly, then login form re-appears on same login route
      tracker.handleEvent(22, {
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "carol@example.com",
        password: "wrong-password-3",
      });
      tracker.handleEvent(22, {
        type: "form_gone",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
      });
      tracker.handleEvent(22, {
        type: "form_state",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        hasPasswordField: true,
      });

      // Case 4: Non-loopback plain HTTP is rejected
      tracker.handleEvent(23, {
        type: "candidate",
        origin: "http://insecure.example.com",
        url: "http://insecure.example.com/login",
        account: "dave@example.com",
        password: "pw",
      });
      tracker.onNavigation(23, "http://insecure.example.com/home");

      await new Promise((r) => setTimeout(r, 110));
      assert.equal(saved.length, 0);
    } finally {
      tracker.dispose();
    }
  });

  it("commits OAuth popup login on close and respects setEnabled(false)", async () => {
    const { saved, vault } = createFakeVault();
    const tracker = new BrowserLoginCaptureTracker({
      vault,
      commitGraceMs: 100,
      verifyTimeoutMs: 500,
    });
    try {
      tracker.handleEvent(
        30,
        {
          type: "candidate",
          origin: "https://sso.example.com",
          url: "https://sso.example.com/oauth/authorize",
          account: "sso@example.com",
          password: "sso-password",
        },
        { isPopup: true },
      );
      const committed = await tracker.onWebContentsClosed(30, { isPopup: true });
      assert.equal(committed, true);
      assert.equal(saved.length, 1);

      // Turning auto-save off blocks new captures
      tracker.setEnabled(false);
      tracker.handleEvent(31, {
        type: "candidate",
        origin: "https://app.example.com",
        url: "https://app.example.com/login",
        account: "disabled@example.com",
        password: "pw",
      });
      tracker.onNavigation(31, "https://app.example.com/home");
      await new Promise((r) => setTimeout(r, 130));
      assert.equal(saved.length, 1);
    } finally {
      tracker.dispose();
    }
  });
});
