// Regenerates every PNG icon and favicon.ico from public/icon.svg (the source). Run: node scripts/icons.mjs
// Uses the Playwright Chromium already installed for the runner's QA smoke.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const pub = fileURLToPath(new URL("../public/", import.meta.url));
const svg = readFileSync(`${pub}icon.svg`, "utf8");
const TILE = "#0f766e";

/** `any` icons run to the edge; maskable ones sit on a full-bleed tile with the glyph inside the safe circle. */
const html = (size, { maskable = false, opaque = false } = {}) => {
  const inner = maskable ? Math.round(size * 0.72) : size;
  const bg = maskable || opaque ? TILE : "transparent";
  return `<html><body style="margin:0;width:${size}px;height:${size}px;background:${bg};display:grid;place-items:center">
<img style="width:${inner}px;height:${inner}px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body></html>`;
};

const targets = [
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["icon-maskable-192.png", 192, { maskable: true }],
  ["icon-maskable-512.png", 512, { maskable: true }],
  ["apple-touch-icon.png", 180, { opaque: true }],
];

const browser = await chromium.launch();
const page = await browser.newPage();
const shot = async (size, o) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(html(size, o));
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  return page.screenshot({ omitBackground: !(o?.maskable || o?.opaque), type: "png" });
};
for (const [name, size, o] of targets) writeFileSync(`${pub}${name}`, await shot(size, o));

// favicon.ico: an ICO directory around 16, 32 and 48 px PNGs.
const pngs = [];
for (const s of [16, 32, 48]) pngs.push([s, await shot(s)]);
await browser.close();
const head = Buffer.alloc(6 + 16 * pngs.length);
head.writeUInt16LE(0, 0);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(pngs.length, 4);
let offset = head.length;
pngs.forEach(([s, png], i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(s, e);
  head.writeUInt8(s, e + 1);
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(png.length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += png.length;
});
writeFileSync(`${pub}favicon.ico`, Buffer.concat([head, ...pngs.map(([, p]) => p)]));
console.log("icons written to", pub);
