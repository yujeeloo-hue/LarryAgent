import {
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Maximize2,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from "lucide";
import { t } from "../../../../../i18n/t.js";
import { fileUriToPath } from "../../../ui/filePath.js";
import { localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { createLucideIcon } from "../../../ui/originalIcons.js";

export type MediaAttachmentCardInput = {
  kind: string;
  uri: string;
  name?: string;
  mimeType: string;
  sizeBytes?: number;
  revealLabel?: string;
  onOpen?: (path: string) => void;
  onReveal?: (path: string) => void;
  onSave?: (path: string) => void;
};

type PlayableHandle = {
  pause: () => void;
};

const activeMediaPlayers = new Set<PlayableHandle>();
const SPEEDS = [1, 1.5, 2] as const;

export function claimExclusiveMediaPlay(owner: PlayableHandle | null): void {
  for (const player of [...activeMediaPlayers]) {
    if (player !== owner) {
      try {
        player.pause();
      } catch {
        // Ignore teardown races.
      }
    }
  }
}

export function registerMediaPlayer(handle: PlayableHandle): () => void {
  activeMediaPlayers.add(handle);
  return () => {
    activeMediaPlayers.delete(handle);
  };
}

export function isAudioAttachmentPart(input: {
  kind?: string;
  mimeType?: string;
  uri?: string;
}): boolean {
  if (input.kind === "audio") return true;
  if ((input.mimeType ?? "").toLowerCase().startsWith("audio/")) return true;
  if ((input.uri ?? "").toLowerCase().startsWith("data:audio/")) return true;
  return /\.(mp3|wav|m4a|ogg|flac|aac|opus)(\?.*)?$/i.test(input.uri ?? "");
}

export function isVideoAttachmentPart(input: {
  kind?: string;
  mimeType?: string;
  uri?: string;
}): boolean {
  if (input.kind === "video") return true;
  if ((input.mimeType ?? "").toLowerCase().startsWith("video/")) return true;
  if ((input.uri ?? "").toLowerCase().startsWith("data:video/")) return true;
  return /\.(mp4|mov|webm|m4v|mkv)(\?.*)?$/i.test(input.uri ?? "");
}

function formatMediaTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function formatMediaSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function mediaDisplayName(input: MediaAttachmentCardInput, fallback: string): string {
  if (input.name && input.name.trim()) return input.name.trim();
  if (input.uri && !input.uri.startsWith("data:")) {
    const clean = input.uri.replace(/^file:\/\//i, "").split("?")[0] ?? "";
    const parts = clean.split(/[/\\]/).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return decodeURIComponentSafe(last);
  }
  return fallback;
}

function decodeURIComponentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function resolveMediaSource(uri: string): {
  src: string;
  localPath: string | null;
} {
  const trimmed = uri.trim();
  if (!trimmed) return { src: "", localPath: null };
  if (trimmed.startsWith("data:") || /^https?:\/\//i.test(trimmed) || trimmed.startsWith("blob:")) {
    return { src: trimmed, localPath: null };
  }
  const localPath = fileUriToPath(trimmed);
  if (localPath) {
    return { src: localFileMediaUrl(localPath), localPath };
  }
  return { src: trimmed, localPath: null };
}

function triggerMediaSave(
  input: MediaAttachmentCardInput,
  src: string,
  localPath: string | null,
  name: string,
): void {
  if (localPath && input.onSave) {
    input.onSave(localPath);
    return;
  }
  if (localPath && window.jellybot?.saveFileAs) {
    void window.jellybot.saveFileAs(localPath).catch(() => {});
    return;
  }
  if (src) {
    const link = document.createElement("a");
    link.href = src;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
  }
}

function triggerMediaReveal(
  input: MediaAttachmentCardInput,
  localPath: string | null,
): void {
  if (!localPath) return;
  if (input.onReveal) {
    input.onReveal(localPath);
  } else {
    void window.jellybot?.showItemInFolder?.(localPath);
  }
}

function triggerMediaOpen(
  input: MediaAttachmentCardInput,
  localPath: string | null,
): void {
  if (!localPath) return;
  if (input.onOpen) {
    input.onOpen(localPath);
  } else {
    void window.jellybot?.openPath?.(localPath);
  }
}

const NEON_DARK_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 229, 255],
  [79, 134, 255],
  [168, 85, 247],
  [244, 63, 168],
];

const NEON_LIGHT_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 148, 214],
  [59, 108, 246],
  [139, 63, 228],
  [219, 39, 119],
];

