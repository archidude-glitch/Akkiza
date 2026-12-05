/* MoaDude · IndexedDB 저장소
 *
 * tx     : 가계부 기록 (id 기준). 삭제는 is_deleted = 1 로 남겨 시트와 이력을 맞춘다.
 * meta   : 설정·구성원·동기화 상태 같은 작은 값들 (k, v)
 * outbox : 아직 구글 시트로 못 보낸 기록 (재시도용)
 */
(function (global) {
  "use strict";

  var DB_NAME = "akkiza";
  var DB_VERSION = 1;
  var _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) { reject(new Error("이 브라우저에서는 저장소를 쓸 수 없어요")); return; }
      var req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains("tx")) db.createObjectStore("tx", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
        if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" });
      };
      req.onsuccess = function () { _db = req.result; resolve(_db); };
      req.onerror = function () { reject(req.error || new Error("저장소를 열지 못했어요")); };
      req.onblocked = function () { reject(new Error("다른 창에서 앱을 쓰고 있어요. 그 창을 닫고 다시 열어 주세요")); };
    });
  }

  function tx(name, mode) {
    return open().then(function (db) { return db.transaction(name, mode).objectStore(name); });
  }

  function wrap(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  function getAll(name) {
    return tx(name, "readonly").then(function (st) { return wrap(st.getAll()); });
  }

  var AkkDB = {
    open: open,

    /* ---------------- meta ---------------- */
    getMeta: function (k, fallback) {
      return tx("meta", "readonly").then(function (st) { return wrap(st.get(k)); })
        .then(function (row) { return (row && row.v !== undefined) ? row.v : fallback; })
        .catch(function () { return fallback; });
    },
    setMeta: function (k, v) {
      return tx("meta", "readwrite").then(function (st) { return wrap(st.put({ k: k, v: v })); });
    },
    delMeta: function (k) {
      return tx("meta", "readwrite").then(function (st) { return wrap(st.delete(k)); });
    },

    /* ---------------- 기록 ---------------- */
    allTx: function () { return getAll("tx").then(function (l) { return l || []; }); },
    getTx: function (id) { return tx("tx", "readonly").then(function (st) { return wrap(st.get(id)); }); },
    putTx: function (rec) {
      return tx("tx", "readwrite").then(function (st) { return wrap(st.put(rec)); });
    },
    putMany: function (list) {
      if (!list || !list.length) return Promise.resolve();
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var t = db.transaction("tx", "readwrite");
          var st = t.objectStore("tx");
          list.forEach(function (rec) { st.put(rec); });
          t.oncomplete = function () { resolve(); };
          t.onerror = function () { reject(t.error); };
          t.onabort = function () { reject(t.error); };
        });
      });
    },
    delTx: function (id) {
      return tx("tx", "readwrite").then(function (st) { return wrap(st.delete(id)); });
    },
    countTx: function () {
      return tx("tx", "readonly").then(function (st) { return wrap(st.count()); });
    },

    /* ---------------- outbox ---------------- */
    outboxAll: function () { return getAll("outbox").then(function (l) { return l || []; }); },
    outboxPut: function (id) {
      return tx("outbox", "readwrite").then(function (st) {
        return wrap(st.put({ id: id, at: new Date().toISOString() }));
      });
    },
    outboxDel: function (id) {
      return tx("outbox", "readwrite").then(function (st) { return wrap(st.delete(id)); });
    },
    outboxClear: function () {
      return tx("outbox", "readwrite").then(function (st) { return wrap(st.clear()); });
    },

    /* ---------------- 기타 ---------------- */
    wipe: function () {
      return open().then(function (db) {
        return Promise.all(["tx", "outbox"].map(function (name) {
          return new Promise(function (resolve, reject) {
            var t = db.transaction(name, "readwrite");
            t.objectStore(name).clear();
            t.oncomplete = function () { resolve(); };
            t.onerror = function () { reject(t.error); };
          });
        }));
      });
    },
    estimate: function () {
      if (global.navigator && navigator.storage && navigator.storage.estimate) return navigator.storage.estimate();
      return Promise.resolve(null);
    }
  };

  global.AkkDB = AkkDB;
})(typeof self !== "undefined" ? self : this);
