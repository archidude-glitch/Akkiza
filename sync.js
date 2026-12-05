/* MoaDude · 구글 시트 연동 (선택)
 *
 * - 시트를 연결하지 않아도 앱은 그대로 동작한다(IndexedDB 로컬).
 * - 연결하면: 앱에서 추가·수정·삭제한 기록을 Apps Script 웹 앱(doPost)으로 보내고,
 *   doGet(list)로 받아 온 기록을 로컬과 합친다.
 * - 시트에서 가져오는 기록은 2026-01-01 이후(date >= '2026-01-01')만 쓴다.
 * - 못 보낸 기록은 outbox 에 남겨 두고 다음 동기화 때 다시 보낸다.
 */
(function (global) {
  "use strict";

  var CFG_KEY = "sheet_cfg";
  var LAST_KEY = "sheet_last";
  var SINCE = "2026-01-01";          /* 이 날짜 이전 내역은 시트에서 가져오지 않는다 */
  var PUSH_BATCH = 8;

  var st = {
    phase: "local",                  /* local | syncing | ok | off */
    busy: false,
    last: 0,
    pending: 0,
    err: "",
    cfg: { url: "", token: "" }
  };
  var listeners = [];

  function on(fn) { if (typeof fn === "function") listeners.push(fn); }
  function emit() { listeners.forEach(function (fn) { try { fn(st); } catch (e) {} }); }

  function p2(n) { return (n < 10 ? "0" : "") + n; }
  function nowIso() {
    var d = new Date(), off = -d.getTimezoneOffset();
    var sg = off >= 0 ? "+" : "-", ah = Math.floor(Math.abs(off) / 60), am = Math.abs(off) % 60;
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + "T" +
      p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()) + sg + p2(ah) + ":" + p2(am);
  }
  function tsOf(t) {
    var v = Date.parse(String((t && (t.updated_at || t.created_at)) || ""));
    return isNaN(v) ? 0 : v;
  }
  function inScope(t) { return String((t && t.date) || "") >= SINCE; }

  function normRec(s, loc) {
    return {
      id: String(s.id || ""),
      date: String(s.date || ""),
      kind: s.kind === "income" ? "income" : "expense",
      amount: Number(s.amount) || 0,
      category: String(s.category || "기타"),
      payment: String(s.payment || ""),
      is_fixed: Number(s.is_fixed) ? 1 : 0,
      memo: String(s.memo == null ? "" : s.memo),
      who: String(s.who || ""),
      created_at: String((loc && loc.created_at) || s.created_at || s.updated_at || nowIso()),
      updated_at: String(s.updated_at || (loc && loc.updated_at) || nowIso()),
      is_deleted: Number(s.is_deleted) ? 1 : 0
    };
  }

  /* ---------------- 설정 ---------------- */
  function load() {
    return global.AkkDB.getMeta(CFG_KEY, null).then(function (c) {
      st.cfg = {
        url: String((c && c.url) || "").trim(),
        token: String((c && c.token) || "").trim()
      };
      return global.AkkDB.getMeta(LAST_KEY, 0).then(function (last) {
        st.last = Number(last) || 0;
        st.phase = configured() ? "off" : "local";
        return refreshPending();
      });
    }).then(function () { emit(); return st; });
  }

  function configured() { return !!(st.cfg.url && st.cfg.token); }

  function save(url, token) {
    st.cfg = { url: String(url || "").trim(), token: String(token || "").trim() };
    return Promise.all([
      global.AkkDB.setMeta(CFG_KEY, st.cfg),
      global.AkkDB.setMeta(LAST_KEY, st.last || 0)
    ]).then(function () {
      st.phase = configured() ? "off" : "local";
      st.err = "";
      emit();
    });
  }

  function clear() {
    st.cfg = { url: "", token: "" };
    st.last = 0;
    st.phase = "local";
    st.err = "";
    return Promise.all([
      global.AkkDB.setMeta(CFG_KEY, st.cfg),
      global.AkkDB.setMeta(LAST_KEY, 0),
      global.AkkDB.outboxClear()
    ]).then(function () { return refreshPending(); }).then(function () { emit(); });
  }

  function refreshPending() {
    return global.AkkDB.outboxAll().then(function (l) {
      st.pending = (l || []).length;
      emit();
      return st.pending;
    }).catch(function () { return 0; });
  }

  /* ---------------- 네트워크 ---------------- */
  function urlValid(u) {
    var s = String(u || "").trim();
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec(\?.*)?$/.test(s);
  }

  function q(url, params) {
    var sep = url.indexOf("?") >= 0 ? "&" : "?";
    var parts = [];
    Object.keys(params).forEach(function (k) {
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(params[k]));
    });
    return url + sep + parts.join("&");
  }

  function getJson(url) {
    return fetch(url, { cache: "no-store", redirect: "follow" })
      .then(function (r) { return r.text(); })
      .then(function (txt) {
        try { return JSON.parse(txt); }
        catch (e) { throw new Error("시트 응답을 읽지 못했어요 (배포 주소·액세스 권한을 확인해 주세요)"); }
      });
  }

  function ping(cfg) {
    var c = cfg || st.cfg;
    if (!configured() && !cfg) return Promise.reject(new Error("시트가 연결되어 있지 않아요"));
    return getJson(q(c.url, { token: c.token, action: "ping" })).then(function (d) {
      if (!d || !d.ok) throw new Error(errorText(d));
      return d;
    });
  }

  function list(cfg) {
    var c = cfg || st.cfg;
    return getJson(q(c.url, { token: c.token, action: "list" })).then(function (d) {
      if (!d || !d.ok) throw new Error(errorText(d));
      return (d.items || []).filter(inScope);
    });
  }

  function errorText(d) {
    if (!d) return "응답이 비어 있어요";
    var e = String(d.error || "");
    var map = {
      unauthorized: "토큰이 맞지 않아요. 앱의 토큰과 Apps Script 의 TOKEN 이 같은지 확인해 주세요.",
      token_not_set: "Apps Script 의 TOKEN 이 비어 있어요. 앱에서 복사한 코드를 그대로 붙여넣어 주세요.",
      busy: "시트가 다른 요청을 처리 중이에요. 잠시 뒤 다시 시도해 주세요.",
      exception: "시트 스크립트에서 오류가 났어요" + (d.message ? ": " + d.message : "")
    };
    return map[e] || (d.message || e || "알 수 없는 오류");
  }

  function post(payload) {
    return fetch(st.cfg.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow",
      cache: "no-store"
    }).then(function (r) { return r.text(); }).then(function (txt) {
      try { return JSON.parse(txt); }
      catch (e) { throw new Error("시트 응답을 읽지 못했어요"); }
    });
  }

  /* ---------------- 내보내기(로컬 → 시트) ---------------- */
  function enqueue(id) { return global.AkkDB.outboxPut(id).then(refreshPending); }

  function pushPending() {
    if (!configured()) return Promise.resolve({ sent: 0, failed: 0 });
    var sent = 0, failed = 0;

    function step() {
      return global.AkkDB.outboxAll().then(function (rows) {
        if (!rows || !rows.length) return { sent: sent, failed: failed };
        var batch = rows.slice(0, PUSH_BATCH);
        return batch.reduce(function (chain, row) {
          return chain.then(function () {
            return global.AkkDB.getTx(row.id).then(function (t) {
              if (!t) return global.AkkDB.outboxDel(row.id);
              var body = Number(t.is_deleted) === 1
                ? { token: st.cfg.token, action: "delete", id: t.id }
                : { token: st.cfg.token, action: "upsert", tx: t };
              return post(body).then(function (d) {
                if (!d || !d.ok) throw new Error(errorText(d));
                sent++;
                return global.AkkDB.outboxDel(row.id);
              }).catch(function (e) {
                failed++;
                throw e;
              });
            });
          });
        }, Promise.resolve()).then(function () {
          return refreshPending();
        }).then(function (left) {
          if (failed || left === 0) return { sent: sent, failed: failed };
          return step();
        });
      });
    }
    return step();
  }

  /* ---------------- 가져오기(시트 → 로컬) + 병합 ---------------- */
  function applySheet(items) {
    var map = {};
    (items || []).forEach(function (s) { if (s && s.id) map[String(s.id)] = s; });

    return global.AkkDB.outboxAll().then(function (ob) {
      var pending = {};
      (ob || []).forEach(function (r) { pending[r.id] = true; });

      return global.AkkDB.allTx().then(function (locals) {
        var lmap = {};
        locals.forEach(function (t) { lmap[t.id] = t; });

        var writes = [];
        Object.keys(map).forEach(function (id) {
          var loc = lmap[id] || null;
          var rec = normRec(map[id], loc);
          if (loc && pending[id] && tsOf(loc) > tsOf(rec)) return;   /* 못 보낸 로컬이 더 새로움 */
          if (loc && loc.updated_at === rec.updated_at && loc.is_deleted === rec.is_deleted &&
              loc.amount === rec.amount && loc.category === rec.category && loc.memo === rec.memo &&
              loc.who === rec.who && loc.payment === rec.payment) {
            if (pending[id]) writes.push({ rec: loc, clearOut: true });
            return;
          }
          writes.push({ rec: rec, clearOut: true });
        });

        var toEnqueue = [];
        locals.forEach(function (t) {
          if (!inScope(t)) return;
          if (Number(t.is_deleted) === 1) return;   /* 삭제 표시는 시트로 새로 올리지 않는다 */
          if (map[t.id]) return;
          if (pending[t.id]) return;
          toEnqueue.push(t.id);
        });

        return global.AkkDB.putMany(writes.map(function (w) { return w.rec; })).then(function () {
          return Promise.all(writes.filter(function (w) { return w.clearOut; })
            .map(function (w) { return global.AkkDB.outboxDel(w.rec.id); }));
        }).then(function () {
          return Promise.all(toEnqueue.map(function (id) { return global.AkkDB.outboxPut(id); }));
        }).then(function () {
          return { applied: writes.length, queued: toEnqueue.length };
        });
      });
    }).then(function (r) { return refreshPending().then(function () { return r; }); });
  }

  /* ---------------- 동기화 한 번 ---------------- */
  function syncNow(opts) {
    var o = opts || {};
    if (!configured()) { st.phase = "local"; emit(); return Promise.resolve(st); }
    if (st.busy) return Promise.resolve(st);
    st.busy = true;
    st.phase = "syncing";
    st.err = "";
    emit();

    return pushPending()
      .then(function () { return list(); })
      .then(function (items) { return applySheet(items); })
      .then(function () {
        st.phase = "ok";
        st.last = Date.now();
        return global.AkkDB.setMeta(LAST_KEY, st.last);
      })
      .catch(function (e) {
        st.phase = "off";
        st.err = String((e && e.message) || e);
      })
      .then(function () {
        st.busy = false;
        return refreshPending();
      })
      .then(function () {
        emit();
        if (o.retry && st.phase === "ok" && st.pending > 0) {
          return syncNow({ retry: false });
        }
        return st;
      });
  }

  function maybeSync(maxAgeMs) {
    if (!configured() || st.busy) return Promise.resolve(st);
    if (st.phase === "ok" && (Date.now() - st.last) < (maxAgeMs || 20000)) return Promise.resolve(st);
    return syncNow({ retry: true });
  }

  global.AkkSync = {
    SINCE: SINCE,
    st: st,
    on: on,
    load: load,
    save: save,
    clear: clear,
    configured: configured,
    urlValid: urlValid,
    ping: ping,
    list: list,
    post: post,
    enqueue: enqueue,
    pushPending: pushPending,
    refreshPending: refreshPending,
    syncNow: syncNow,
    maybeSync: maybeSync,
    inScope: inScope,
    nowIso: nowIso
  };
})(typeof self !== "undefined" ? self : this);
