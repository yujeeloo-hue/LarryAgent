export type ThirdPaneGlassIconName =
  | "overview"
  | "task"
  | "background"
  | "subagents"
  | "diff"
  | "demo"
  | "images"
  | "docs"
  | "refs"
  | "collapse";

export type ThirdPaneIconTheme = "dark" | "light";

const TASK_TILE = '<rect x="2.1" y="2.1" width="19.8" height="19.8" rx="3.9"/>';
const TASK_GLYPH = `<path d="m5.55 8.15 1.52 1.55 2.77-3.05M12.6 8.35h5.6M12.6 15.6h5.6"/>
  <circle cx="7.65" cy="15.6" r="1.7"/>`;

const GLASS_MONITOR_PATH =
  "M4.1 3h15.8a2.6 2.6 0 0 1 2.6 2.6v9.3a2.6 2.6 0 0 1-2.6 2.6h-4.5q-.4 0-.3.4l.46 1.74q.1.36.48.36h.56a.9.9 0 0 1 0 1.8H7.4a.9.9 0 0 1 0-1.8h.56q.38 0 .48-.36l.46-1.74q.1-.4-.3-.4H4.1a2.6 2.6 0 0 1-2.6-2.6V5.6A2.6 2.6 0 0 1 4.1 3Z";

const GLASS_BOOK_PATH =
  "M6.2 2H18.6A1.8 1.8 0 0 1 20.4 3.8V14.8A1.6 1.6 0 0 1 18.8 16.4H7.5A1.7 1.7 0 0 0 7.5 19.8H19.3A1.1 1.1 0 0 1 19.3 22H7.5A3.9 3.9 0 0 1 3.6 18.1V4.6A2.6 2.6 0 0 1 6.2 2Z";

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

