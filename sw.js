// 🔴 업그레이드 정책 — 사장님 지시 "업그레이드도 가능토록"
//    network-first 다. 새 버전이 배포되면 **다음에 여실 때 바로** 반영된다.
//    (cache-first 로 하면 옛 화면이 계속 떠서 "업데이트가 안 된다" 가 된다)
//    캐시는 오프라인·지하철용 폴백일 뿐이다.
// 🔴 12-07 누수 수정 — 예전엔 모든 GET(?t= 쿼리 포함)을 put 만 하고 안 지워 한 프로필에서 69.6GB 가 쌓였다.
//    이제 SHELL 파일만, 쿼리를 뗀 키로 캐시한다(같은 파일은 한 칸). 나머지는 네트워크만.
var C = 'lifeinfo-approval-v2';
var SHELL = ['m.html', 'manifest.json', 'approval_m.json'];

function shellKey(url) {
  var u = new URL(url);
  var name = u.pathname.split('/').pop();
  if (SHELL.indexOf(name) < 0) return null;
  return u.origin + u.pathname;              // 쿼리·해시 제거
}

self.addEventListener('install', function (e) {
  self.skipWaiting();                       // 새 SW 를 즉시 활성화
  e.waitUntil(caches.open(C).then(function (c) { return c.addAll(SHELL).catch(function(){}); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== C; })
                        .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var key = shellKey(e.request.url);
  e.respondWith(
    fetch(e.request).then(function (r) {
      if (key && r && r.ok) {
        var cp = r.clone();
        caches.open(C).then(function (c) { c.put(key, cp); });
      }
      return r;
    }).catch(function () {
      return key ? caches.match(key) : Response.error();
    })
  );
});
