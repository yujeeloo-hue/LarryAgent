import { functionalIconSvg, type FunctionalIconName } from "../../../src/shared/icons/functionalIcons.js";

export function workspaceArtwork(src: string, size: number): HTMLImageElement {
  const image = document.createElement("img");
  image.src = src;
  image.width = size;
  image.height = size;
  image.alt = "";
  image.draggable = false;
  image.className = "workspace-artwork";
  return image;
}

let artworkInstance = 0;

/**
 * Inline artwork instead of `<img src="…svg">`: an image source (or a CSS filter on it) can be
 * rasterised once at CSS resolution and then upscaled by a mobile WebView, which reads as blur.
 * Inlining keeps the paths masked/gradient artwork vector at every device pixel ratio.
 */
function inlineArtworkMarkup(markup: string, size: number): string {
  const prefix = `relay-artwork-${++artworkInstance}-`;
  return markup
    .replace(/<svg\b([^>]*)>/, (_match, attrs: string) =>
      `<svg${attrs.replace(/\s(?:width|height)="[^"]*"/g, "")} class="workspace-artwork"`
      + ` width="${size}" height="${size}" aria-hidden="true" focusable="false">`)
    .replace(/\bid="([^"]+)"/g, (_, id) => `id="${prefix}${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${prefix}${id})`)
    .replace(/href="#([^"]+)"/g, (_, id) => `href="#${prefix}${id}"`);
}

export function inlineArtwork(markup: string, size: number): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = inlineArtworkMarkup(markup, size);
  return template.content.firstElementChild as SVGSVGElement;
}

let iconInstance = 0;

export function workspaceIcon(name: FunctionalIconName, size: number, color = "var(--accent)"): string {
  const prefix = `relay-workspace-${++iconInstance}-`;
  return functionalIconSvg(name, size)
    .replace("<svg ", `<svg style="color:${color}" `)
    .replace(/\bid="([^"]+)"/g, (_, id) => `id="${prefix}${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${prefix}${id})`)
    .replace(/href="#([^"]+)"/g, (_, id) => `href="#${prefix}${id}"`);
}