function buildGlassIcons(theme: ThirdPaneIconTheme): Record<ThirdPaneGlassIconName, string> {
  const isLight = theme === "light";
  const p = isLight
    ? {
        body0: "#1e2631", body0Op: "0.11",
        body1: "#1e2631", body1Op: "0.16",
        alt0: "#1e2631", alt0Op: "0.18",
        alt1: "#1e2631", alt1Op: "0.23",
        rim0: "#1b232e", rim0Op: "0.42",
        rim1: "#1b232e", rim1Op: "0.30",
        seam: "#1b232e", seamOp: "0.24",
        glyph: "#1c2430", glyphOp: "0.58",
        screen: "#1e2631", screenOp: "0.09",
        mtn0: "#1b232e", mtn0Op: "0.26",
        mtn1: "#1b232e", mtn1Op: "0.34",
        orb: "#ffffff", orbOp: "0.90",
        orbStroke: ' stroke="#1b232e" stroke-opacity="0.28" stroke-width="0.65"',
        pageFill: "#ffffff", pageOp: "0.94",
        pageStroke: ' stroke="#1b232e" stroke-opacity="0.30" stroke-width="0.75"',
        pageLine: "#1b232e", pageLineOp: "0.24",
        bookBar: "#ffffff", bookBarOp: "0.92",
        bookBarStroke: ' stroke="#1b232e" stroke-opacity="0.22" stroke-width="0.6"',
      }
    : {
        body0: "#ffffff", body0Op: "0.17",
        body1: "#ffffff", body1Op: "0.11",
        alt0: "#ffffff", alt0Op: "0.10",
        alt1: "#ffffff", alt1Op: "0.06",
        rim0: "#ffffff", rim0Op: "0.52",
        rim1: "#ffffff", rim1Op: "0.34",
        seam: "#ffffff", seamOp: "0.28",
        glyph: "#ffffff", glyphOp: "0.66",
        screen: "#ffffff", screenOp: "0.09",
        mtn0: "#ffffff", mtn0Op: "0.25",
        mtn1: "#ffffff", mtn1Op: "0.17",
        orb: "#ffffff", orbOp: "0.70",
        orbStroke: "",
        pageFill: "#ffffff", pageOp: "0.84",
        pageStroke: "",
        pageLine: "#1b2028", pageLineOp: "0.24",
        bookBar: "#ffffff", bookBarOp: "0.78",
        bookBarStroke: "",
      };

  const sharedDefs = `
    <linearGradient id="g-body" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="${p.body0}" stop-opacity="${p.body0Op}"/>
      <stop offset="1" stop-color="${p.body1}" stop-opacity="${p.body1Op}"/>
    </linearGradient>
    <linearGradient id="g-alt" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="${p.alt0}" stop-opacity="${p.alt0Op}"/>
      <stop offset="1" stop-color="${p.alt1}" stop-opacity="${p.alt1Op}"/>
    </linearGradient>
    <linearGradient id="g-rim" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="${p.rim0}" stop-opacity="${p.rim0Op}"/>
      <stop offset="1" stop-color="${p.rim1}" stop-opacity="${p.rim1Op}"/>
    </linearGradient>`;

  return {
    overview: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>${sharedDefs}</defs>
  <rect x="2.35" y="2.35" width="8.3" height="8.3" rx="2.45" fill="url(#g-body)" stroke="url(#g-rim)" stroke-width="1.15"/>
  <rect x="13.35" y="2.35" width="8.3" height="8.3" rx="2.45" fill="url(#g-alt)" stroke="url(#g-rim)" stroke-width="1.15"/>
  <rect x="2.35" y="13.35" width="8.3" height="8.3" rx="2.45" fill="url(#g-alt)" stroke="url(#g-rim)" stroke-width="1.15"/>
  <rect x="13.35" y="13.35" width="8.3" height="8.3" rx="2.45" fill="url(#g-body)" stroke="url(#g-rim)" stroke-width="1.15"/>
</svg>`),

    task: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>${sharedDefs}</defs>
  <g fill="url(#g-body)" stroke="url(#g-rim)" stroke-width="1.2">${TASK_TILE}</g>
  <g fill="none" stroke="${p.glyph}" stroke-opacity="${p.glyphOp}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round">${TASK_GLYPH}</g>
</svg>`),

    background: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    ${sharedDefs}
    <rect id="bg-tile" x="2.1" y="2.6" width="19.8" height="18.8" rx="3.9"/>
    <clipPath id="bg-clip"><use href="#bg-tile"/></clipPath>
  </defs>
  <g clip-path="url(#bg-clip)">
    <rect x="2.1" y="2.6" width="19.8" height="5.2" fill="url(#g-alt)"/>
    <rect x="2.1" y="7.8" width="19.8" height="13.6" fill="url(#g-body)"/>
    <line x1="2.2" y1="7.8" x2="21.8" y2="7.8" stroke="${p.seam}" stroke-opacity="${p.seamOp}" stroke-width="0.95"/>
  </g>
  <use href="#bg-tile" fill="none" stroke="url(#g-rim)" stroke-width="1.2"/>
  <path d="M6.4 11.4l2.9 2.65-2.9 2.65M11.6 16.7h5.2" fill="none" stroke="${p.glyph}" stroke-opacity="${p.glyphOp}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`),

    subagents: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>${sharedDefs}</defs>
  <rect x="10.95" y="4.2" width="2.1" height="2.6" rx="1.05" fill="url(#g-alt)" stroke="url(#g-rim)" stroke-width="0.95"/>
  <circle cx="12" cy="3.1" r="1.75" fill="url(#g-alt)" stroke="url(#g-rim)" stroke-width="1.05"/>
  <rect x="2.2" y="6.6" width="19.6" height="15" rx="4.6" fill="url(#g-body)" stroke="url(#g-rim)" stroke-width="1.2"/>
  <rect x="7.2" y="11.35" width="2.8" height="3.6" rx="1.4" fill="${p.glyph}" fill-opacity="${p.glyphOp}"/>
  <rect x="14" y="11.35" width="2.8" height="3.6" rx="1.4" fill="${p.glyph}" fill-opacity="${p.glyphOp}"/>
</svg>`),

    diff: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    ${sharedDefs}
    <rect id="diff-tile" x="2.1" y="2.1" width="19.8" height="19.8" rx="3.9"/>
    <clipPath id="diff-clip"><use href="#diff-tile"/></clipPath>
  </defs>
  <g clip-path="url(#diff-clip)">
    <rect x="2.1" y="2.1" width="9.9" height="19.8" fill="url(#g-body)"/>
    <rect x="12" y="2.1" width="9.9" height="19.8" fill="url(#g-alt)"/>
    <line x1="12" y1="2.2" x2="12" y2="21.8" stroke="${p.seam}" stroke-opacity="${p.seamOp}" stroke-width="1.0"/>
  </g>
  <use href="#diff-tile" fill="none" stroke="url(#g-rim)" stroke-width="1.2"/>
  <path d="M5 12h4.2M14.8 12h4.2M16.9 9.9v4.2" fill="none" stroke="${p.glyph}" stroke-opacity="${p.glyphOp}" stroke-width="1.75" stroke-linecap="round"/>
</svg>`),

    demo: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    ${sharedDefs}
    <path id="mon-shape" d="${GLASS_MONITOR_PATH}"/>
    <clipPath id="mon-clip"><use href="#mon-shape"/></clipPath>
  </defs>
  <g clip-path="url(#mon-clip)">
    <rect width="24" height="24" fill="url(#g-body)"/>
    <rect x="3.5" y="4.8" width="17" height="10.6" rx="1.3" fill="${p.screen}" fill-opacity="${p.screenOp}"/>
    <rect x="6" y="17.5" width="12" height="4.8" fill="url(#g-alt)"/>
  </g>
  <use href="#mon-shape" fill="none" stroke="url(#g-rim)" stroke-width="1.18" stroke-linejoin="round"/>
