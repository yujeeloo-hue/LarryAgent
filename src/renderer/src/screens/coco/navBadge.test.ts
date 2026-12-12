import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { formatNavBadgeCount, syncNavBadge } from "./navBadge.js";

const { document } = parseHTML("<!doctype html><html><body></body></html>");

const makeItem = (page = "attention"): HTMLElement => {
  const item = document.createElement("button");
  item.className = "coco-nav-item";
  item.dataset.page = page;
  item.textContent = "To decide";
  return item;
};

test("formats counts and caps at 99+", () => {
  assert.equal(formatNavBadgeCount(7), "7");
  assert.equal(formatNavBadgeCount(99), "99");
  assert.equal(formatNavBadgeCount(128), "99+");
  assert.equal(formatNavBadgeCount(0), null);
  assert.equal(formatNavBadgeCount(-3), null);
  assert.equal(formatNavBadgeCount(Number.NaN), null);
});

test("renders the badge once and keeps the same node on updates", () => {
  const item = makeItem();
  syncNavBadge(item, "To decide", 7);
  const badge = item.querySelector<HTMLElement>(".coco-nav-badge")!;
  assert.equal(badge.dataset.count, "7");
  assert.equal(badge.getAttribute("aria-hidden"), "true");
  assert.equal(item.textContent, "To decide");
  assert.equal(item.getAttribute("aria-label"), "To decide, 7 waiting");
  syncNavBadge(item, "To decide", 12);
  assert.equal(item.querySelector(".coco-nav-badge"), badge);
  assert.equal(badge.dataset.count, "12");
  assert.equal(item.getAttribute("aria-label"), "To decide, 12 waiting");
});

test("caps the rendered badge text", () => {
  const item = makeItem();
  syncNavBadge(item, "To decide", 128);
  assert.equal(item.querySelector<HTMLElement>(".coco-nav-badge")!.dataset.count, "99+");
  assert.equal(item.getAttribute("aria-label"), "To decide, 128 waiting");
});

test("removes the badge and label when nothing waits", () => {
  const item = makeItem();
  syncNavBadge(item, "To decide", 3);
  syncNavBadge(item, "To decide", 0);
  assert.equal(item.querySelector(".coco-nav-badge"), null);
  assert.equal(item.hasAttribute("aria-label"), false);
  assert.equal(item.textContent, "To decide");
});
