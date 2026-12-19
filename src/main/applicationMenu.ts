import { app, Menu, type MenuItemConstructorOptions } from "electron";
import { t } from "../i18n/t.js";

function labeled(
  role: NonNullable<MenuItemConstructorOptions["role"]>,
  label: string,
): MenuItemConstructorOptions {
  return { role, label };
}

export function installApplicationMenu(): void {
  const name = app.name || "Larry Agent";
  const mac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [];

  if (mac) {
    template.push({
      label: name,
      submenu: [
        labeled("about", t("About {name}", { name })),
        { type: "separator" },
        labeled("services", t("Services")),
        { type: "separator" },
        labeled("hide", t("Hide {name}", { name })),
        labeled("hideOthers", t("Hide Others")),
        labeled("unhide", t("Show All")),
        { type: "separator" },
        labeled("quit", t("Quit {name}", { name })),
      ],
    });
  }

  template.push({
    label: t("File"),
    submenu: mac
      ? [labeled("close", t("Close"))]
      : [labeled("quit", t("Quit"))],
  });

  template.push({
    label: t("Edit"),
    submenu: [
      labeled("undo", t("Undo")),
      labeled("redo", t("Redo")),
      { type: "separator" },
      labeled("cut", t("Cut")),
      labeled("copy", t("Copy")),
      labeled("paste", t("Paste")),
      ...(mac ? [labeled("pasteAndMatchStyle", t("Paste and Match Style"))] : []),
      labeled("delete", t("Delete")),
      { type: "separator" },
      labeled("selectAll", t("Select All")),
      ...(mac
        ? [
            { type: "separator" as const },
            {
              label: t("Speech"),
              submenu: [
                labeled("startSpeaking", t("Start Speaking")),
                labeled("stopSpeaking", t("Stop Speaking")),
              ],
            },
          ]
        : []),
    ],
  });

  template.push({
    label: t("View"),
    submenu: [
      labeled("reload", t("Reload")),
      labeled("forceReload", t("Force Reload")),
      labeled("toggleDevTools", t("Toggle Developer Tools")),
      { type: "separator" },
      labeled("resetZoom", t("Actual Size")),
      labeled("zoomIn", t("Zoom In")),
      labeled("zoomOut", t("Zoom Out")),
      { type: "separator" },
      labeled("togglefullscreen", t("Toggle Full Screen")),
    ],
  });

  template.push({
    label: t("Window"),
    submenu: mac
      ? [
          labeled("minimize", t("Minimize")),
          labeled("zoom", t("Zoom")),
          { type: "separator" },
          labeled("front", t("Bring All to Front")),
          { type: "separator" },
          { role: "window" },
        ]
      : [labeled("minimize", t("Minimize")), labeled("close", t("Close"))],
  });

  template.push({
    label: t("Help"),
    role: "help",
    submenu: [],
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