</svg>`),

    images: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    ${sharedDefs}
    <linearGradient id="g-mtn" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="${p.mtn0}" stop-opacity="${p.mtn0Op}"/>
      <stop offset="1" stop-color="${p.mtn1}" stop-opacity="${p.mtn1Op}"/>
    </linearGradient>
    <rect id="img-tile" x="2.1" y="2.8" width="19.8" height="18.4" rx="4.2"/>
    <clipPath id="img-clip"><use href="#img-tile"/></clipPath>
  </defs>
  <g clip-path="url(#img-clip)">
    <use href="#img-tile" fill="url(#g-body)"/>
    <path d="m0 17.45 8.4-6.55q1.02-.8 1.91.18l3.67 4.02 2.3-2.43q.85-.88 1.76.02L24 18.15V24H0Z" fill="url(#g-mtn)"/>
  </g>
  <use href="#img-tile" fill="none" stroke="url(#g-rim)" stroke-width="1.2"/>
  <circle cx="7.45" cy="7.9" r="1.95" fill="${p.orb}" fill-opacity="${p.orbOp}"${p.orbStroke}/>
</svg>`),

    docs: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>${sharedDefs}</defs>
  <rect x="2.8" y="2.1" width="18.4" height="19.8" rx="3.0" fill="url(#g-body)" stroke="url(#g-rim)" stroke-width="1.2"/>
  <rect x="7.3" y="8.1" width="9.4" height="2.2" rx="1.1" fill="${p.glyph}" fill-opacity="${p.glyphOp}"/>
  <rect x="7.3" y="13.2" width="7.2" height="2.2" rx="1.1" fill="${p.glyph}" fill-opacity="${p.glyphOp}"/>
