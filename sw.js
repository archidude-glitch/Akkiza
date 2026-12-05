/* MoaDude · 서비스워커
 *
 * - 앱 셸(HTML·CSS·JS·아이콘)을 미리 캐시해 인터넷이 없어도 열린다.
 * - 기기에 저장된 기록은 IndexedDB 에 있으므로 오프라인에서도 그대로 보인다.
 * - Firebase(Firestore) 요청은 다른 출처(gstatic·googleapis)라 여기서 건드리지 않는다.
 * - 새 버전은 조용히 기다렸다가 설정의 [새 버전 적용]을 눌렀을 때만 갈아끼운다.
 */
var CACHE_NAME = "akkiza-v2.1.0";

var SHELL = [
  "./",
  "./index.html",
  "./style.css?v=2.1.0",
  "./db.js?v=2.1.0",
  "./sync.js?v=2.1.0",
  "./wizard.js?v=2.1.0",
  "./sms.js?v=2.1.0",
  "./app.js?v=2.1.0",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(SHELL.map(function (url) {
        return cache.add(new Request(url, { cache: "reload" })).catch(function () { return null; });
      }));
    }).then(function () {
      if (!self.registration.active) return self.skipWaiting();
      return null;
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== CACHE_NAME) return caches.delete(k);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("message", function (event) {
  var data = event.data || {};
  if (data.type === "SKIP_WAITING") self.skipWaiting();
});

function isSameOrigin(url) {
  try { return new URL(url).origin === self.location.origin; } catch (e) { return false; }
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;                 /* 시트 전송(POST)은 그대로 */
  if (!isSameOrigin(req.url)) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (c) { c.put(req, copy); }).catch(function () {});
        }
        return res;
      }).catch(function () { return null; });

      if (hit) return hit;                            /* 캐시 먼저 → 밖에서도 즉시 */

      return network.then(function (res) {
        if (res) return res;
        if (req.mode === "navigate") return caches.match("./index.html");
        if (req.destination === "image") return caches.match("./icons/icon-192.png");
        return new Response("offline", { status: 504, statusText: "offline" });
      });
    })
  );
});
