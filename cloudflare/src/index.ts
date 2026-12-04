// Port of kajikentaro/str-to-img (Go + gg) to Cloudflare Workers.
// 画像生成は CPU を食う（無料枠は 1 リクエスト 10ms）ので、生成済み PNG を KV に保存して再利用する。
// ブログで使っている既存の画像は Pi 版で生成したものを KV に事前投入済み。
import satori, { init as initSatori } from "satori/wasm";
import initYoga from "yoga-wasm-web";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import yogaWasm from "yoga-wasm-web/dist/yoga.wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import framePng from "./frame.png";

interface Env {
  IMAGES: KVNamespace;
}

const DEFAULT_TEXT = "クエリパラメーター 'text' にテキストを指定してください.  例: ?text=hoge";
const W = 1200, H = 630, MARGIN = 100, FONT_SIZE = 80;

let ready: Promise<void> | undefined;
const init = () => (ready ??= Promise.all([initYoga(yogaWasm).then((yoga) => initSatori(yoga)), initWasm(resvgWasm)]).then(() => {}));

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Google Fonts から、必要な文字だけを含む Noto Sans JP Medium を取得（4.5MB のフォントを毎回読まずに済む）
async function loadFont(text: string): Promise<ArrayBuffer> {
  const css = await (
    await fetch(`https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@500&text=${encodeURIComponent(text)}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 6.1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/41.0.2272.101 Safari/537.36" },
      cf: { cacheTtl: 86400, cacheEverything: true },
    })
  ).text();
  const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype|woff)'\)/)?.[1];
  if (!url) throw new Error("font not found");
  return (await fetch(url, { cf: { cacheTtl: 86400, cacheEverything: true } })).arrayBuffer();
}

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

async function render(text: string): Promise<Uint8Array> {
  await init();
  const font = await loadFont(text);
  const svg = await satori(
    {
      type: "div",
      props: {
        style: { width: W, height: H, display: "flex", position: "relative", background: "white" },
        children: [
          { type: "img", props: { src: `data:image/png;base64,${toBase64(framePng)}`, width: W, height: H, style: { position: "absolute", left: 0, top: 0 } } },
          {
            type: "div",
            props: {
              style: { position: "absolute", left: MARGIN, top: 48, width: W - 2 * MARGIN, fontSize: FONT_SIZE, lineHeight: 1.45, color: "black", fontFamily: "Noto", display: "flex", flexWrap: "wrap", wordBreak: "break-all" },
              children: text,
            },
          },
        ],
      },
    },
    { width: W, height: H, fonts: [{ name: "Noto", data: font, weight: 500, style: "normal" }] },
  );
  return new Resvg(svg).render().asPng();
}

const png = (body: ArrayBuffer | Uint8Array) =>
  new Response(body, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET" || url.pathname !== "/") return new Response("404 page not found\n", { status: 404 });
    const text = url.searchParams.get("text") || DEFAULT_TEXT;
    const key = await sha256(text);

    const cached = await env.IMAGES.get(key, "arrayBuffer");
    if (cached) return png(cached);

    const image = await render(text);
    ctx.waitUntil(env.IMAGES.put(key, image, { metadata: { text: text.slice(0, 200) } }));
    return png(image);
  },
} satisfies ExportedHandler<Env>;
