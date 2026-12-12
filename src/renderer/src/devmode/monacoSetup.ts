import EditorWorker from "monaco-editor/editor/editor.worker.js?worker&inline";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker&inline";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker&inline";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker&inline";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker&inline";
import {
  conf as stockCppConf,
  language as stockCppLanguage,
} from "monaco-editor/languages/definitions/cpp/cpp.js";
import { language as stockLuaLanguage } from "monaco-editor/languages/definitions/lua/lua.js";
import type * as MonacoNs from "monaco-editor";
import { devModeScrollbarColors } from "./editorStyle.js";
import {
  DEV_MODE_EDITOR_PALETTES,
  getDevModeEditorPalette,
  subscribeDevModePreferences,
  type DevModeSyntaxColors,
} from "../state/devModePreferences.js";
import { buildUnrealCppLanguage } from "./unrealCppTokens.js";
import { buildCppLanguageConfiguration } from "./cppLanguageConfig.js";
import { buildLuaLanguage, type StockLuaLanguage } from "./luaTokens.js";
import { TS_WORKER_MODE_CONFIGURATION } from "./tsFeatures.js";

export type MonacoApi = typeof MonacoNs;

type MonarchLanguageArg = Parameters<
  MonacoApi["languages"]["setMonarchTokensProvider"]
>[1];

const DEV_MODE_EDITOR_BG = "#080808cc";

function editorThemeName(palette: string): string {
  return `jellybot-${palette === "contrast" ? "high-contrast" : palette}`;
}

export function resolveDevModeTheme(): string {
  return editorThemeName(getDevModeEditorPalette());
}

let monacoPromise: Promise<MonacoApi> | null = null;

export function loadMonaco(): Promise<MonacoApi> {
  if (!monacoPromise) {
    monacoPromise = (async () => {
      const monaco = await import("monaco-editor");
      installWorkers();
      defineTheme(monaco);
      installUnrealCpp(monaco);
      deferTypeScriptToLanguageServer(monaco);
      monaco.languages.setMonarchTokensProvider(
        "lua",
        buildLuaLanguage(stockLuaLanguage as unknown as StockLuaLanguage) as MonarchLanguageArg,
      );
      observeEditorTheme(monaco);
      remeasureAfterFontsLoad(monaco);
      return monaco;
    })();
  }
  return monacoPromise;
}

function observeEditorTheme(monaco: MonacoApi): void {
  const root = document.documentElement;
  const sync = (): void => {
    const palette = getDevModeEditorPalette();
    const background = palette === "dark" ? DEV_MODE_EDITOR_BG : DEV_MODE_EDITOR_PALETTES[palette].colors.background;
    root.style.setProperty("--devmode-editor-bg", background);
    monaco.editor.setTheme(editorThemeName(palette));
  };
  sync();
  subscribeDevModePreferences(sync);
  new MutationObserver(sync).observe(root, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
}

function installUnrealCpp(monaco: MonacoApi): void {
  monaco.languages.setMonarchTokensProvider(
    "cpp",
    buildUnrealCppLanguage(stockCppLanguage) as MonarchLanguageArg,
  );
  const config = buildCppLanguageConfiguration(stockCppConf) as unknown as Parameters<
    MonacoApi["languages"]["setLanguageConfiguration"]
  >[1];
  monaco.languages.setLanguageConfiguration("cpp", config);
  monaco.languages.onLanguageEncountered("cpp", () => {
    void import("monaco-editor/languages/definitions/cpp/cpp.js")
      .catch(() => undefined)
      .then(() => {
        window.setTimeout(() => monaco.languages.setLanguageConfiguration("cpp", config), 0);
      });
  });
}

function deferTypeScriptToLanguageServer(monaco: MonacoApi): void {
  const { typescriptDefaults, javascriptDefaults } = monaco.typescript;
  for (const defaults of [typescriptDefaults, javascriptDefaults]) {
    defaults.setModeConfiguration(TS_WORKER_MODE_CONFIGURATION);
    defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
  }
}

function remeasureAfterFontsLoad(monaco: MonacoApi): void {
  document.fonts?.ready
    .then(() => {
      try {
        monaco.editor.remeasureFonts();
      } catch {
        }
    })
    .catch(() => undefined);
}


const degradedLabels = new Set<string>();

function nullWorker(label: string): Worker {
  if (!degradedLabels.has(label)) {
    degradedLabels.add(label);
    console.warn(
      `[devmode] Monaco worker "${label}" unavailable — degrading to main-thread highlighting (language services off)`,
    );
  }
  return {
    postMessage: () => undefined,
    terminate: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
    onmessage: null,
    onerror: null,
  } as unknown as Worker;
}

function installWorkers(): void {
  const scope = self as typeof self & {
    MonacoEnvironment?: MonacoNs.Environment;
  };
  scope.MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
      try {
        switch (label) {
          case "typescript":
          case "javascript":
            return new TsWorker();
          case "json":
            return new JsonWorker();
          case "css":
          case "scss":
          case "less":
            return new CssWorker();
          case "html":
          case "handlebars":
          case "razor":
            return new HtmlWorker();
          default:
            return new EditorWorker();
        }
      } catch (err) {
        console.warn("[devmode] worker construction failed:", err);
        return nullWorker(label);
      }
    },
  };
}


