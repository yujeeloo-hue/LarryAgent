const PLANE = 24;
const CLIENT_PLUS = 10.8;
const CLIENT_ARM = 2.7;

export const NEW_TASK_PLUS_RATIO = CLIENT_PLUS / PLANE;

export function newTaskDisc(size: number, plusRatio = NEW_TASK_PLUS_RATIO): string {
  const arm = PLANE * plusRatio;
  const thick = arm * (CLIENT_ARM / CLIENT_PLUS);
  const radius = thick / 2;
  const offset = (PLANE - arm) / 2;
  const across = (PLANE - thick) / 2;
  const cut = `<mask id="newTaskDiscCut">`
    + `<rect width="${PLANE}" height="${PLANE}" fill="#ffffff"/>`
    + `<rect x="${across}" y="${offset}" width="${thick}" height="${arm}" rx="${radius}" fill="#000000"/>`
    + `<rect x="${offset}" y="${across}" width="${arm}" height="${thick}" rx="${radius}" fill="#000000"/>`
    + `</mask>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">`
    + `<defs>`
    + `<linearGradient id="newTaskDiscFace" x1="0" y1="0" x2="1" y2="1">`
    + `<stop stop-color="#00c9ef"/><stop offset=".52" stop-color="#008aff"/><stop offset="1" stop-color="#4325ff"/>`
    + `</linearGradient>`
    + `<linearGradient id="newTaskDiscDepth" x1="0" y1="0" x2="1" y2="1">`
    + `<stop stop-color="#1d75f5"/><stop offset="1" stop-color="#3423c9"/>`
    + `</linearGradient>`
    + `<clipPath id="newTaskDiscPlane"><circle cx="12" cy="12" r="12"/></clipPath>`
    + cut
    + `</defs>`
    + `<circle cx="12" cy="12" r="12" fill="url(#newTaskDiscFace)" mask="url(#newTaskDiscCut)"/>`
    + `<g clip-path="url(#newTaskDiscPlane)" mask="url(#newTaskDiscCut)">`
    + `<path d="M0 15.8L24 6.3V24H0Z" fill="url(#newTaskDiscDepth)" opacity=".65"/>`
    + `</g>`
    + `</svg>`;
}
