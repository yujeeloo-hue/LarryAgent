import assert from "node:assert/strict";
import test from "node:test";

import { renderUnit, unitMatchesInstall } from "./unitRender.js";

const SERVICE_UNIT = `[Unit]
Description=JellyBot Agent
[Service]
User=jellybot-agent
ExecStart=/opt/jellybot-agentd/current/bin/agentd run
`;

test("renderUnit leaves the default installation untouched", () => {
  assert.equal(renderUnit(SERVICE_UNIT, "/opt/jellybot-agentd"), SERVICE_UNIT);
});

test("renderUnit rewrites the prefix for a custom install root", () => {
  const rendered = renderUnit(SERVICE_UNIT, "/srv/agentd");
  assert.match(rendered, /ExecStart=\/srv\/agentd\/current\/bin\/agentd run/);
  assert.doesNotMatch(rendered, /\/opt\/jellybot-agentd/);
});

test("unitMatchesInstall accepts byte-identical and rendered units", () => {
  const rendered = renderUnit(SERVICE_UNIT, "/srv/agentd");
  assert.equal(unitMatchesInstall(SERVICE_UNIT, SERVICE_UNIT, "/opt/jellybot-agentd"), true);
  assert.equal(unitMatchesInstall(rendered, SERVICE_UNIT, "/srv/agentd"), true);
});

test("unitMatchesInstall keeps a unit that already launches from this tree", () => {
  // Hand-edited hardening/user lines must survive an installer re-run.
  const edited = SERVICE_UNIT.replace("User=jellybot-agent", "User=custom-agent")
    .replace("ExecStart=/opt/jellybot-agentd", "ExecStart=/srv/agentd");
  assert.equal(unitMatchesInstall(edited, SERVICE_UNIT, "/srv/agentd"), true);
});

test("unitMatchesInstall rejects a unit pointing at another installation", () => {
  assert.equal(unitMatchesInstall(SERVICE_UNIT, SERVICE_UNIT, "/srv/agentd"), false);
});