function syntaxRules(colors: DevModeSyntaxColors): MonacoNs.editor.ITokenThemeRule[] {
  const groups: [color: string, tokens: string[], fontStyle?: string][] = [
    [colors.text, ["", "identifier", "delimiter"]],
    [colors.comment, ["comment"], "italic"],
    [colors.comment, ["string.escape.delimiter", "delimiter.html"]],
    [colors.keyword, ["keyword", "keyword.flow", "metatag", "macro"]],
    [colors.string, ["string", "string.value.json", "regexp", "tag", "attribute.value", "attribute.value.html"]],
    [colors.type, [
      "keyword.type", "string.key.json", "type", "type.identifier", "type.ue", "namespace",
      "attribute.name", "class", "struct", "interface", "enum", "typeParameter",
    ]],
    [colors.annotation, ["annotation", "decorator"]],
    [colors.annotation, ["annotation.ue"], "bold"],
    [colors.annotationMeta, ["annotation.ue.meta"], "italic"],
    [colors.function, ["function", "support.function", "method", "event"]],
    [colors.number, [
      "number", "number.hex", "variable", "variable.ue", "variable.predefined", "variable.parameter",
      "constant", "parameter", "enumMember",
    ]],
    [colors.number, ["keyword.ue"], "bold"],
    [colors.operator, ["string.escape", "regexp.escape", "operator", "property"]],
  ];
  return groups.flatMap(([color, tokens, fontStyle]) => tokens.map((token) => ({
    token,
    foreground: color.slice(1),
    ...(fontStyle ? { fontStyle } : {}),
  })));
}

