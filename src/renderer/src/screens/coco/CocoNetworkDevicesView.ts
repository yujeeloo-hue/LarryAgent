import type { NetworkPeerSnapshot, NetworkSnapshot, PeerAvatar } from "../../../../network/types.js";
import { t } from "../../../../i18n/t.js";
import networkIcon from "../../assets/coco/network.svg?url";
import { createFunctionalIcon } from "../../ui/icons.js";
import "../../ui/library.css";
import { renderAvatarElement } from "./avatarElement.js";
import { peerAvatarKey, peerAvatarSrc } from "./cocoAvatar.js";
import { el } from "./dom.js";
import "./coco.css";

export type CocoNetworkDevicesHandlers = {
  setEnabled(enabled: boolean): void;
  setBlocked(shortId: string, blocked: boolean): void;
};

function networkingDescription(snapshot: NetworkSnapshot): string {
  if (!snapshot.enabled) return t("Turn on networking to communicate with devices on the same relay that use your account.");
  if (snapshot.relayEnabled === false) return t("Enable Remote Relay in Settings → Remote to connect with other devices.");
  if (snapshot.relayConnected === false) return t("Connecting to Remote Relay…");
  return t("Communicate with devices on the same relay that use your account.");
}

export class CocoNetworkDevicesView {
  readonly root = el("div", "coco-network");
  private readonly networking = el("input", "library-switch");
  private readonly summary = el("span", "coco-network-summary coco-muted");
  private readonly selfName = el("strong", "coco-network-name", "—");
  private readonly selfId = el("span", "coco-network-id", "—");
  private selfGraphic: HTMLElement;
  private selfAvatarKey = "";
  private readonly list = el("ul", "coco-section coco-network-list");
  private readonly empty = el("p", "coco-section coco-network-empty coco-muted");

  constructor(private readonly handlers: CocoNetworkDevicesHandlers) {
    const master = el("label", "coco-section coco-network-master");
    const icon = el("img", "coco-network-master-icon");
    icon.src = networkIcon;
    icon.alt = "";
    icon.width = icon.height = 26;
    icon.draggable = false;
    const copy = el("span", "coco-network-master-copy");
    this.summary.id = "coco-network-summary";
    this.summary.setAttribute("role", "status");
    copy.append(el("span", "coco-network-title", t("Networking")), this.summary);
    this.networking.type = "checkbox";
    this.networking.setAttribute("role", "switch");
    this.networking.setAttribute("aria-label", t("Networking"));
    this.networking.setAttribute("aria-describedby", this.summary.id);
    this.networking.onchange = () => this.handlers.setEnabled(this.networking.checked);
    master.append(icon, copy, this.networking);

    const self = el("section", "coco-network-group");
    const selfRow = el("div", "coco-section coco-network-device coco-network-self");
    this.selfGraphic = this.deviceIcon();
    selfRow.append(this.selfGraphic, this.identity(this.selfName, this.selfId));
    self.append(el("h2", "", t("This device")), selfRow);

    const remote = el("section", "coco-network-group");
    const header = el("div", "coco-network-group-head");
    header.append(el("h2", "", t("Other devices")), el("span", "coco-network-access-label", t("Allow communication")));
    this.list.hidden = true;
    this.empty.hidden = true;
    this.empty.textContent = t("No other devices yet.");
    this.empty.setAttribute("role", "status");
    remote.append(header, this.list, this.empty);
    this.root.append(master, self, remote);
  }

  update(snapshot: NetworkSnapshot): void {
    this.networking.checked = snapshot.enabled;
    const description = networkingDescription(snapshot);
    if (description !== this.summary.textContent) this.summary.textContent = description;
    this.selfName.textContent = this.selfName.title = snapshot.selfName || "—";
    this.selfId.textContent = snapshot.selfShortId || "—";
    const nextSelfAvatarKey = peerAvatarKey(snapshot.selfAvatar);
    if (nextSelfAvatarKey !== this.selfAvatarKey) {
      this.selfAvatarKey = nextSelfAvatarKey;
      const nextGraphic = this.deviceGraphic(snapshot.selfName, snapshot.selfAvatar);
      this.selfGraphic.replaceWith(nextGraphic);
      this.selfGraphic = nextGraphic;
    }
    this.list.hidden = snapshot.peers.length === 0;
    this.empty.hidden = snapshot.peers.length > 0;

    const focused = document.activeElement?.closest<HTMLElement>("[data-short-id]");
    const rows = snapshot.peers.map(peer => this.row(peer));
    const focusedId = focused && this.list.contains(focused) ? focused.dataset.shortId : undefined;
    this.list.replaceChildren(...rows);
    if (focusedId) {
      rows.find(row => row.dataset.shortId === focusedId)?.querySelector("input")?.focus({ preventScroll: true });
    }
  }

  destroy(): void {
    this.root.remove();
  }

  private row(peer: NetworkPeerSnapshot): HTMLLIElement {
    const row = el("li", "coco-network-device");
    row.dataset.shortId = peer.shortId;
    const name = el("strong", "coco-network-name", peer.name);
    name.title = peer.name;
    const id = el("span", "coco-network-id", peer.shortId);
    const note = peer.restricted ? t("Other account") : peer.blocked ? t("Blocked") : undefined;
    const access = el("div", "coco-network-access");
    access.append(el("span", `coco-network-status${peer.online ? " is-online" : ""}`, t(peer.online ? "Online" : "Offline")));
    if (peer.restricted) {
      const lock = el("span", "coco-network-lock");
      lock.title = t("Devices from other accounts can’t communicate with this device");
      lock.setAttribute("role", "img");
      lock.setAttribute("aria-label", lock.title);
      lock.append(createFunctionalIcon("Lock", 14));
      access.append(lock);
    } else {
      const toggle = el("input", "library-switch");
      toggle.type = "checkbox";
      toggle.checked = !peer.blocked;
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-label", t("Allow {value}", { value: peer.name }));
      toggle.onchange = () => this.handlers.setBlocked(peer.shortId, !toggle.checked);
      access.append(toggle);
    }
    row.append(this.deviceGraphic(peer.name, peer.avatar), this.identity(name, id, note), access);
    return row;
  }

  private deviceGraphic(name: string, avatar?: PeerAvatar): HTMLElement {
    const src = peerAvatarSrc(avatar);
    if (src) return renderAvatarElement(name || "CoCo", "coco-network-device-avatar", src);
    return this.deviceIcon();
  }

  private deviceIcon(): HTMLElement {
    const icon = el("span", "coco-network-device-icon");
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }

  private identity(name: HTMLElement, id: HTMLElement, note?: string): HTMLElement {
    const identity = el("div", "coco-network-identity");
    const detail = el("div", "coco-network-detail");
    detail.append(id);
    if (note) detail.append(el("span", "coco-network-note", note));
    identity.append(name, detail);
    return identity;
  }
}
