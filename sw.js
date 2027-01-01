const CORE_CACHE = "kpou-core-v175";
const ASSET_CACHE = "kpou-3d-assets-v1";
const CORE_URLS = ["./KPOU_Checker_core.html", "./manifest.json"];
const FAST_ASSET_URLS = [
  "./vendor/holo3d-bundle.js",
  "./assets/hk-routes.json",
  "./assets/hk-tiles.idx.json"
];
const TILE_BIN_URL = "./assets/hk-tiles.bin";

function extractFingerprint(html) {
  const get = (k) => {
    const m = new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`).exec(html);
    return m ? m[1] : "";
  };
  return {
    version: get("version"),
    fingerprint: [get("version"), get("moTableDate"), get("rotaListDate"), get("nurseRosterDate")].join("|")
  };
}

let tileBinWarming = null;
function warmTileBinInBackground() {
  if (tileBinWarming) return tileBinWarming;
  tileBinWarming = (async () => {
    try {
      const cache = await caches.open(ASSET_CACHE);
      const hit = await cache.match(TILE_BIN_URL);
      if (hit) return;
      const net = await fetch(TILE_BIN_URL, { cache: "no-cache" });
      if (net && net.ok && net.status === 200) await cache.put(TILE_BIN_URL, net);
    } catch (e) {} finally {
      tileBinWarming = null;
    }
  })();
  return tileBinWarming;
}

self.addEventListener("install", (ev) => {
  ev.waitUntil((async () => {
    const core = await caches.open(CORE_CACHE);
    await Promise.all(CORE_URLS.map((u) => core.add(u).catch(() => {})));
    const assets = await caches.open(ASSET_CACHE);
    await Promise.all(FAST_ASSET_URLS.map(async (u) => {
      try {
        const hit = await assets.match(u);
        if (!hit) {
          const r = await fetch(u, { cache: "no-cache" });
          if (r && r.ok && r.status === 200) await assets.put(u, r);
        }
      } catch (e) {}
    }));
  })());
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CORE_CACHE && k !== ASSET_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
    warmTileBinInBackground();
  })());
});

async function handleTilePackRange(req) {
  const cache = await caches.open(ASSET_CACHE);
  const rangeHdr = req.headers.get("range");
  const cached = await cache.match(TILE_BIN_URL);
  if (cached && rangeHdr) {
    const m = /bytes=(\d+)-(\d*)/.exec(rangeHdr);
    if (m) {
      const buf = await cached.arrayBuffer();
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), buf.byteLength - 1) : buf.byteLength - 1;
      const slice = buf.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        statusText: "Partial Content",
        headers: {
          "Content-Type": "application/octet-stream",
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${buf.byteLength}`,
          "Content-Length": String(slice.byteLength)
        }
      });
    }
  }
  if (!cached) warmTileBinInBackground();
  try {
    const net = await fetch(req);
    if (net && net.ok && net.status === 200 && !rangeHdr) {
      cache.put(TILE_BIN_URL, net.clone()).catch(() => {});
    }
    return net;
  } catch (e) {
    if (cached) return cached;
    throw e;
  }
}

async function checkHtmlUpdate() {
  try {
    const cache = await caches.open(CORE_CACHE);
    const prev = await cache.match("./KPOU_Checker_core.html");
    const prevInfo = prev ? extractFingerprint(await prev.clone().text()) : { version: "", fingerprint: "" };
    const net = await fetch("./KPOU_Checker_core.html", { cache: "no-cache" });
    if (!net || !net.ok) return;
    const text = await net.clone().text();
    const nextInfo = extractFingerprint(text);
    await cache.put("./KPOU_Checker_core.html", net);
    if (prevInfo.fingerprint && nextInfo.fingerprint && prevInfo.fingerprint !== nextInfo.fingerprint) {
      const clients = await self.clients.matchAll({ type: "window" });
      clients.forEach((c) => c.postMessage({
        type: "KPOU_SW_UPDATE_READY",
        version: nextInfo.version,
        fingerprint: nextInfo.fingerprint,
        rosterChanged: prevInfo.fingerprint.split("|").slice(1).join("|") !== nextInfo.fingerprint.split("|").slice(1).join("|")
      }));
    }
  } catch (e) {}
}

self.addEventListener("message", (ev) => {
  const d = ev && ev.data;
  if (!d) return;
  if (d.type === "SKIP_WAITING") self.skipWaiting();
  if (d.type === "KPOU_SW_CHECK_UPDATE") ev.waitUntil(checkHtmlUpdate());
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith("/assets/hk-tiles.bin")) {
    ev.respondWith(handleTilePackRange(req));
    return;
  }

  if (url.pathname.includes("/vendor/") || url.pathname.includes("/assets/")) {
    ev.respondWith((async () => {
      const cache = await caches.open(ASSET_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const net = await fetch(req);
      if (net && net.ok && net.status === 200) cache.put(req, net.clone()).catch(() => {});
      return net;
    })());
    return;
  }

  if (url.pathname.endsWith("/KPOU_Checker_core.html") || url.pathname.endsWith("/")) {
    ev.respondWith((async () => {
      const cache = await caches.open(CORE_CACHE);
      const hit = await cache.match("./KPOU_Checker_core.html");
      const netP = fetch("./KPOU_Checker_core.html", { cache: "no-cache" }).then(async (net) => {
        if (net && net.ok) {
          const prevFp = hit ? extractFingerprint(await hit.clone().text()).fingerprint : "";
          const nextInfo = extractFingerprint(await net.clone().text());
          await cache.put("./KPOU_Checker_core.html", net.clone());
          if (prevFp && nextInfo.fingerprint && prevFp !== nextInfo.fingerprint) {
            const clients = await self.clients.matchAll({ type: "window" });
            clients.forEach((c) => c.postMessage({
              type: "KPOU_SW_UPDATE_READY",
              version: nextInfo.version,
              fingerprint: nextInfo.fingerprint,
              rosterChanged: prevFp.split("|").slice(1).join("|") !== nextInfo.fingerprint.split("|").slice(1).join("|")
            }));
          }
        }
        return net;
      }).catch(() => null);
      return hit || (await netP);
    })());
  }
});
