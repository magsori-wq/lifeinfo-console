/* webapp/cp_xlink.js — 작업지시 ↔ 보고 연결 + 즉시 반영 (2026-10-08 사장님 지시
 * "보고탭과 작업지시탭이 상호 유기적으로 원활하게 반영하고 화면 즉시반영하도록")
 *
 *  CPX.go(tab, bid)      — CP 안에서 다른 탭(orders|reports)으로 넘어가 그 배치 카드로 간다
 *  CPX.live(urls)        — urls(json 등)의 Last-Modified 가 바뀌면 5초 안에 다시 그린다.
 *                          스크롤 위치·펼친 <details> 는 보존한다.
 *  CPX.focus(sel)        — 주소 #b-<bid> 가 있으면 그 카드들을 강조하고 감싼 <details> 를 연다
 * 판정 로직은 없다 — 화면 이동과 새로고침만 한다.
 */
(function () {
  var KEY = 'cpx:' + location.pathname;
  function openIds() {
    var a = [];
    document.querySelectorAll('details[open]').forEach(function (d, i) { a.push(d.dataset.k || ('i' + i)); });
    return a;
  }
  function save() {
    try { sessionStorage.setItem(KEY, JSON.stringify({ y: window.scrollY, open: openIds(),
      cols: Array.prototype.map.call(document.querySelectorAll('.colbody'), function (c) { return c.scrollTop; }) })); } catch (e) {}
  }
  function restore() {
    var s; try { s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); sessionStorage.removeItem(KEY); } catch (e) {}
    if (!s) return;
    var ds = document.querySelectorAll('details');
    ds.forEach(function (d, i) { if (s.open.indexOf(d.dataset.k || ('i' + i)) >= 0) d.open = true; });
    var cs = document.querySelectorAll('.colbody');
    (s.cols || []).forEach(function (y, i) { if (cs[i]) cs[i].scrollTop = y; });
    window.scrollTo(0, s.y || 0);
  }
  // 🔴 지시 상태 판정은 여기 한 곳뿐이다(작업지시·보고 두 화면이 같이 쓴다 — 2026-10-08).
  // 🔴 2026-10-13 사장님 "안읽음·막힘·진행중·완료·끝남을 명확히, 완료는 줄긋기" — 다섯 상태.
  //    완료(done)  = 받는 쪽이 끝냈다고 보고 · 이부장 확인 전  → 줄긋기
  //    끝남(closed) = 이부장이 확인까지 마침(confirmed_at ≥ order_at) → 줄긋기 + 흐리게
  //    막힘 = 항목 blocked 또는 지시 뒤 마지막 보고가 [blocked]·막힘
  //    Aside(배치 하나에 지시가 번호로 쌓임)는 data/aside_orders.json(webapp 사본)의 그 번호 상태로 판정한다.
  function status(b, s, ao) {
    s = s || {}; b = b || {};
    if (b.frozen) return 'frozen';   // 이부장이 중단·통합한 지시(frozen_note 에 이유) — 열린 일이 아니다(2026-10-13 실측 8건)
    // F13(11-04) - 시각은 초 단위로 비교한다(옛 분 단위 16자는 :00 을 붙인다 - studio/cpstate.py 와 같은 식)
    var t19 = function (x) { x = String(x || '').trim(); return x.length === 16 ? x + ':00' : x.slice(0, 19); };
    var oa = t19(b.order_at);
    var conf = t19(b.confirmed_at);
    var m = String(b.order || '').match(/지시 #(\d{1,3})/);
    if (ao && m && /aside/i.test(String(b.owner || '') + String(b.title || ''))) {
      var o = (ao.orders || {})[m[1]];
      if (!o) return 'unread';
      if (o.state === 'done') return o.confirmed_at ? 'closed' : 'done';
      if (o.state === 'blocked') return 'block';
      return 'doing';
    }
    var items = b.items || [], done = 0, blocked = false;
    items.forEach(function (it) { if (it.state === 'done' || it.state === 'skip' || it.live === 'done') done++; /* live = 실측 자동완료(batchboard._save, 10-13) */ if (it.state === 'blocked') blocked = true; });
    var lr = t19(s.last_report), rd = t19(s.last_read);
    if (items.length && done === items.length) {
      if (conf && conf >= oa) return 'closed';
      // F13 - 끝남(확인된) 배치에 새 지시가 얹혔고 그 뒤 읽음·보고가 없으면 「완료(확인 전)」이 아니라 안 읽음
      if (conf && oa && rd < oa && lr < oa) return 'unread';
      return 'done';
    }
    if (blocked || (lr && lr >= oa && /\[blocked\]|^\s*(\[[^\]]+\]\s*)?(⛔|막힘\s*[:—-])/.test(String(s.last_what || '')))) return 'block';
    if ((rd && (!oa || rd >= oa)) || (lr && lr > oa)) return 'doing';
    return 'unread';
  }
  // 🔴 「막힘·멈춤」 판정은 여기 한 곳(12-23) — 결재함·모니터가 같이 쓴다. 파이썬 짝 = studio/cpstate.py stuck()
  //    막힘 · 등록 30분 지난 안 읽음(예약 루틴 제외) · 48시간 안의 대기. 끝남·중단한 배치와 보관한 배치는 세지 않는다.
  //    배치 목록이 비었으면(못 받음) 거르지 않는다. 돌려주는 값 = [{id, why}] (why: block|unread|waiting)
  //    🔴 01-02 세션 기록을 못 읽으면(null·undefined) 목록이 아니라 null — 빈 기록으로 계산하면 전부 「안 읽음」이 된다. {} 는 진짜 빔.
  function stuck(batches, sessions, ao, now) {
    if (!sessions) return null;
    batches = batches || {}; now = now || Date.now();
    var known = Object.keys(batches).length, ids = {};
    var age = function (t) {
      var d = Date.parse(String(t || '').trim().slice(0, 19).replace(' ', 'T')); return isNaN(d) ? 1e12 : now - d; };
    Object.keys(sessions).forEach(function (k) { if (!known || batches[k]) ids[k] = 1; });
    Object.keys(batches).forEach(function (k) { if ((batches[k] || {}).order) ids[k] = 1; });
    return Object.keys(ids).map(function (k) {
      var b = batches[k] || {}, v = sessions[k] || {}, st = b.order ? status(b, v, ao) : '', why = '';
      if (st === 'block') why = 'block';
      else if (st === 'unread' && !/루틴/.test(String(b.owner || v.owner || '')) && age(b.order_at) > 30 * 60e3) why = 'unread';
      else if (v.state === 'waiting' && st !== 'closed' && st !== 'frozen' && age(v.last_report || v.last_read) < 48 * 3600e3) why = 'waiting';
      return { id: k, why: why };
    }).filter(function (x) { return x.why; });
  }
  // 🔴 「이부장 결재」 판정도 여기 한 곳(12-23) — 결재함·모니터가 같이 쓴다. 글감 하나가 이부장 몫이면 그 종류, 아니면 ''.
  //    후보 카드 상정 전 · 고른 글감인데 초안 없음 · 선별 전. 이미 라이브이거나 큐에 든 코드는 아니다.
  function leeTopic(t, live, queued) {
    if (live || queued) return '';
    if (t.state === 'picked' && t.rank === 'alt' && String(t.added || '') >= '2026-11-28') return t.reported_at || t.draft === true ? '' : 'topic_card_wait';   // 원고 있는 후보는 카드가 아니다(12-24)
    if (t.state === 'picked' && t.draft === false) return 'topic_draft';
    return t.state === 'proposed' ? 'topic_pick' : '';
  }
  function leeList(topics, queue, v0, posts) {
    var live = {}, q = {}, out = [];
    posts.forEach(function (p) { if (p.url) live[p.code] = 1; });
    queue.forEach(function (x) { q[x.code] = 1; });
    topics.forEach(function (t) { var a = leeTopic(t, live[t.code], q[t.code]); if (a) out.push({ act: a, code: t.code }); });
    queue.forEach(function (x) { if (!v0[x.code]) out.push({ act: 'v0', code: x.code }); });
    return out;
  }
  // 01-02 세션 기록을 못 읽었으면(known=false) 「안 읽음」은 판정이 아니라 모름이다 — 화면 칩은 이 함수로 만든다
  function seen(b, s, ao, known) { var st = status(b, s, ao); return (!known && st === 'unread') ? 'unknown' : st; }

  var CHIP = { unknown: ['c-closed', '❔ 읽음 확인 못 함'], unread: ['c-unread', '⏳ 안 읽음'], doing: ['c-doing', '👀 진행 중'], block: ['c-block', '⛔ 막힘'],
               done: ['c-done', '✅ 완료(확인 전)'], closed: ['c-closed', '🏁 끝남'], frozen: ['c-closed', '🧊 중단·통합'] };
  var CPX = {
    status: status, seen: seen, stuck: stuck, leeTopic: leeTopic, leeList: leeList, CHIP: CHIP,
    go: function (tab, bid) {
      var hash = bid ? '#b-' + encodeURIComponent(bid) : '';
      try {
        var P = parent.document;
        var btn = P.querySelector('nav button[data-t="' + tab + '"]');
        var f = P.getElementById('f_' + tab);
        if (btn) btn.click();
        if (f) {
          var base = f.dataset.base || f.getAttribute('data-src') || '';   // 쿼리(?ops=1)는 남긴다(12-24)
          if (base) f.src = base + (base.indexOf('?') < 0 ? '?' : '&') + 'v=' + Date.now() + hash;   // 공개 주소의 CP 는 data-src 를 떼고 안내만 보인다
        }
        if (!btn && !f) throw 0;
      } catch (e) {
        // 12-23 cp-public-remove-1223 — orders·reports 화면은 PC 에만 있다(공개 주소에서 404 대신 안내)
        if (!(location.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname))) {
          alert('PC에서만 볼 수 있습니다'); return;
        }
        location.href = (tab === 'orders' ? 'orders.html' : 'reports.html') + hash;
      }
    },
    live: function (urls, onChange) {
      var tags = {};
      function look() {
        urls.forEach(function (u) {
          fetch(u + '?v=' + Date.now(), { method: 'HEAD', cache: 'no-store' }).then(function (r) {
            if (!r.ok) return;
            var t = (r.headers.get('Last-Modified') || '') + '/' + (r.headers.get('Content-Length') || '');
            if (tags[u] === undefined) { tags[u] = t; return; }
            if (t !== tags[u]) { tags[u] = t; save(); if (onChange) onChange(); else location.reload(); }
          }).catch(function () {});
        });
      }
      look(); setInterval(look, 5000);
    },
    restore: restore,
    focus: function (sel) {
      var m = location.hash.match(/^#b-(.+)$/); if (!m) return;
      var bid = decodeURIComponent(m[1]);
      var hits = document.querySelectorAll(sel + '[data-bid="' + bid.replace(/"/g, '') + '"]');
      hits.forEach(function (el) {
        el.style.outline = '3px solid #ffd479'; el.style.outlineOffset = '2px';
        var p = el.parentElement; while (p) { if (p.tagName === 'DETAILS') p.open = true; p = p.parentElement; }
      });
      if (hits[0]) setTimeout(function () { hits[0].scrollIntoView({ block: 'center' }); }, 60);
    }
  };
  window.CPX = CPX;
})();