</svg>`),

    refs: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    ${sharedDefs}
    <path id="book-shape" d="${GLASS_BOOK_PATH}"/>
    <clipPath id="book-clip"><use href="#book-shape"/></clipPath>
  </defs>
  <path d="M7.5 16.4H19.3V19.8H7.5A1.7 1.7 0 0 1 7.5 16.4Z" fill="${p.pageFill}" fill-opacity="${p.pageOp}"${p.pageStroke}/>
  <rect x="7.7" y="17.68" width="10.8" height="0.84" rx="0.42" fill="${p.pageLine}" fill-opacity="${p.pageLineOp}"/>
  <g clip-path="url(#book-clip)">
    <rect width="24" height="24" fill="url(#g-body)"/>
    <rect x="3.6" y="2" width="3.1" height="20" fill="url(#g-alt)"/>
    <line x1="6.7" y1="2.2" x2="6.7" y2="16.3" stroke="${p.seam}" stroke-opacity="${p.seamOp}" stroke-width="0.9"/>
  </g>
  <use href="#book-shape" fill="none" stroke="url(#g-rim)" stroke-width="1.18" stroke-linejoin="round"/>
  <rect x="8.1" y="7.85" width="8.3" height="2.2" rx="1.1" fill="${p.bookBar}" fill-opacity="${p.bookBarOp}"${p.bookBarStroke}/>
</svg>`),

    collapse: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    ${sharedDefs}
    <rect id="col-tile" x="2.1" y="2.6" width="19.8" height="18.8" rx="3.9"/>
    <clipPath id="col-clip"><use href="#col-tile"/></clipPath>
  </defs>
  <g clip-path="url(#col-clip)">
    <rect x="2.1" y="2.6" width="12.2" height="18.8" fill="url(#g-alt)"/>
    <rect x="14.3" y="2.6" width="7.6" height="18.8" fill="url(#g-body)"/>
    <line x1="14.3" y1="2.7" x2="14.3" y2="21.3" stroke="${p.seam}" stroke-opacity="${p.seamOp}" stroke-width="1.0"/>
  </g>
  <use href="#col-tile" fill="none" stroke="url(#g-rim)" stroke-width="1.2"/>
  <path d="M6.8 9.2l2.9 2.8-2.9 2.8" fill="none" stroke="${p.glyph}" stroke-opacity="${p.glyphOp}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`),
  };
}

