/* MoaDude · Firebase Firestore 실시간 공유 (가족 방)
 *
 * - 방을 만들지 않아도 앱은 그대로 동작한다(IndexedDB 로컬 = 원본).
 * - 방을 만들면 rooms/{roomId}/transactions 에 기록을 올리고, 상대 폰의 기록을
 *   onSnapshot 으로 실시간으로 받아 온다. 방 ID는 24자리 난수라 남이 추측할 수 없다.
 * - 규칙(Firestore Rules)상 방 목록 조회는 막혀 있고, 방 ID를 아는 기기만 읽고 쓸 수 있다.
 * - 오프라인이면 이 폰에 먼저 저장하고 outbox 에 남겨 두었다가, 다시 연결되면 올린다.
 * - 충돌은 updated_at(수정 시각)이 더 새로운 쪽을 남긴다.
 */
(function (global) {
  "use strict";

  /* Firebase 웹 앱 설정 — 공개되어도 되는 값(보호는 Firestore 규칙이 담당) */
  var FIREBASE_CONFIG = {
    apiKey: "AIzaSyDJjbZ1FvgR0kgDI9UupISyOV4AyV7alsQ",
    authDomain: "moadude-ledger.firebaseapp.com",
    projectId: "moadude-ledger",
    storageBucket: "moadude-ledger.firebasestorage.app",
    messagingSenderId: "365687487860",
    appId: "1:365687487860:web:80e3e7a39093e695148021"
  };
  var SDK_BASE = "https://www.gstatic.com/firebasejs/10.14.1/";
  var SDK_FILES = ["firebase-app-compat.js", "firebase-firestore-compat.js"];

  var ROOM_KEY = "room_id";
  var LAST_KEY = "room_last";
  var SINCE = "2026-01-01";          /* 이 날짜 이전 내역은 방에 올리지 않는다 */
  var ROOM_MIN = 20;
  var ROOM_ID_LEN = 24;
  var PUSH_BATCH = 8;

  var st = {
    phase: "local",                  /* local | syncing | ok | off */
    busy: false,
    last: 0,
    pending: 0,
    err: "",
    live: false,                     /* 실시간 수신 중 */
    cfg: { roomId: "" }
  };
  var listeners = [];
  var dataListeners = [];
  var _db = null;
  var _unsubTx = null;
  var _unsubRoom = null;
  var _startTask = null;
  var sdkTask = null;

  function on(fn) { if (typeof fn === "function") listeners.push(fn); }
  function onData(fn) { if (typeof fn === "function") dataListeners.push(fn); }
  function emit() { listeners.forEach(function (fn) { try { fn(st); } catch (e) {} }); }
  function emitData() { dataListeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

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
      id: String(s.id || (loc && loc.id) || ""),
      date: String(s.date || (loc && loc.date) || ""),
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
  function sameRec(a, b) {
    return String(a.updated_at) === String(b.updated_at) &&
      Number(a.is_deleted || 0) === Number(b.is_deleted || 0) &&
      Number(a.amount) === Number(b.amount) &&
      String(a.date) === String(b.date) &&
      String(a.kind) === String(b.kind) &&
      String(a.category) === String(b.category) &&
      String(a.payment) === String(b.payment) &&
      Number(a.is_fixed || 0) === Number(b.is_fixed || 0) &&
      String(a.memo || "") === String(b.memo || "") &&
      String(a.who || "") === String(b.who || "");
  }
  function clean(t) {
    return {
      date: String(t.date || ""),
      kind: t.kind === "income" ? "income" : "expense",
      amount: Number(t.amount) || 0,
      category: String(t.category || "기타"),
      payment: String(t.payment || ""),
      is_fixed: Number(t.is_fixed) ? 1 : 0,
      memo: String(t.memo == null ? "" : t.memo),
      who: String(t.who || ""),
      created_at: String(t.created_at || ""),
      updated_at: String(t.updated_at || nowIso()),
      is_deleted: Number(t.is_deleted) ? 1 : 0
    };
  }

  /* ---------------- 방 ID ---------------- */
  function newRoomId() {
    var abc = "abcdefghijkmnpqrstuvwxyz23456789";   /* 헷갈리는 l·o·0·1 제외 */
    var bytes = new Uint8Array(ROOM_ID_LEN);
    if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    var out = "";
    for (var j = 0; j < bytes.length; j++) out += abc.charAt(bytes[j] % abc.length);
    return out;
  }
  function roomValid(id) { return /^[A-Za-z0-9]{20,64}$/.test(String(id || "").trim()); }

  /* ---------------- Firebase SDK ---------------- */
  function loadSdk() {
    if (sdkTask) return sdkTask;
    sdkTask = new Promise(function (resolve, reject) {
      if (global.firebase && global.firebase.firestore) { resolve(global.firebase); return; }
      if (typeof document === "undefined") { reject(new Error("여기서는 Firebase를 쓸 수 없어요")); return; }
      var i = 0;
      function next() {
        if (i >= SDK_FILES.length) {
          if (global.firebase && global.firebase.firestore) resolve(global.firebase);
          else { sdkTask = null; reject(new Error("Firebase를 불러오지 못했어요 (인터넷 연결을 확인해 주세요)")); }
          return;
        }
        var s = document.createElement("script");
        s.src = SDK_BASE + SDK_FILES[i++];
        s.async = false;
        s.onload = next;
        s.onerror = function () {
          sdkTask = null;
          reject(new Error("Firebase를 불러오지 못했어요 (인터넷 연결을 확인해 주세요)"));
        };
        document.head.appendChild(s);
      }
      next();
    });
    return sdkTask;
  }

  function ensureDb() {
    if (_db) return Promise.resolve(_db);
    return loadSdk().then(function (fb) {
      var app;
      try { app = fb.app(); }
      catch (e) { app = fb.initializeApp(FIREBASE_CONFIG); }
      _db = app.firestore();
      return _db;
    });
  }

  function errText(e) {
    var code = String((e && (e.code || e.name)) || "");
    var msg = String((e && e.message) || e || "");
    if (code.indexOf("permission-denied") >= 0) return "이 초대 링크로는 장부에 들어갈 수 없어요 (방이 없거나 주소가 달라요)";
    if (code.indexOf("unavailable") >= 0 || code.indexOf("offline") >= 0) return "서버에 연결하지 못했어요 · 연결되면 자동으로 맞춰집니다";
    if (code.indexOf("failed-precondition") >= 0) return "Firestore 설정을 확인해 주세요";
    if (msg.indexOf("불러오지 못했") >= 0) return msg;
    return msg || "동기화 중 문제가 생겼어요";
  }

  /* ---------------- 설정 ---------------- */
  function configured() { return !!st.cfg.roomId; }
  function roomId() { return st.cfg.roomId; }
  function roomShort() { return st.cfg.roomId ? st.cfg.roomId.slice(0, 6) : ""; }

  function load() {
    return Promise.all([
      global.AkkDB.getMeta(ROOM_KEY, ""),
      global.AkkDB.getMeta(LAST_KEY, 0)
    ]).then(function (res) {
      var id = String(res[0] || "").trim();
      st.cfg = { roomId: roomValid(id) ? id : "" };
      st.last = Number(res[1]) || 0;
      st.phase = configured() ? "syncing" : "local";
      return refreshPending();
    }).then(function () {
      emit();
      if (configured()) return start().catch(function (e) { st.err = errText(e); });
      return null;
    }).then(function () { emit(); return st; });
  }

  function save(id) {
    var rid = String(id || "").trim();
    if (!roomValid(rid)) return Promise.reject(new Error("초대 링크가 올바르지 않아요"));
    st.cfg = { roomId: rid };
    st.phase = "syncing";
    st.err = "";
    emit();
    return global.AkkDB.setMeta(ROOM_KEY, rid).then(function () {
      emit();
      return start();
    }).then(function () { return rid; });
  }

  function clear() {
    stopListeners();
    st.cfg = { roomId: "" };
    st.phase = "local";
    st.live = false;
    st.err = "";
    st.last = 0;
    return Promise.all([
      global.AkkDB.setMeta(ROOM_KEY, ""),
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

  /* ---------------- 실시간 수신 ---------------- */
  function stopListeners() {
    if (_unsubTx) { try { _unsubTx(); } catch (e) {} _unsubTx = null; }
    if (_unsubRoom) { try { _unsubRoom(); } catch (e) {} _unsubRoom = null; }
  }

  function txCol(db) {
    return db.collection("rooms").doc(st.cfg.roomId).collection("transactions");
  }

  function start() {
    if (!configured()) { st.phase = "local"; return Promise.resolve(st); }
    if (_startTask) return _startTask;
    _startTask = ensureDb().then(function (db) {
      stopListeners();
      _unsubTx = txCol(db).onSnapshot(function (snap) {
        st.live = true;
        if (!st.busy) st.phase = "ok";
        st.last = Date.now();
        st.err = "";
        emit();
        return applyChanges(snap).then(function (n) {
          return global.AkkDB.setMeta(LAST_KEY, st.last).then(function () {
            emit();
            if (n) emitData();
          });
        });
      }, function (e) {
        st.live = false;
        st.phase = global.navigator && global.navigator.onLine === false ? "off" : "off";
        st.err = errText(e);
        emit();
      });
      _unsubRoom = db.collection("rooms").doc(st.cfg.roomId).onSnapshot(function (doc) {
        if (!doc.exists) return;
        var d = doc.data() || {};
        var mem = Array.isArray(d.members) ? d.members : null;
        if (mem && mem.length) {
          global.AkkDB.setMeta("members", mem.slice(0, 8)).then(function () { emitData(); });
        }
      }, function () {});
      return st;
    }).catch(function (e) {
      _startTask = null;
      st.phase = "off";
      st.err = errText(e);
      emit();
      throw e;
    });
    _startTask.then(function () { _startTask = null; }, function () {});
    return _startTask;
  }

  function applyChanges(snap) {
    var changes = (snap && snap.docChanges) ? snap.docChanges() : [];
    if (!changes.length) return Promise.resolve(0);
    return global.AkkDB.allTx().then(function (locals) {
      var lmap = {};
      (locals || []).forEach(function (t) { lmap[t.id] = t; });
      return global.AkkDB.outboxAll().then(function (ob) {
        var pending = {};
        (ob || []).forEach(function (r) { pending[r.id] = true; });

        var writes = [];
        changes.forEach(function (ch) {
          if (ch.type === "removed") return;
          var id = ch.doc.id;
          var rec = normRec(ch.doc.data() || {}, lmap[id]);
          rec.id = id;
          var loc = lmap[id];
          if (loc && tsOf(loc) > tsOf(rec)) return;       /* 아직 못 올린 로컬이 더 새로움 */
          if (loc && sameRec(loc, rec)) {
            if (pending[id]) writes.push({ rec: loc, clearOut: true });
            return;
          }
          writes.push({ rec: rec, clearOut: true });
        });
        if (!writes.length) return 0;

        return global.AkkDB.putMany(writes.map(function (w) { return w.rec; })).then(function () {
          return Promise.all(writes.filter(function (w) { return w.clearOut; })
            .map(function (w) { return global.AkkDB.outboxDel(w.rec.id); }));
        }).then(function () { return writes.length; });
      });
    }).catch(function (e) {
      console.warn("받은 기록을 저장하지 못했어요", e);
      return 0;
    });
  }

  /* ---------------- 보내기 ---------------- */
  function enqueue(id) {
    return global.AkkDB.outboxPut(id).then(refreshPending).catch(function () {});
  }

  function pushOne(id) {
    if (!configured()) return Promise.resolve();
    return ensureDb().then(function (db) {
      return global.AkkDB.getTx(id).then(function (t) {
        if (!t) return global.AkkDB.outboxDel(id);
        return txCol(db).doc(String(t.id)).set(clean(t), { merge: true })
          .then(function () { return global.AkkDB.outboxDel(id); });
      });
    });
  }

  function pushPending() {
    if (!configured()) return Promise.resolve({ sent: 0, failed: 0 });
    var sent = 0, failed = 0;
    function step() {
      return global.AkkDB.outboxAll().then(function (rows) {
        if (!rows || !rows.length) return { sent: sent, failed: failed };
        var batch = rows.slice(0, PUSH_BATCH);
        return batch.reduce(function (chain, row) {
          return chain.then(function () { return stepOne(row.id); });
        }, Promise.resolve()).then(function () {
          return refreshPending();
        }).then(function (left) {
          if (failed || left === 0) return { sent: sent, failed: failed };
          return step();
        });
      });
    }
    function stepOne(id) {
      return pushOne(id).then(function () { sent++; })
        .catch(function (e) {
          failed++;
          st.err = errText(e);
          throw e;
        });
    }
    return step().catch(function () { return { sent: sent, failed: failed }; });
  }

  /* ---------------- 처음 맞추기(놓친 기록 정리) ---------------- */
  function reconcile() {
    if (!configured()) return Promise.resolve(0);
    return ensureDb().then(function (db) {
      return txCol(db).get();
    }).then(function (snap) {
      var remote = {};
      snap.forEach(function (d) { remote[d.id] = d.data() || {}; });
      return global.AkkDB.allTx().then(function (locals) {
        var push = [];
        (locals || []).forEach(function (t) {
          if (!inScope(t)) return;
          var r = remote[t.id];
          if (!r) { push.push(t.id); return; }
          if (tsOf(t) > tsOf(normRec(r, t))) push.push(t.id);
        });
        return Promise.all(push.map(function (id) { return global.AkkDB.outboxPut(id); }))
          .then(function () { return push.length; });
      });
    }).then(function (n) { return n; });
  }

  /* ---------------- 방 만들기 / 구성원 ---------------- */
  function createRoom() {
    var id = newRoomId();
    return ensureDb().then(function (db) {
      return global.AkkDB.getMeta("members", ["나"]).then(function (m) {
        var members = Array.isArray(m) && m.length ? m.slice(0, 8) : ["나"];
        return db.collection("rooms").doc(id).set({
          v: 1,
          name: "우리 집 장부",
          members: members,
          created_at: nowIso(),
          updated_at: nowIso()
        });
      });
    }).then(function () {
      return save(id);
    }).then(function () {
      return uploadAll();
    }).then(function () { return id; });
  }

  function uploadAll() {
    return global.AkkDB.allTx().then(function (locals) {
      var list = (locals || []).filter(inScope);
      return Promise.all(list.map(function (t) { return global.AkkDB.outboxPut(t.id); }))
        .then(function () { return pushPending(); });
    });
  }

  function roomMeta() {
    if (!configured()) return Promise.reject(new Error("방이 연결되어 있지 않아요"));
    return ensureDb().then(function (db) {
      return db.collection("rooms").doc(st.cfg.roomId).get();
    }).then(function (doc) {
      return doc.exists ? (doc.data() || {}) : {};
    });
  }

  function joinName(name) {
    var n = String(name || "").trim().slice(0, 12);
    if (!configured() || !n) return Promise.resolve();
    return ensureDb().then(function (db) {
      var ref = db.collection("rooms").doc(st.cfg.roomId);
      return db.runTransaction(function (tx) {
        return tx.get(ref).then(function (doc) {
          if (!doc.exists) return null;
          var mem = Array.isArray(doc.data().members) ? doc.data().members.slice(0, 8) : [];
          if (mem.indexOf(n) < 0) {
            mem.push(n);
            tx.update(ref, { members: mem, updated_at: nowIso() });
          }
          return mem;
        });
      });
    }).catch(function () { return null; });
  }

  /* ---------------- 동기화 한 번 ---------------- */
  function syncNow(opts) {
    var o = opts || {};
    if (!configured()) { st.phase = "local"; emit(); return Promise.resolve(st); }
    if (st.busy) return Promise.resolve(st);
    if (global.navigator && global.navigator.onLine === false) {
      st.phase = "off";
      st.err = "오프라인 · 이 폰에 저장해 두었어요";
      emit();
      return Promise.resolve(st);
    }
    st.busy = true;
    st.phase = "syncing";
    emit();

    return start()
      .then(function () { return pushPending(); })
      .then(function () { return reconcile(); })
      .then(function () { return pushPending(); })
      .then(function () {
        if (st.err) st.phase = "off"; else st.phase = "ok";
        st.last = Date.now();
        return global.AkkDB.setMeta(LAST_KEY, st.last);
      })
      .catch(function (e) {
        st.phase = "off";
        st.err = errText(e);
      })
      .then(function () {
        st.busy = false;
        return refreshPending();
      })
      .then(function () {
        emit();
        if (o.retry && st.pending > 0 && st.phase === "ok") return syncNow({ retry: false });
        return st;
      });
  }

  function maybeSync(maxAgeMs) {
    if (!configured() || st.busy) return Promise.resolve(st);
    if (st.phase === "ok" && (Date.now() - st.last) < (maxAgeMs || 20000)) return Promise.resolve(st);
    return syncNow({ retry: true });
  }

  if (global.addEventListener) {
    global.addEventListener("online", function () {
      if (configured()) syncNow({ retry: true }).then(function () { emitData(); });
    });
    global.addEventListener("offline", function () {
      if (configured()) { st.phase = "off"; st.err = "오프라인 · 이 폰에 저장 중"; emit(); }
    });
  }

  global.AkkSync = {
    SINCE: SINCE,
    ROOM_MIN: ROOM_MIN,
    st: st,
    on: on,
    onData: onData,
    load: load,
    save: save,
    clear: clear,
    configured: configured,
    roomId: roomId,
    roomShort: roomShort,
    roomValid: roomValid,
    newRoomId: newRoomId,
    createRoom: createRoom,
    roomMeta: roomMeta,
    joinName: joinName,
    enqueue: enqueue,
    pushPending: pushPending,
    refreshPending: refreshPending,
    reconcile: reconcile,
    syncNow: syncNow,
    maybeSync: maybeSync,
    inScope: inScope,
    nowIso: nowIso,
    config: FIREBASE_CONFIG
  };
})(typeof self !== "undefined" ? self : this);
