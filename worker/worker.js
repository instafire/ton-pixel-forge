// TON Pixel Forge - metadata + app host worker (KV-backed)
// Serves: app files, tonconnect manifest, collection/item metadata, GIFs

const APP_FILES = ["index.html", "styles.css", "app.js", "art.js", "icon.png", "mock.jpg"];

const MANIFEST = {
  name: "TON Pixel Forge",
  iconUrl: "icon.png",
  termsOfUseUrl: "https://ton.org/terms",
  privacyPolicyUrl: "https://ton.org/privacy"
};

function baseHeaders(extra) {
  const h = Object.assign({
    "Access-Control-Allow-Origin": "*"
  }, extra || {});
  return h;
}

function jsonResp(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: baseHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60"
    })
  });
}

function corsPreflight() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400"
    }
  });
}

async function serveAppFile(env, name, origin) {
  let rec = await env.FORGE_KV.get("asset:" + name, "json");
  if (typeof rec === "string") rec = JSON.parse(rec);
  if (!rec || !rec.body) return new Response("missing asset", { status: 404 });
  let body = rec.body;
  if (name === "app.js") body = body.split("__WORKER_BASE__").join(origin);
  if (name === "index.html") body = body.split("__WORKER_BASE__").join(origin);
  if (name === "icon.png" || name === "mock.jpg") {
    const bytes = Uint8Array.from(atob(body), c => c.charCodeAt(0));
    return new Response(bytes, { headers: baseHeaders({ "Content-Type": rec.type, "Cache-Control": "public, max-age=86400" }) });
  }
  return new Response(body, { headers: baseHeaders({ "Content-Type": rec.type, "Cache-Control": "public, max-age=300" }) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = url.origin;

    if (request.method === "OPTIONS") return corsPreflight();

    if (request.method === "GET") {
      if (path === "/" || path === "/index.html") return serveAppFile(env, "index.html", origin);
      if (path === "/styles.css") return serveAppFile(env, "styles.css", origin);
      if (path === "/art.js") return serveAppFile(env, "art.js", origin);
      if (path === "/app.js") return serveAppFile(env, "app.js", origin);
      if (path === "/icon.png") return serveAppFile(env, "icon.png", origin);
      if (path === "/mock.jpg") return serveAppFile(env, "mock.jpg", origin);

      if (path === "/tonconnect-manifest.json") {
        const m = Object.assign({}, MANIFEST, { url: origin, iconUrl: origin + "/icon.png" });
        return jsonResp(m);
      }

      const metaMatch = path.match(/^\/meta\/([a-z0-9]+)\/(collection\.json|(\d+)\.json|(\d+)\.gif)$/);
      if (metaMatch) {
        const collId = metaMatch[1];
        if (metaMatch[2] === "collection.json") {
          const v = await env.FORGE_KV.get("meta:" + collId + ":collection");
          if (!v) return jsonResp({ error: "not found" }, 404);
          return new Response(v, { headers: baseHeaders({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60" }) });
        }
        const idx = metaMatch[3] || metaMatch[4];
        if (path.endsWith(".gif")) {
          const b64 = await env.FORGE_KV.get("gif:" + collId + ":" + idx);
          if (!b64) return jsonResp({ error: "not found" }, 404);
          const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          return new Response(bytes, { headers: baseHeaders({ "Content-Type": "image/gif", "Cache-Control": "public, max-age=31536000, immutable" }) });
        }
        const v = await env.FORGE_KV.get("meta:" + collId + ":" + idx);
        if (!v) return jsonResp({ error: "not found" }, 404);
        return new Response(v, { headers: baseHeaders({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60" }) });
      }

      return jsonResp({ error: "not found" }, 404);
    }

    if (request.method === "POST" && path === "/mint") {
      let body;
      try { body = await request.json(); } catch (e) { return jsonResp({ error: "bad json" }, 400); }
      if (!body || typeof body !== "object") return jsonResp({ error: "bad json" }, 400);
      // collId is minted by the app as 10 chars of [a-z0-9]; reject
      // anything else instead of silently stripping characters (which
      // could alias two different ids onto one collection).
      const collId = body.collId;
      if (typeof collId !== "string" || !/^[a-z0-9]{4,32}$/.test(collId)) {
        return jsonResp({ error: "bad collId" }, 400);
      }
      // Integer index only: parseInt("1abc") used to land on index 1.
      const index = body.index;
      if (!Number.isInteger(index) || index < 0 || index > 100000) {
        return jsonResp({ error: "bad index" }, 400);
      }
      // Real GIF only (base64 "R0lGODdh"/"R0lGODlh" = GIF87a/GIF89a),
      // strict base64 charset, ~6 MB decoded cap (app GIFs are ~600 KB).
      // This endpoint is unauthenticated by design (see README); strict
      // validation at least keeps arbitrary blobs out of KV, where they
      // would be served back as image/gif with a 1-year immutable cache.
      if (typeof body.gif !== "string" || body.gif.length > 8000000 ||
          !/^R0lGOD[ld]h[A-Za-z0-9+/]*={0,2}$/.test(body.gif)) {
        return jsonResp({ error: "gif missing, not a GIF, or too large" }, 400);
      }
      const royaltyRaw = Number(body.royalty);
      const royalty = Number.isFinite(royaltyRaw)
        ? Math.max(0, Math.min(30, royaltyRaw)) : 0;
      const attributes = (Array.isArray(body.attributes) ? body.attributes : [])
        .filter(a => a && typeof a === "object" && a.trait_type != null && a.value != null)
        .slice(0, 20)
        .map(a => ({
          trait_type: String(a.trait_type).slice(0, 64),
          value: String(a.value).slice(0, 128)
        }));

      const itemMeta = {
        name: String(body.name || "Pixel Forge NFT").slice(0, 80),
        description: String(body.collectionDesc || "Animated pixel art minted on TON").slice(0, 500),
        image: origin + "/meta/" + collId + "/" + index + ".gif",
        attributes: attributes,
        royalty: {
          royalty_percent: royalty,
          royalty_address: typeof body.owner === "string" ? body.owner.slice(0, 128) : ""
        }
      };
      await env.FORGE_KV.put("meta:" + collId + ":" + index, JSON.stringify(itemMeta));
      await env.FORGE_KV.put("gif:" + collId + ":" + index, body.gif);

      let collMeta = await env.FORGE_KV.get("meta:" + collId + ":collection");
      if (!collMeta) {
        collMeta = JSON.stringify({
          name: String(body.collectionName || "Pixel Forge Collection").slice(0, 80),
          description: String(body.collectionDesc || "Animated pixel art minted on TON").slice(0, 500),
          image: origin + "/icon.png",
          cover_image: origin + "/icon.png",
          social_links: []
        });
        await env.FORGE_KV.put("meta:" + collId + ":collection", collMeta);
      }
      return jsonResp({ ok: true, item: itemMeta.image });
    }

    if (request.method === "POST" && path === "/mockgen") {
      return jsonResp({ url: origin + "/mock.jpg", created: Date.now() });
    }

    return jsonResp({ error: "method not allowed" }, 405);
  }
};