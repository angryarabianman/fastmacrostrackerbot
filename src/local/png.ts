// SVG → PNG on this machine: resvg compiled to WebAssembly (the same package runs on Cloudflare Workers)
// with the Inter font from assets/fonts — resvg-wasm sees no system fonts.
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { join } from "node:path";

const FONTS = join(import.meta.dir, "..", "..", "assets", "fonts");

let ready: Promise<Uint8Array[]> | null = null;

/** Loads WebAssembly and fonts once per process; initWasm may only run once. */
function init(): Promise<Uint8Array[]> {
  ready ??= (async () => {
    await initWasm(await Bun.file(require.resolve("@resvg/resvg-wasm/index_bg.wasm")).arrayBuffer());
    return Promise.all(["Inter-Regular.ttf", "Inter-SemiBold.ttf"].map((f) => Bun.file(join(FONTS, f)).bytes()));
  })();
  return ready;
}

/** Renders at ×2 so text stays sharp after Telegram's JPEG compression. */
export async function renderPng(svg: string): Promise<Uint8Array> {
  const fonts = await init();
  const resvg = new Resvg(svg, { font: { fontBuffers: fonts, defaultFontFamily: "Inter" }, fitTo: { mode: "zoom", value: 2 } });
  const image = resvg.render();
  try {
    return image.asPng();
  } finally {
    image.free();
    resvg.free();
  }
}