function buildColorIcons(theme: ThirdPaneIconTheme): Record<ThirdPaneGlassIconName, string> {
  const isLight = theme === "light";
  return {
    overview: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-ov-base" x2="1" y2="1"><stop stop-color="#21d3ef"/><stop offset=".52" stop-color="#168bff"/><stop offset="1" stop-color="#4640ee"/></linearGradient>
    <linearGradient id="c-ov-depth" x2="1" y2="1"><stop stop-color="#158df4"/><stop offset="1" stop-color="#3d2dd1"/></linearGradient>
    <clipPath id="c-ov-clip">
      <rect x="2.35" y="2.35" width="8.3" height="8.3" rx="2.45"/>
      <rect x="13.35" y="2.35" width="8.3" height="8.3" rx="2.45"/>
      <rect x="2.35" y="13.35" width="8.3" height="8.3" rx="2.45"/>
      <rect x="13.35" y="13.35" width="8.3" height="8.3" rx="2.45"/>
    </clipPath>
  </defs>
  <g clip-path="url(#c-ov-clip)">
    <rect width="24" height="24" fill="url(#c-ov-base)"/>
    <path d="M0 15.2 24 7.8V24H0Z" fill="url(#c-ov-depth)" opacity=".55"/>
  </g>
</svg>`),

    task: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-base" x2="1" y2="1"><stop stop-color="#62e6a6"/><stop offset=".52" stop-color="#19c595"/><stop offset="1" stop-color="#00a3ae"/></linearGradient>
    <linearGradient id="c-depth" x2="1" y2="1"><stop stop-color="#04bd80"/><stop offset="1" stop-color="#008990"/></linearGradient>
    <clipPath id="c-clip">${TASK_TILE}</clipPath>
  </defs>
  <g clip-path="url(#c-clip)">
    <rect width="24" height="24" fill="url(#c-base)"/>
    <path d="M0 15.2 24 7.8V24H0Z" fill="url(#c-depth)" opacity=".55"/>
  </g>
  <g fill="none" stroke="#ffffff" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round">${TASK_GLYPH}</g>
</svg>`),

    background: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-bg-base" x2="1" y2="1"><stop stop-color="#4ee685"/><stop offset=".5" stop-color="#1ab85c"/><stop offset="1" stop-color="#0b8756"/></linearGradient>
    <linearGradient id="c-bg-depth" x2="1" y2="1"><stop stop-color="#12a350"/><stop offset="1" stop-color="#086b49"/></linearGradient>
    <clipPath id="c-bg-clip"><rect x="2.1" y="2.6" width="19.8" height="18.8" rx="3.9"/></clipPath>
  </defs>
  <g clip-path="url(#c-bg-clip)">
    <rect width="24" height="24" fill="url(#c-bg-base)"/>
    <path d="M0 15.6 24 8.2V24H0Z" fill="url(#c-bg-depth)" opacity=".55"/>
    <rect x="2.1" y="2.6" width="19.8" height="5.2" fill="#ffffff" fill-opacity=".16"/>
    <line x1="2.2" y1="7.8" x2="21.8" y2="7.8" stroke="#ffffff" stroke-opacity=".26" stroke-width="0.9"/>
  </g>
  <path d="M6.4 11.4l2.9 2.65-2.9 2.65M11.6 16.7h5.2" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`),

    subagents: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-sa-g" x2="1" y2="1"><stop stop-color="#3aebc3"/><stop offset=".52" stop-color="#16c9be"/><stop offset="1" stop-color="#209cb4"/></linearGradient>
    <linearGradient id="c-sa-p" x2="1" y2="1"><stop stop-color="#19c6ae"/><stop offset="1" stop-color="#21879f"/></linearGradient>
    <clipPath id="c-sa-c"><rect x="2.2" y="6.6" width="19.6" height="15" rx="4.6"/><rect x="10.95" y="3.3" width="2.1" height="4" rx="1.05"/><circle cx="12" cy="3.1" r="1.75"/></clipPath>
    <mask id="c-sa-m"><rect width="24" height="24" fill="white"/><rect x="7.2" y="11.35" width="2.8" height="3.6" rx="1.4" fill="black"/><rect x="14" y="11.35" width="2.8" height="3.6" rx="1.4" fill="black"/></mask>
  </defs>
  <g clip-path="url(#c-sa-c)" mask="url(#c-sa-m)">
    <rect width="24" height="24" fill="url(#c-sa-g)"/>
    <path d="M0 17.8 24 10.2V24H0Z" fill="url(#c-sa-p)" opacity=".66"/>
  </g>
</svg>`),

    diff: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <clipPath id="c-diff-clip"><rect x="2.1" y="2.1" width="19.8" height="19.8" rx="3.9"/></clipPath>
    <linearGradient id="c-diff-l" gradientUnits="userSpaceOnUse" x1="2" y1="2" x2="12" y2="22"><stop stop-color="#38aaff"/><stop offset="1" stop-color="#6261ee"/></linearGradient>
    <linearGradient id="c-diff-r" gradientUnits="userSpaceOnUse" x1="12" y1="2" x2="22" y2="22"><stop stop-color="#c783f4"/><stop offset="1" stop-color="#8550e5"/></linearGradient>
  </defs>
  <g clip-path="url(#c-diff-clip)">
    <rect x="2.1" y="2.1" width="9.9" height="19.8" fill="url(#c-diff-l)"/>
    <rect x="12" y="2.1" width="9.9" height="19.8" fill="url(#c-diff-r)"/>
  </g>
  <path d="M5 12h4.2M14.8 12h4.2M16.9 9.9v4.2" fill="none" stroke="#ffffff" stroke-width="1.85" stroke-linecap="round"/>
