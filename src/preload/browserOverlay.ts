import { contextBridge, ipcRenderer } from "electron";
import {
  BROWSER_OVERLAY_TO_MAIN_CHANNEL,
  BROWSER_OVERLAY_TO_VIEW_CHANNEL,
} from "../shared/browser.js";

contextBridge.exposeInMainWorld("browserOverlayBridge", {
  send: (payload: unknown) => {
    ipcRenderer.send(BROWSER_OVERLAY_TO_MAIN_CHANNEL, payload);
  },
  onState: (listener: (state: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: unknown): void => {
      listener(state);
    };
    ipcRenderer.on(BROWSER_OVERLAY_TO_VIEW_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(BROWSER_OVERLAY_TO_VIEW_CHANNEL, wrapped);
    };
  },
});