function lerpRgb(
  stops: ReadonlyArray<readonly [number, number, number]>,
  ratio: number,
): readonly [number, number, number] {
  const clamped = Math.max(0, Math.min(1, ratio));
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx]!;
  const b = stops[idx + 1]!;
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

function buildDeterministicWaveform(seed: string, count = 40): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    h = Math.imul(h ^ (i + 13), 16777619);
    const r = ((h >>> 0) % 1000) / 1000;
    const arch = Math.sin(((i + 0.5) / count) * Math.PI);
    out.push(Math.max(0.22, Math.min(1, 0.25 + r * 0.55 + arch * 0.2)));
  }
  return out;
}

function setIconContent(el: HTMLElement, icon: typeof Play, size: number): void {
  el.replaceChildren(createLucideIcon(icon, { size }));
}

function createMediaFallbackCard(
  input: MediaAttachmentCardInput,
  name: string,
  localPath: string | null,
  src: string,
): HTMLElement {
  const card = document.createElement("div");
  card.className = "content-card media-fallback-card";

  const ico = document.createElement("span");
  ico.className = "media-fallback-ico";
  ico.setAttribute("aria-hidden", "true");
  ico.append(createLucideIcon(Film, { size: 14 }));

  const info = document.createElement("div");
  info.className = "media-fallback-info";
  const nameEl = document.createElement("span");
  nameEl.className = "media-fallback-name";
  nameEl.textContent = name;
  nameEl.title = name;
  const subEl = document.createElement("span");
  subEl.className = "media-fallback-sub";
  const sizeStr = formatMediaSize(input.sizeBytes);
  subEl.textContent = sizeStr
    ? `${t("Preview unavailable")} · ${sizeStr}`
    : t("Preview unavailable");
  info.append(nameEl, subEl);

  const actions = document.createElement("div");
  actions.className = "media-fallback-actions";

  if (localPath) {
    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "media-fallback-act";
    revealBtn.title = input.revealLabel ?? t("Reveal in folder");
    revealBtn.setAttribute("aria-label", input.revealLabel ?? t("Reveal in folder"));
    revealBtn.append(createLucideIcon(FolderOpen, { size: 13 }));
    revealBtn.addEventListener("click", () => triggerMediaReveal(input, localPath));
    actions.append(revealBtn);
  }

  if (localPath || src) {
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "media-fallback-act";
    saveBtn.title = t("Save As…");
    saveBtn.setAttribute("aria-label", t("Save As…"));
    saveBtn.append(createLucideIcon(Download, { size: 13 }));
    saveBtn.addEventListener("click", () => triggerMediaSave(input, src, localPath, name));
    actions.append(saveBtn);
  }

  if (localPath) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "media-fallback-open";
    openBtn.textContent = t("Open");
    openBtn.addEventListener("click", () => triggerMediaOpen(input, localPath));
    actions.append(openBtn);
  }

  card.append(ico, info, actions);
  return card;
}

/**
 * Minimalist single-row audio player card with 40 slender neon-spectrum waveform bars,
 * 60fps progress sync, speed/Reveal/Save As controls to the left of right-aligned time.
 */