</svg>`),

    demo: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-demo-g" x2="1" y2="1"><stop stop-color="#8fc2ff"/><stop offset=".52" stop-color="#5b7cfa"/><stop offset="1" stop-color="#7a4cf0"/></linearGradient>
    <linearGradient id="c-demo-d" x2="1" y2="1"><stop stop-color="#4e6ee8"/><stop offset="1" stop-color="#6838dc"/></linearGradient>
    <clipPath id="c-demo-clip"><path d="${GLASS_MONITOR_PATH}"/></clipPath>
  </defs>
  <g clip-path="url(#c-demo-clip)">
    <rect width="24" height="24" fill="url(#c-demo-g)"/>
    <path d="M0 15.2 24 7.8V24H0Z" fill="url(#c-demo-d)" opacity=".45"/>
    <rect x="3.5" y="4.8" width="17" height="10.6" rx="1.3" fill="#ffffff" fill-opacity=".14"/>
  </g>
</svg>`),

    images: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-sky" x2=".14" y2="1"><stop stop-color="#ebf9ff"/><stop offset=".37" stop-color="#cceeff"/><stop offset="1" stop-color="#72c6f4"/></linearGradient>
    <linearGradient id="c-mtn" x2=".85" y2="1"><stop stop-color="#64df69"/><stop offset=".48" stop-color="#2ac064"/><stop offset="1" stop-color="#11864d"/></linearGradient>
    <rect id="c-img-tile" x="2.1" y="2.8" width="19.8" height="18.4" rx="4.2"/>
    <clipPath id="c-img-clip"><use href="#c-img-tile"/></clipPath>
  </defs>
  <g clip-path="url(#c-img-clip)">
    <use href="#c-img-tile" fill="url(#c-sky)"/>
    <path d="M0 15.5 24 8.1V24H0Z" fill="#226bc0" opacity=".08"/>
    <path d="m0 17.45 8.4-6.55q1.02-.8 1.91.18l3.67 4.02 2.3-2.43q.85-.88 1.76.02L24 18.15V24H0Z" fill="url(#c-mtn)"/>
  </g>
  <use href="#c-img-tile" fill="none" stroke="${isLight ? "#729bb5" : "#ffffff"}" stroke-opacity="${isLight ? "0.65" : "0.88"}" stroke-width="1.15"/>
  <circle cx="7.45" cy="7.9" r="1.95" fill="#ff962e"/>
</svg>`),

    docs: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-doc-base" x2="1" y2="1"><stop stop-color="#ff9871"/><stop offset=".52" stop-color="#ff577e"/><stop offset="1" stop-color="#ef328f"/></linearGradient>
    <linearGradient id="c-doc-depth" x2="1" y2="1"><stop stop-color="#fb577b"/><stop offset="1" stop-color="#d82491"/></linearGradient>
    <clipPath id="c-doc-clip"><rect x="2.8" y="2.1" width="18.4" height="19.8" rx="3.0"/></clipPath>
  </defs>
  <g clip-path="url(#c-doc-clip)">
    <rect width="24" height="24" fill="url(#c-doc-base)"/>
    <path d="M0 15.2 24 7.8V24H0Z" fill="url(#c-doc-depth)" opacity=".56"/>
  </g>
  <rect x="7.3" y="8.1" width="9.4" height="2.2" rx="1.1" fill="#ffffff" fill-opacity=".94"/>
  <rect x="7.3" y="13.2" width="7.2" height="2.2" rx="1.1" fill="#ffffff" fill-opacity=".94"/>
</svg>`),

    refs: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-book-base" x2="1" y2="1"><stop stop-color="#3cf2b0"/><stop offset=".52" stop-color="#00d7b9"/><stop offset="1" stop-color="#00a4bd"/></linearGradient>
    <linearGradient id="c-book-depth" x2="1" y2="1"><stop stop-color="#00bca0"/><stop offset="1" stop-color="#078da7"/></linearGradient>
    <clipPath id="c-book-clip"><path d="${GLASS_BOOK_PATH}"/></clipPath>
  </defs>
  <path d="M7.5 16.4H19.3V19.8H7.5A1.7 1.7 0 0 1 7.5 16.4Z" fill="#ffffff"${isLight ? ' stroke="#00a4bd" stroke-opacity="0.32" stroke-width="0.6"' : ""}/>
  <rect x="7.7" y="17.68" width="10.8" height="0.84" rx="0.42" fill="#b7e8de"/>
  <g clip-path="url(#c-book-clip)">
    <rect width="24" height="24" fill="url(#c-book-base)"/>
    <path d="M0 15.2 24 7.8V24H0Z" fill="url(#c-book-depth)" opacity=".55"/>
  </g>
  <rect x="8.1" y="7.85" width="8.3" height="2.2" rx="1.1" fill="#ffffff"/>