function defineTheme(monaco: MonacoApi): void {
  const dark = DEV_MODE_EDITOR_PALETTES.dark;
  const darkTheme: MonacoNs.editor.IStandaloneThemeData = {
    base: dark.base,
    inherit: true,
    rules: syntaxRules(dark.colors),
    colors: {
      "editor.background": DEV_MODE_EDITOR_BG,
      "editor.foreground": "#e4e9f2",
      "editorLineNumber.foreground": "#566172",
      "editorLineNumber.activeForeground": "#aab4c3",
      "editorCursor.foreground": "#00e5ff",
      "editor.selectionBackground": "#00e5ff26",
      "editor.inactiveSelectionBackground": "#00e5ff14",
      "editor.lineHighlightBackground": "#ffffff06",
      "editor.lineHighlightBorder": "#00000000",
      "editorIndentGuide.background1": "#ffffff0f",
      "editorIndentGuide.activeBackground1": "#ffffff26",
      "editorWhitespace.foreground": "#ffffff1a",
      "editorBracketMatch.background": "#00e5ff26",
      "editorBracketMatch.border": "#00e5ff66",
      "editorGutter.background": DEV_MODE_EDITOR_BG,
      "diffEditor.insertedLineBackground": "#3fb95021",
      "diffEditor.insertedTextBackground": "#3fb95033",
      "diffEditor.removedLineBackground": "#f8514921",
      "diffEditor.removedTextBackground": "#f8514933",
      "diffEditorGutter.insertedLineBackground": "#3fb9501a",
      "diffEditorGutter.removedLineBackground": "#f851491a",
      "diffEditorOverview.insertedForeground": "#3fb95066",
      "diffEditorOverview.removedForeground": "#f8514966",
      "diffEditor.border": "#ffffff12",
      "diffEditor.diagonalFill": "#ffffff0d",
      "editorWidget.background": "#1b1b1b",
      "editorWidget.border": "#ffffff12",
      "editorHoverWidget.border": "#ffffff12",
      "menu.background": "#0f0f0ff2",
      "menu.foreground": "#e4e9f2",
      "menu.separatorBackground": "#ffffff14",
      "editorActionList.background": "#0f0f0ff2",
      "editorActionList.foreground": "#e4e9f2",
      "editorActionList.focusBackground": "#00e5ff26",
      "editorActionList.focusForeground": "#e4e9f2",
      "editorSuggestWidget.background": "#0f0f0ff2",
      "editorSuggestWidget.border": "#ffffff2e",
      "editorSuggestWidget.foreground": "#d4d4d4",
      "editorSuggestWidget.selectedForeground": "#f2f2f2",
      "editorSuggestWidget.selectedBackground": "#00e5ff26",
      "editorSuggestWidget.highlightForeground": "#00e5ff",
      "editorSuggestWidget.focusHighlightForeground": "#79edff",
      "editorGhostText.foreground": "#9aa8bd",
      "editorGhostText.background": "#00000000",
      "editorHoverWidget.background": "#1b1b1b",
      "peekView.border": "#ffffff2e",
      "peekViewTitle.background": "#101010",
      "peekViewTitleLabel.foreground": "#e4e9f2",
      "peekViewTitleDescription.foreground": "#8290a8",
      "peekViewEditor.background": DEV_MODE_EDITOR_BG,
      "peekViewEditorGutter.background": DEV_MODE_EDITOR_BG,
      "peekViewEditor.matchHighlightBackground": "#00e5ff38",
      "peekViewResult.background": "#0f0f0f",
      "peekViewResult.fileForeground": "#39dfff",
      "peekViewResult.lineForeground": "#c9c9c9",
      "peekViewResult.matchHighlightBackground": "#00e5ff38",
      "peekViewResult.selectionBackground": "#00e5ff26",
      "list.focusBackground": "#00e5ff26",
      "list.focusForeground": "#e4e9f2",
      "list.activeSelectionBackground": "#00e5ff26",
      "list.activeSelectionForeground": "#e4e9f2",
      "list.inactiveSelectionBackground": "#ffffff12",
      "list.hoverBackground": "#ffffff0d",
      ...devModeScrollbarColors,
      "editorOverviewRuler.border": "#00000000",
      "editor.findMatchBackground": "#00e5ff38",
      "editor.findMatchHighlightBackground": "#00e5ff26",
      "editor.selectionHighlightBackground": "#00e5ff18",
    },
  };
  monaco.editor.defineTheme(editorThemeName("dark"), darkTheme);
  for (const [id, palette] of Object.entries(DEV_MODE_EDITOR_PALETTES)) {
    if (id === "dark") continue;
    const { base, colors } = palette;
    const surface = { "editor.background": colors.background, "editor.foreground": colors.text };
    if ("cursor" in palette) {
      const { cursor } = palette;
      monaco.editor.defineTheme(editorThemeName(id), {
        base,
        inherit: true,
        rules: syntaxRules(palette.colors),
        colors: {
          ...surface,
          "editorGutter.background": colors.background,
          "peekViewEditor.background": colors.background,
          "peekViewEditorGutter.background": colors.background,
          "editorLineNumber.foreground": colors.comment,
          "editorLineNumber.activeForeground": colors.text,
          "editorCursor.foreground": cursor,
          "editor.selectionBackground": `${cursor}24`,
          "editor.inactiveSelectionBackground": `${cursor}14`,
          "editor.lineHighlightBackground": `${cursor}0c`,
          "editor.lineHighlightBorder": "#00000000",
          "editorBracketHighlight.foreground1": palette.colors.type,
          "editorBracketHighlight.foreground2": palette.colors.annotation,
          "editorBracketHighlight.foreground3": colors.keyword,
          "editorBracketHighlight.foreground4": colors.function,
          "editorBracketHighlight.foreground5": colors.number,
          "editorBracketHighlight.foreground6": colors.string,
        },
      });
      continue;
    }
    monaco.editor.defineTheme(editorThemeName(id), {
      base,
      inherit: true,
      rules: [
        { token: "", foreground: colors.text.slice(1) },
        { token: "keyword", foreground: colors.keyword.slice(1) },
        { token: "string", foreground: colors.string.slice(1) },
        { token: "function", foreground: colors.function.slice(1) },
      ],
      colors: surface,
    });
  }
}