export function createAudioAttachmentCard(input: MediaAttachmentCardInput): HTMLElement {
  const { src, localPath } = resolveMediaSource(input.uri);
  const name = mediaDisplayName(input, t("Audio"));
  if (!src) {
    return createMediaFallbackCard(input, name, localPath, src);
  }

  const card = document.createElement("div");
  card.className = "content-card media-audio-card";
  card.dataset.mediaKind = "audio";

  const audio = document.createElement("audio");
  audio.src = src;
  audio.preload = "metadata";

  let duration = 0;
  let speedIdx = 0;
  let playRaf = 0;

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "media-audio-play";
  playBtn.dataset.state = "paused";
  playBtn.setAttribute("aria-label", t("Play audio"));
  setIconContent(playBtn, Play, 12);

  const body = document.createElement("div");
  body.className = "media-audio-body";

  const track = document.createElement("div");
  track.className = "media-audio-track";
  track.setAttribute("role", "slider");
  track.setAttribute("aria-label", t("Audio progress"));

  const wave = buildDeterministicWaveform(input.uri || name, 40);
  const bars = wave.map((amp, idx) => {
    const bar = document.createElement("span");
    bar.className = "media-audio-bar";
    bar.style.height = `${Math.max(3, Math.round(amp * 20))}px`;
    const ratio = wave.length > 1 ? idx / (wave.length - 1) : 0;
    const [dr, dg, db] = lerpRgb(NEON_DARK_STOPS, ratio);
    const [lr, lg, lb] = lerpRgb(NEON_LIGHT_STOPS, ratio);
    bar.style.setProperty("--bar-color", `rgb(${dr}, ${dg}, ${db})`);
    bar.style.setProperty("--bar-glow", `rgba(${dr}, ${dg}, ${db}, 0.48)`);
    bar.style.setProperty("--bar-color-light", `rgb(${lr}, ${lg}, ${lb})`);
    bar.style.setProperty("--bar-glow-light", `rgba(${lr}, ${lg}, ${lb}, 0.28)`);
    track.append(bar);
    return bar;
  });

  const meta = document.createElement("div");
  meta.className = "media-audio-meta";

  const nameEl = document.createElement("span");
  nameEl.className = "media-audio-name";
  nameEl.textContent = name;
  nameEl.title = name;

  const right = document.createElement("span");
  right.className = "media-audio-right";

  const actions = document.createElement("span");
  actions.className = "media-audio-actions";

  const speedBtn = document.createElement("button");
  speedBtn.type = "button";
  speedBtn.className = "media-audio-speed";
  speedBtn.textContent = "1x";
  speedBtn.title = t("Playback speed");
  actions.append(speedBtn);

  if (localPath) {
    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "media-audio-act";
    revealBtn.title = input.revealLabel ?? t("Reveal in folder");
    revealBtn.setAttribute("aria-label", input.revealLabel ?? t("Reveal in folder"));
    revealBtn.append(createLucideIcon(FolderOpen, { size: 12 }));
    revealBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerMediaReveal(input, localPath);
    });
    actions.append(revealBtn);
  }

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "media-audio-act";
  saveBtn.title = t("Save As…");
  saveBtn.setAttribute("aria-label", t("Save As…"));
  saveBtn.append(createLucideIcon(Download, { size: 12 }));
  saveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    triggerMediaSave(input, src, localPath, name);
  });
  actions.append(saveBtn);

  const timeEl = document.createElement("span");
  timeEl.className = "media-audio-time";
  timeEl.textContent = "0:00";

  right.append(actions, timeEl);
  meta.append(nameEl, right);
  body.append(track, meta);
  card.append(playBtn, body);

  const sync = (): void => {
    if (!card.isConnected && !audio.paused) {
      audio.pause();
      cancelAnimationFrame(playRaf);
      unregister();
      return;
    }
    const cur = audio.currentTime || 0;
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    duration = total;
    const ratio = total > 0 ? Math.max(0, Math.min(1, cur / total)) : 0;
    const onCount = Math.round(ratio * bars.length);
    for (let i = 0; i < bars.length; i += 1) {
      bars[i]!.classList.toggle("is-on", i < onCount);
    }
    const playing = !audio.paused && !audio.ended;
    card.classList.toggle("is-playing", playing);
    playBtn.dataset.state = playing ? "playing" : "paused";
    setIconContent(playBtn, playing ? Pause : Play, 12);
    timeEl.textContent =
      playing || cur > 0 ? `${formatMediaTime(cur)} / ${formatMediaTime(total)}` : formatMediaTime(total);
  };

  const tick = (): void => {
    sync();
    if (!audio.paused && !audio.ended && card.isConnected) {
      playRaf = requestAnimationFrame(tick);
    }
  };

  const handle: PlayableHandle = {
    pause: () => {
      cancelAnimationFrame(playRaf);
      if (!audio.paused) audio.pause();
      sync();
    },
  };
  const unregister = registerMediaPlayer(handle);

  playBtn.addEventListener("click", () => {
    if (audio.paused) {
      claimExclusiveMediaPlay(handle);
      void audio.play().catch(() => {});
      cancelAnimationFrame(playRaf);
      playRaf = requestAnimationFrame(tick);
    } else {
      handle.pause();
    }
    sync();
  });

  speedBtn.addEventListener("click", () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    const nextSpeed = SPEEDS[speedIdx]!;
    audio.playbackRate = nextSpeed;
    speedBtn.textContent = `${nextSpeed}x`;
    speedBtn.classList.toggle("is-nondefault", speedIdx !== 0);
  });

  const seekAtClientX = (clientX: number): void => {
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    if (total > 0) {
      audio.currentTime = ratio * total;
    }
    sync();
  };

  track.addEventListener("pointerdown", (e) => {
    track.setPointerCapture?.(e.pointerId);
    seekAtClientX(e.clientX);
    const onMove = (ev: PointerEvent) => seekAtClientX(ev.clientX);
    const onUp = () => {
      track.removeEventListener("pointermove", onMove);
      track.removeEventListener("pointerup", onUp);
    };
    track.addEventListener("pointermove", onMove);
    track.addEventListener("pointerup", onUp);
  });

  audio.addEventListener("loadedmetadata", sync);
  audio.addEventListener("timeupdate", sync);
  audio.addEventListener("ended", () => {
    cancelAnimationFrame(playRaf);
    audio.currentTime = 0;
    sync();
  });
  audio.addEventListener("error", () => {
    cancelAnimationFrame(playRaf);
    unregister();
    card.replaceWith(createMediaFallbackCard(input, name, localPath, src));
  });

  return card;
}

