/* KPOU Admission Checker Service Worker (v1.1.3 LTS)
 * Strategy: Stale-While-Revalidate for KPOU_Checker_core.html
 * - Instant offline launch in hospital dead zones
 * - Background revalidation comparing version + roster metadata fingerprint
 *   (catches roster-only updates even when version string is unchanged)
 */
const SW_CACHE_PREFIX = "kpou-checker-";
const SW_CACHE = "kpou-checker-v1.1.3";
const CORE_HTML = "./KPOU_Checker_core.html";
const PRECACHE_URLS = [CORE_HTML, "./manifest.json"];

function extractJsonField(htmlText, key) {
  const re = new RegExp('"' + key + '"\\s*:\\s*"([^"]+)"');
  const m = String(htmlText || "").match(re);
  return m ? m[1] : "";
}

function extractAppFingerprint(htmlText) {
  const version = extractJsonField(htmlText, "version");
  const mo = extractJsonField(htmlText, "moTableDate");
  const rota = extractJsonField(htmlText, "rotaListDate");
  const nurse = extractJsonField(htmlText, "nurseRosterDate");
  return {
    version: version,
    mo: mo,
    rota: rota,
    nurse: nurse,
    fingerprint: [version, mo, rota, nurse].join("|")
  };
}

function notifyClientsUpdate(nextInfo, prevInfo) {
  const rosterChanged = !!(
    nextInfo && prevInfo && (
      nextInfo.mo !== prevInfo.mo ||
      nextInfo.rota !== prevInfo.rota ||
      nextInfo.nurse !== prevInfo.nurse
    )
  );
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    list.forEach((client) => {
      try {
        client.postMessage({
          type: "KPOU_SW_UPDATE_READY",
          version: (nextInfo && nextInfo.version) || "",
          prevVersion: (prevInfo && prevInfo.version) || "",
          fingerprint: (nextInfo && nextInfo.fingerprint) || "",
          prevFingerprint: (prevInfo && prevInfo.fingerprint) || "",
          rosterChanged: rosterChanged
        });
      } catch (e) {}
    });
  }).catch(() => {});
}

function revalidateCoreHtml() {
  let cacheRef = null;
  let oldText = "";
  return caches.open(SW_CACHE)
    .then((cache) => {
      cacheRef = cache;
      return cache.match(CORE_HTML, { ignoreSearch: true });
    })
    .then((oldResp) => (oldResp ? oldResp.text() : ""))
    .then((txt) => {
      oldText = txt || "";
      return fetch(new Request(CORE_HTML, { cache: "no-cache" }));
    })
    .then((freshResp) => {
      if (!freshResp || !freshResp.ok) return false;
      const freshClone = freshResp.clone();
      return freshResp.text().then((freshText) => {
        if (!freshText || !freshText.includes("kpou-config-data")) return false;
        return cacheRef.put(CORE_HTML, freshClone).then(() => {
          if (oldText && oldText !== freshText) {
            const nextInfo = extractAppFingerprint(freshText);
            const prevInfo = extractAppFingerprint(oldText);
            return notifyClientsUpdate(nextInfo, prevInfo).then(() => true);
          }
          return false;
        });
      });
    })
    .catch(() => false);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SW_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(SW_CACHE_PREFIX) && k !== SW_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  const data = event && event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "KPOU_SW_CHECK_UPDATE") {
    event.waitUntil(revalidateCoreHtml());
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isCoreHtml = req.mode === "navigate" || url.pathname.endsWith("/KPOU_Checker_core.html") || url.pathname.endsWith("/");
  if (isCoreHtml) {
    event.respondWith(
      caches.open(SW_CACHE).then((cache) =>
        cache.match(CORE_HTML, { ignoreSearch: true }).then((cached) => {
          if (cached) {
            event.waitUntil(revalidateCoreHtml());
            return cached;
          }
          return fetch(req).then((net) => {
            if (net && net.ok) {
              cache.put(CORE_HTML, net.clone()).catch(() => {});
            }
            return net;
          }).catch(() => new Response("目前處於離線狀態且尚未建立快取，請於連線環境開啟一次即可啟用永久離線支援。", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          }));
        })
      )
    );
    return;
  }

  if (url.pathname.endsWith("/manifest.json")) {
    event.respondWith(
      caches.open(SW_CACHE).then((cache) =>
        cache.match("./manifest.json", { ignoreSearch: true }).then((cached) => {
          const netPromise = fetch(req).then((resp) => {
            if (resp && resp.ok) cache.put("./manifest.json", resp.clone()).catch(() => {});
            return resp;
          }).catch(() => cached);
          return cached || netPromise;
        })
      )
    );
  }
});
