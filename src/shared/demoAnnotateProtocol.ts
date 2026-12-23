export const LOCAL_FILE_SCHEME = "jellybot-file";

export const DEMO_ANNOTATE_QUERY_KEY = "annotate";
export const DEMO_ANNOTATE_QUERY_VALUE = "1";

export const DEMO_ANNOTATE_MSG = {
  ready: "larry-demo-annotate:ready",
  escape: "larry-demo-annotate:escape",
  scroll: "larry-demo-annotate:scroll",
  pinClicked: "larry-demo-annotate:pin-clicked",
  picked: "larry-demo-annotate:picked",
  setMode: "larry-demo-annotate:set-mode",
  syncMarks: "larry-demo-annotate:sync-marks",
  setDraftBox: "larry-demo-annotate:set-draft-box",
  setOverlayHidden: "larry-demo-annotate:set-overlay-hidden",
  overlayVisibility: "larry-demo-annotate:overlay-visibility",
  scrollTo: "larry-demo-annotate:scroll-to",
  resolveRects: "larry-demo-annotate:resolve-rects",
  resolvedRects: "larry-demo-annotate:resolved-rects",
} as const;