let activeLightboxOverlay: HTMLElement | null = null;
let activeLightboxCleanup: (() => void) | null = null;

function openVideoLightbox(params: {
  src: string;
  name: string;
  startTime: number;
  localPath: string | null;
  input: MediaAttachmentCardInput;
}): void {
  activeLightboxCleanup?.();
  activeLightboxOverlay?.remove();

  const overlay = document.createElement("div");
  overlay.className = "media-video-lightbox is-open";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", params.name);

  const inner = document.createElement("div");
  inner.className = "media-video-lightbox-inner";

  const top = document.createElement("div");
  top.className = "media-video-lightbox-top";

  const title = document.createElement("span");
  title.className = "media-video-lightbox-title";
  title.textContent = params.name;

  const topActions = document.createElement("div");
  topActions.className = "media-video-lightbox-actions";

  if (params.localPath) {
    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "media-video-lightbox-btn";
    revealBtn.append(
      createLucideIcon(FolderOpen, { size: 12 }),
      document.createTextNode(t("Reveal")),
    );
    revealBtn.addEventListener("click", () => triggerMediaReveal(params.input, params.localPath));
    topActions.append(revealBtn);
  }

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "media-video-lightbox-btn";
  saveBtn.append(
    createLucideIcon(Download, { size: 12 }),
    document.createTextNode(t("Save As")),
  );
  saveBtn.addEventListener("click", () =>
    triggerMediaSave(params.input, params.src, params.localPath, params.name),
  );

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "media-video-lightbox-btn";
  closeBtn.textContent = "Esc";

  topActions.append(saveBtn, closeBtn);
  top.append(title, topActions);

  const stage = document.createElement("div");
  stage.className = "media-video-lightbox-stage";

  const video = document.createElement("video");
  video.src = params.src;
  video.controls = true;
  video.autoplay = true;
  video.playsInline = true;
  video.addEventListener(
    "loadedmetadata",
    () => {
      if (params.startTime > 0 && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(params.startTime, video.duration);
      }
    },
    { once: true },
  );
  stage.append(video);
  inner.append(top, stage);
  overlay.append(inner);

  const close = (): void => {
    video.pause();
    overlay.remove();
    document.removeEventListener("keydown", onKeyDown, true);
    if (activeLightboxOverlay === overlay) {
      activeLightboxOverlay = null;
      activeLightboxCleanup = null;
    }
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", onKeyDown, true);

  activeLightboxOverlay = overlay;
  activeLightboxCleanup = close;
  document.body.append(overlay);
}

/**
 * Minimalist frameless 16:9 video player card with standby poster play button,
 * hover Reveal/Save As/Open icons, slim bottom scrub bar, Lightbox expansion,
 * and neutral single-row fallback when the container/codec cannot be decoded.
 */
export function createVideoAttachmentCard(input: MediaAttachmentCardInput): HTMLElement {
  const { src, localPath } = resolveMediaSource(input.uri);
  const name = mediaDisplayName(input, t("Video"));
  if (!src) {
    return createMediaFallbackCard(input, name, localPath, src);
  }

  const card = document.createElement("div");
  card.className = "content-card media-video-card";
  card.dataset.mediaKind = "video";

  const video = document.createElement("video");
  video.src = src;
  video.preload = "metadata";
  video.playsInline = true;
  card.append(video);

  const standby = document.createElement("div");
  standby.className = "media-video-standby";
  const centerPlay = document.createElement("button");
  centerPlay.type = "button";
  centerPlay.className = "media-video-center-play";
  centerPlay.setAttribute("aria-label", t("Play video"));
  centerPlay.append(createLucideIcon(Play, { size: 17 }));
  standby.append(centerPlay);

  const durBadge = document.createElement("span");
  durBadge.className = "media-video-dur";
  durBadge.hidden = true;

  const topActions = document.createElement("div");
  topActions.className = "media-video-top-actions";

  if (localPath) {
    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "media-video-pill-btn";
    revealBtn.title = input.revealLabel ?? t("Reveal in folder");
    revealBtn.setAttribute("aria-label", input.revealLabel ?? t("Reveal in folder"));
    revealBtn.append(createLucideIcon(FolderOpen, { size: 13 }));
    revealBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerMediaReveal(input, localPath);
    });
    topActions.append(revealBtn);
  }

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "media-video-pill-btn";
  saveBtn.title = t("Save As…");
  saveBtn.setAttribute("aria-label", t("Save As…"));
  saveBtn.append(createLucideIcon(Download, { size: 13 }));
  saveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    triggerMediaSave(input, src, localPath, name);
  });
  topActions.append(saveBtn);

  if (localPath) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "media-video-pill-btn";
    openBtn.title = t("Open");
    openBtn.setAttribute("aria-label", t("Open"));
    openBtn.append(createLucideIcon(ExternalLink, { size: 13 }));
    openBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerMediaOpen(input, localPath);
    });
    topActions.append(openBtn);
  }

  const controls = document.createElement("div");
  controls.className = "media-video-controls";

  const scrub = document.createElement("div");
  scrub.className = "media-video-scrub";
  const scrubBg = document.createElement("div");
  scrubBg.className = "media-video-scrub-bg";
  const scrubFill = document.createElement("div");
  scrubFill.className = "media-video-scrub-fill";
  scrubBg.append(scrubFill);
  scrub.append(scrubBg);

  const row = document.createElement("div");
  row.className = "media-video-ctrl-row";
  const left = document.createElement("div");
  left.className = "media-video-ctrl-group";
  const right = document.createElement("div");
  right.className = "media-video-ctrl-group";

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "media-video-ico";
  playBtn.setAttribute("aria-label", t("Play or pause"));
  setIconContent(playBtn, Play, 13);

  const timeEl = document.createElement("span");
  timeEl.className = "media-video-time";
  timeEl.textContent = "0:00 / 0:00";
  left.append(playBtn, timeEl);

  const muteBtn = document.createElement("button");
  muteBtn.type = "button";
  muteBtn.className = "media-video-ico";
  muteBtn.setAttribute("aria-label", t("Mute or unmute"));
  setIconContent(muteBtn, Volume2, 13);

  const expandBtn = document.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "media-video-ico";
  expandBtn.title = t("Expand");
  expandBtn.setAttribute("aria-label", t("Expand"));
  expandBtn.append(createLucideIcon(Maximize2, { size: 13 }));
  right.append(muteBtn, expandBtn);

  row.append(left, right);
  controls.append(scrub, row);
  card.append(standby, durBadge, topActions, controls);

  const sync = (): void => {
    if (!card.isConnected && !video.paused) {
      video.pause();
      unregister();
      return;
    }
    const cur = video.currentTime || 0;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    scrubFill.style.width = `${dur > 0 ? Math.min(100, (cur / dur) * 100) : 0}%`;
    timeEl.textContent = `${formatMediaTime(cur)} / ${formatMediaTime(dur)}`;
    const playing = !video.paused && !video.ended;
    card.classList.toggle("is-playing", playing);
    setIconContent(playBtn, playing ? Pause : Play, 13);
    setIconContent(muteBtn, video.muted ? VolumeX : Volume2, 13);
  };

  const handle: PlayableHandle = {
    pause: () => {
      if (!video.paused) video.pause();
      sync();
    },
  };
  const unregister = registerMediaPlayer(handle);

  const playVideo = (): void => {
    claimExclusiveMediaPlay(handle);
    card.classList.add("is-started");
    void video.play().catch(() => {});
    sync();
  };

  const togglePlay = (): void => {
    if (video.paused || video.ended) playVideo();
    else handle.pause();
  };

  standby.addEventListener("click", playVideo);
  playBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePlay();
  });
  video.addEventListener("click", () => {
    if (card.classList.contains("is-started")) togglePlay();
  });
  muteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    video.muted = !video.muted;
    sync();
  });

  const seekAtClientX = (clientX: number): void => {
    const rect = scrub.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    if (Number.isFinite(video.duration) && video.duration > 0) {
      card.classList.add("is-started");
      video.currentTime = ratio * video.duration;
    }
    sync();
  };

  scrub.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    scrub.setPointerCapture?.(e.pointerId);
    seekAtClientX(e.clientX);
    const onMove = (ev: PointerEvent) => seekAtClientX(ev.clientX);
    const onUp = () => {
      scrub.removeEventListener("pointermove", onMove);
      scrub.removeEventListener("pointerup", onUp);
    };
    scrub.addEventListener("pointermove", onMove);
    scrub.addEventListener("pointerup", onUp);
  });

  expandBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const cur = video.currentTime || 0;
    handle.pause();
    openVideoLightbox({ src, name, startTime: cur, localPath, input });
  });

  video.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      durBadge.textContent = formatMediaTime(video.duration);
      durBadge.hidden = false;
    }
    sync();
  });
  video.addEventListener("timeupdate", sync);
  video.addEventListener("ended", () => {
    video.currentTime = 0;
    sync();
  });
  video.addEventListener("error", () => {
    unregister();
    card.replaceWith(createMediaFallbackCard(input, name, localPath, src));
  });

  return card;
}
