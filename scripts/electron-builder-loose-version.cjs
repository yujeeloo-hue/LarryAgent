const FOUR_PART = /^\d+\.\d+\.\d+\.\d+$/;

function patch() {
  let target;
  try {
    target = require.resolve("app-builder-lib/out/util/normalizePackageData.js", {
      paths: [process.cwd(), __dirname],
    });
  } catch {
    return;
  }
  const mod = require(target);
  if (!mod || typeof mod.normalizePackageData !== "function" || mod.__jellybotLooseVersion) return;
  const original = mod.normalizePackageData;
  mod.normalizePackageData = function normalizePackageData(data, warn) {
    const version = data && typeof data.version === "string" ? data.version : null;
    if (!version || !FOUR_PART.test(version)) return original(data, warn);
    data.version = version.split(".").slice(0, 3).join(".");
    try {
      return original(data, warn);
    } finally {
      data.version = version;
    }
  };
  mod.__jellybotLooseVersion = true;
}

patch();
