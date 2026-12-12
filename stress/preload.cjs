const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("stress", {
  config: () => ipcRenderer.invoke("stress:config"),
  mainMetrics: (reset) => ipcRenderer.invoke("stress:main-metrics", Boolean(reset)),
  compact: (messages) => ipcRenderer.invoke("stress:compact", messages),
  compactSoak: (passes) => ipcRenderer.invoke("stress:compact-soak", passes),
  finish: (stats) => ipcRenderer.invoke("stress:finish", stats),
  fail: (message) => ipcRenderer.send("stress:fail", String(message)),
});

contextBridge.exposeInMainWorld("jellybot", {
  platform: process.platform,
  readFileForEditor: (targetPath) => ipcRenderer.invoke("stress:read-file", targetPath),
  writeTextFile: (targetPath, content, hadBom) => ipcRenderer.invoke("stress:write-file", targetPath, content, hadBom),
  getVcsFileBase: (root, targetPath) => ipcRenderer.invoke("stress:vcs-base", root, targetPath),
  getVcsFileDiff: (root, targetPath) => ipcRenderer.invoke("stress:vcs-diff", root, targetPath),
});