</svg>`),

    collapse: svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <clipPath id="c-col-clip"><rect x="2.1" y="2.6" width="19.8" height="18.8" rx="3.9"/></clipPath>
    <linearGradient id="c-col-l" gradientUnits="userSpaceOnUse" x1="2" y1="2" x2="14" y2="22"><stop stop-color="#4c9bff"/><stop offset="1" stop-color="#5b68f6"/></linearGradient>
    <linearGradient id="c-col-r" gradientUnits="userSpaceOnUse" x1="14" y1="2" x2="22" y2="22"><stop stop-color="#38d9f8"/><stop offset="1" stop-color="#168bff"/></linearGradient>
  </defs>
  <g clip-path="url(#c-col-clip)">
    <rect x="2.1" y="2.6" width="12.2" height="18.8" fill="url(#c-col-l)"/>
    <rect x="14.3" y="2.6" width="7.6" height="18.8" fill="url(#c-col-r)"/>
    <line x1="14.3" y1="2.7" x2="14.3" y2="21.3" stroke="#ffffff" stroke-opacity=".28" stroke-width="0.9"/>
  </g>
  <path d="M6.8 9.2l2.9 2.8-2.9 2.8" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`),
  };
}

export const THIRD_PANE_GLASS_ICONS: Record<ThirdPaneIconTheme, Record<ThirdPaneGlassIconName, string>> = {
  dark: buildGlassIcons("dark"),
  light: buildGlassIcons("light"),
};

export const THIRD_PANE_COLOR_ICONS: Record<ThirdPaneIconTheme, Record<ThirdPaneGlassIconName, string>> = {
  dark: buildColorIcons("dark"),
  light: buildColorIcons("light"),
};

export function currentDocumentIconTheme(): ThirdPaneIconTheme {
  return typeof document !== "undefined" && document.documentElement?.dataset.theme === "light"
    ? "light"
    : "dark";
}

export function createGlassHoverIcon(
  name: ThirdPaneGlassIconName,
  size = 18,
  theme: ThirdPaneIconTheme = currentDocumentIconTheme(),
): HTMLSpanElement {
  const wrap = document.createElement("span");
  wrap.className = "tp-glass-icon";
  wrap.setAttribute("aria-hidden", "true");
  wrap.style.width = `${size}px`;
  wrap.style.height = `${size}px`;

  const glassImg = document.createElement("img");
  glassImg.className = "tp-glass-artwork";
  glassImg.dataset.tpGlassIcon = name;
  glassImg.src = THIRD_PANE_GLASS_ICONS[theme][name];
  glassImg.alt = "";
  glassImg.width = size;
  glassImg.height = size;
  glassImg.draggable = false;

  const colorImg = document.createElement("img");
  colorImg.className = "tp-color-artwork";
  colorImg.dataset.tpColorIcon = name;
  colorImg.src = THIRD_PANE_COLOR_ICONS[theme][name];
  colorImg.alt = "";
  colorImg.width = size;
  colorImg.height = size;
  colorImg.draggable = false;

  wrap.append(glassImg, colorImg);
  return wrap;
}

export function syncGlassHoverIconsTheme(
  root: ParentNode,
  theme: ThirdPaneIconTheme = currentDocumentIconTheme(),
): void {
  const glassSet = THIRD_PANE_GLASS_ICONS[theme];
  const colorSet = THIRD_PANE_COLOR_ICONS[theme];
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-tp-glass-icon]")) {
    const key = img.dataset.tpGlassIcon as ThirdPaneGlassIconName | undefined;
    if (key && glassSet[key]) img.src = glassSet[key];
  }
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-tp-color-icon]")) {
    const key = img.dataset.tpColorIcon as ThirdPaneGlassIconName | undefined;
    if (key && colorSet[key]) img.src = colorSet[key];
  }
}
