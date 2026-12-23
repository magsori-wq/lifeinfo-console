/* CP 3단계 — 「결재 N건 · 하실 일 N건」을 화면이 직접 세지 않고 파이썬 판정 하나를 받아 쓴다.
 *
 * 판정은 studio/cpview.py view_approval() 한 곳이다(approvalcount 를 그대로 부른다).
 *   받는 순서: 결재 서버 /api/view/approval → 안 닿으면 구운 view_approval.json + 「몇 시 기준」
 *   둘 다 없으면 0건이 아니라 「확인 못 함」 이라고 적는다.
 *
 * 스위치: 아래 DEFAULT_MODE 한 줄이다('old' = 화면이 세던 옛 계산, 'new' = 서버 판정).
 *   주소에 ?judge=new / ?judge=old 를 붙이면 그 창에서만 바뀐다(시험용, 창을 닫으면 풀린다).
 *   그 PC 에서 계속 옛 계산으로 보려면 localStorage 의 cp_judge 를 'old' 로 둔다.
 */
(function (g) {
  'use strict';
  var DEFAULT_MODE = 'new';
  var KEY = 'cp_judge', ASK_MS = 20000;
  var last = null, failed = false, inflight = null, seen = { drop: {}, open: {} };

  function valid(m) { return m === 'old' || m === 'new' ? m : ''; }
  function store(name) { try { return g[name]; } catch (e) { return null; } }
  function read(name) { try { var s = store(name); return valid(s && s.getItem(KEY)); } catch (e) { return ''; } }
  function mode() {
    var q = '';
    try { q = valid((/[?&]judge=(\w+)/.exec(g.location.search || '') || [])[1]); } catch (e) {}
    if (q) { try { store('sessionStorage').setItem(KEY, q); } catch (e) {} return q; }
    return read('sessionStorage') || read('localStorage') || DEFAULT_MODE;
  }

  function day(d) { return d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }); }
  /* 한국 날짜 'YYYY-MM-DD' — toISOString 은 세계 표준시라 오전 9시 전에 하루 늦다. ago = 며칠 전 */
  function today(ago) { return day(new Date(Date.now() - (ago || 0) * 864e5)); }

  function norm(v) {
    if (!v || !Array.isArray(v.ids)) return null;
    var items = Array.isArray(v.items) ? v.items : [];
    var t = v.todo && Array.isArray(v.todo.ids) ? v.todo : null;
    return {
      ids: v.ids.map(String), items: items,
      n: typeof v.n === 'number' ? v.n : (items.length || v.ids.length),
      todo: t ? { ids: t.ids.map(String), items: t.items || [], n: typeof t.n === 'number' ? t.n : t.ids.length } : null,
      future: Array.isArray(v.future_ids) ? v.future_ids.map(String) : null,
      at: String(v.computed_at || ''), raw: v
    };
  }

  /* 서버에 묻는다. 같은 때 여러 번 불러도 요청은 하나다(since = 이 시각 뒤에 떠난 답이어야 한다). 실패하면 null(지난 답은 남겨 「몇 시 기준」으로 쓴다). */
  function ask(api, since) {
    if (inflight) {
      if (!since || inflight.t0 >= since) return inflight;
      return inflight.then(function () { return ask(api, since); });
    }
    if (!api) { failed = true; return Promise.resolve(null); }
    var ac = g.AbortController ? new AbortController() : null;
    var to = setTimeout(function () { if (ac) ac.abort(); }, ASK_MS), t0 = Date.now();
    inflight = g.fetch(api + '/api/view/approval?t=' + t0, ac ? { signal: ac.signal, cache: 'no-store' } : { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (v) {
        clearTimeout(to); inflight = null;
        var n = norm(v);
        if (n) { last = { v: n, asked: t0 }; failed = false; } else { failed = true; }
        return n;
      });
    inflight.t0 = t0;
    return inflight;
  }

  /* 지금 쓸 판정. live = 서버 답, 아니면 구운 값·지난 답 중 새것. 하나도 없으면 null. */
  function now(baked) {
    if (last && !failed) return { v: last.v, live: true, asked: last.asked };
    var b = norm(baked), l = last && last.v;
    var v = b && l ? (b.at > l.at ? b : l) : (b || l);
    return v ? { v: v, live: false, asked: 0 } : null;
  }

  function asof(J) {
    var m = /^(\d{4}-(\d{2}-\d{2}))[ T](\d{2}:\d{2})/.exec(J && J.v.at || '');
    return m ? (m[1] === today() ? m[3] : m[2] + ' ' + m[3]) + ' 기준' : '시각 모름';
  }
  function text(n, J) {
    return n == null || !J ? '확인 못 함' : n + '건' + (J.live ? '' : ' · ' + asof(J));
  }

  /* 화면이 가진 카드에 판정을 입힌다 — 카드의 글·버튼은 화면 것, 무엇을 보이고 몇 건인지는 판정 것.
   *   cards: 화면 카드, id(c)·closed(c) = 끝난 카드인가, want = 판정(ids·items·n), at = 화면 자료를 읽은 시각
   * 판정이 화면 자료보다 먼저 나온 것이면(갱신 직후 1~3초·서버 꺼짐) 어긋난 카드를 숨기지 않고 unsure 로 표시한다. */
  function apply(J, kind, cards, id, closed, at) {
    var want = J && (kind === 'todo' ? J.v.todo : J.v);
    if (!want) return { cards: cards.map(function (c) { return { c: c, unsure: !closed(c) }; }), extra: [], n: null };
    var fresh = J.live && J.asked >= at, k = kind + ':';
    var inIds = {}, open = {}, fin = {}, out = [], extra = [], n = want.n;
    want.ids.forEach(function (i) { inIds[i] = 1; });
    cards.forEach(function (c) { (closed(c) ? fin : open)[String(id(c))] = 1; });
    cards.forEach(function (c) {
      var i = String(id(c)), yes = !!inIds[i];
      if (closed(c)) {
        if (yes && !open[i] && (fresh || seen.open[k + i])) return;      // 서버는 아직 열려 있다고 한다 → 아래 extra 로
        out.push({ c: c, unsure: false }); return;
      }
      if (yes) { if (fresh) delete seen.drop[k + i]; out.push({ c: c, unsure: false }); return; }
      if (fresh) { seen.drop[k + i] = 1; return; }
      if (seen.drop[k + i]) return;
      out.push({ c: c, unsure: true });
    });
    want.ids.forEach(function (i) {
      if (open[i]) { if (fresh) delete seen.open[k + i]; return; }
      if (fin[i] && !fresh && !seen.open[k + i]) { n = Math.max(0, n - 1); return; }   // 방금 눌러 끝난 것
      if (fresh) seen.open[k + i] = 1;
      extra.push(want.items.filter(function (x) { return String(x.id) === i; })[0] || { id: i, kind: '', what: '' });
    });
    return { cards: out, extra: extra, n: n };
  }

  /* 결재 서버 찾기 — 이 PC 에서 연 화면일 때만(폰·공개 주소에는 서버가 없다) */
  function server() {
    if (!/^(localhost|127\.0\.0\.1)$/.test(g.location.hostname || '')) return Promise.resolve(null);
    return [8011, 8012, 8013].reduce(function (p, port) {
      return p.then(function (hit) {
        if (hit) return hit;
        var u = 'http://127.0.0.1:' + port, ac = new AbortController(), to = setTimeout(function () { ac.abort(); }, 1200);
        return g.fetch(u + '/api/ping?t=' + Date.now(), { signal: ac.signal })
          .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
          .then(function (d) { clearTimeout(to); return d && d.ok ? u : null; });
      });
    }, Promise.resolve(null));
  }

  /* 터미널에 칠 명령인가(설명 글·주소가 아니라) — 첫 화면에는 명령 대신 어디에 있는지만 적는다 */
  function isCmd(c) { return /^\s*[>$▶▸]?\s*(python|pythonw|gh|git|cmd|bash|sh|powershell|node|npm|aside|cd|start|curl|explorer)(\.exe)?\s+[!-~]/.test(String(c || '')); }

  g.CPJ = { isCmd: isCmd, mode: mode, isNew: function () { return mode() === 'new'; }, today: today, norm: norm, ask: ask,
            now: now, asof: asof, text: text, apply: apply, server: server };
})(window);
