import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = join(dirname(import.meta.filename), "..", "..");
const installSh = join(repoRoot, "relay", "install.sh");
const unitTemplate = join(repoRoot, "relay", "jellybot-relay.service");
const sh = process.platform === "win32" ? "sh" : "/bin/sh";

describe("relay self-host installer", () => {
  const script = readFileSync(installSh, "utf8");

  it("parses under a POSIX shell", () => {
    const r = spawnSync(sh, ["-n", installSh], { encoding: "utf8" });
    assert.equal(r.status, 0, `sh -n failed: ${r.stderr}`);
  });

  it("prints usage and exits 0 before any preflight", () => {
    const r = spawnSync(sh, [installSh, "--help"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /--version=X\.Y\.Z/);
    assert.match(r.stdout, /--no-systemd/);
    assert.match(r.stdout, /--prefix=DIR/);
  });

  it("documents the guided flow next to the silent one", () => {
    const r = spawnSync(sh, [installSh, "--help"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    for (const flag of ["--interactive", "--non-interactive", "--dry-run", "--domain=HOST", "--proxy=caddy", "--admin-password=PW"]) {
      assert.match(r.stdout, new RegExp(flag.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&")), `usage omits ${flag}`);
    }
  });

  it("asks on /dev/tty so a piped script keeps its own stdin", () => {
    assert.match(script, /PROMPT_SRC=tty/);
    assert.match(script, /read -r _reply < \/dev\/tty/);
    assert.match(script, /if \(: <\/dev\/tty\) 2>\/dev\/null/);
  });

  it("walks the guide from piped answers and reports the plan without writing", () => {
    const answers = ["/tmp/relay-guided", "9123", "relay.example.com", "2", "ops", "s3cretpw", "y"].join("\n") + "\n";
    const r = spawnSync(sh, ["install.sh", "--interactive", "--dry-run"], {
      cwd: join(repoRoot, "relay"),
      encoding: "utf8",
      input: answers,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /\[1\/4\] Install location/);
    assert.match(r.stderr, /Continue\? \(y\/N\)/);
    assert.match(r.stdout, /^\[dry-run\] nothing is written/m);
    assert.match(r.stdout, /prefix   : \/tmp\/relay-guided/);
    assert.match(r.stdout, /Environment=RELAY_PORT=9123/);
    assert.match(r.stdout, /EnvironmentFile=-\/tmp\/relay-guided\/relay\.env/);
    assert.match(r.stdout, /admin    : ops \(password from/);
    assert.match(r.stdout, /server_name relay\.example\.com;/);
    assert.match(r.stdout, /proxy_pass http:\/\/127\.0\.0\.1:9123;/);
  });

  it("aborts the guide on a declined confirmation", () => {
    const answers = ["/tmp/relay-guided", "9123", "", "ops", "pw123456", "n"].join("\n") + "\n";
    const r = spawnSync(sh, ["install.sh", "--interactive", "--dry-run"], {
      cwd: join(repoRoot, "relay"),
      encoding: "utf8",
      input: answers,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Cancelled — nothing was written/);
    assert.equal(r.stdout.includes("--- systemd unit ---"), false);
  });

  it("rejects a bad port and an unknown proxy before any preflight", () => {
    const badPort = spawnSync(sh, [installSh, "--port=abc"], { encoding: "utf8" });
    assert.notEqual(badPort.status, 0);
    assert.match(badPort.stderr, /--port needs a number between 1 and 65535/);

    const badProxy = spawnSync(sh, [installSh, "--proxy=ftp"], { encoding: "utf8" });
    assert.notEqual(badProxy.status, 0);
    assert.match(badProxy.stderr, /--proxy must be caddy, nginx or none/);
  });

  it("keeps console credentials out of the unit and in a 0600 env file", () => {
    assert.match(script, /RELAY_ADMIN_PASSWORD/);
    assert.match(script, /chmod 600 "\$PREFIX\/relay\.env"/);
    const unit = readFileSync(unitTemplate, "utf8");
    assert.match(unit, /^EnvironmentFile=-__PREFIX__\/relay\.env$/m);
    assert.doesNotMatch(script, /Environment=RELAY_ADMIN_PASSWORD/);
  });

  it("backs up a reverse proxy config before rewriting it", () => {
    assert.match(script, /cp -a "\$caddyfile" "\$caddyfile\.bak-\$ts"/);
    assert.match(script, /cp -a "\$UNIT_PATH"/);
    assert.match(script, /nginx -t/);
    assert.match(script, /caddy validate/);
  });

  it("rejects unknown arguments", () => {
    const r = spawnSync(sh, [installSh, "--bogus"], { encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /unknown argument/);
  });

  it("never deletes anything except its own /tmp scratch files", () => {
    const offenders = script
      .split("\n")
      .map((line, i) => ({ line: line.trim(), no: i + 1 }))
      .filter(({ line }) => /^rm\s/.test(line))
      .filter(({ line }) => !line.startsWith('rm -rf "$tmpdir"') && !line.startsWith("rm -f \"$unit_new\""));
    assert.deepEqual(offenders, [], "installer grew an rm outside its own scratch files");
  });

  it("pins downloads against the manifest sha256", () => {
    assert.match(script, /sha256sum -c/);
    assert.match(script, /larryagent\.online\/download\/downloads\.json/);
    assert.match(script, /jellybot\.cloud\/download\/downloads\.json/);
  });

  it("derives download URLs from the manifest URL without doubling /download/", () => {
    assert.match(script, /base_url="\$\{url%\/download\/downloads\.json\}"/);
    const doubled = script.split("\n").filter((l) => /\$\{base_url\}\/download\/download\//.test(l));
    assert.deepEqual(doubled, []);
  });

  it("surfaces the first-run console credential, keeps data untouched", () => {
    assert.match(script, /web console login/);
    assert.doesNotMatch(script, /rm\s+-[^\n]*data/);
  });

  it("moves replaced files aside instead of overwriting in place", () => {
    assert.match(script, /\.bak-\$ts/);
    assert.match(script, /mv "\$PREFIX\/\$item" "\$PREFIX\/\$item\.bak-\$ts"/);
  });

  it("polls /api/health after start", () => {
    assert.match(script, /\/api\/health/);
  });
});

describe("relay systemd unit template", () => {
  const unit = readFileSync(unitTemplate, "utf8");

  it("carries the placeholders install.sh substitutes", () => {
    for (const token of ["__PREFIX__", "__PORT__", "__BASE_PATH__", "__NODE__"]) {
      assert.ok(unit.includes(token), `missing placeholder ${token}`);
    }
  });

  it("keeps the hardened production shape", () => {
    assert.match(unit, /^ProtectSystem=strict$/m);
    assert.match(unit, /^ReadWritePaths=__PREFIX__\/data$/m);
    assert.match(unit, /^Restart=on-failure$/m);
    assert.match(unit, /^NoNewPrivileges=true$/m);
    assert.match(unit, /^Environment=RELAY_HOST=127\.0\.0\.1$/m);
  });
});
