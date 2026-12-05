/* MoaDude · 화면과 기록 로직
 * 폰 안(IndexedDB)에 먼저 저장하고, 가족 방을 만들면 배우자와 실시간으로 함께 쓴다.
 */
(function () {
  "use strict";

  var APP_VERSION = "2.1.0";
  var SINCE = "2026-01-01";

  var CATS = {
    expense: ["식비", "카페/간식", "교통/주유", "생활/마트", "골프/취미", "의료/건강", "경조사/선물", "구독/고정비", "주거/공과금", "기타"],
    income: ["급여/자문", "배당/금융", "환급", "기타"]
  };
  var PAYS = ["현금", "카드", "계좌이체", "간편결제"];
  var WD = ["일", "월", "화", "수", "목", "금", "토"];
  var KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"];
  var MAX_AMOUNT = 999999999;

  /* ---------------- helpers ---------------- */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function p2(n) { return (n < 10 ? "0" : "") + n; }
  function fmt(n) { return (Number(n) || 0).toLocaleString("ko-KR"); }
  function won(n) { return "₩" + fmt(n); }
  function signedWon(n) { if (!n) return "₩0"; return (n > 0 ? "+" : "−") + "₩" + fmt(Math.abs(n)); }
  function ymd(d) { return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); }
  function dparse(s) { var a = String(s || "").split("-"); return new Date(Number(a[0]), Number(a[1]) - 1, Number(a[2])); }
  function todayStr() { return ymd(new Date()); }
  function uid() {
    try { if (window.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID(); } catch (e) {}
    var h = "";
    for (var i = 0; i < 32; i++) h += Math.floor(Math.random() * 16).toString(16);
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-4" + h.slice(13, 16) + "-a" + h.slice(17, 20) + "-" + h.slice(20, 32);
  }
  function niceDate(s) {
    var d = dparse(s);
    if (isNaN(d.getTime())) return String(s || "");
    return d.getFullYear() + "년 " + (d.getMonth() + 1) + "월 " + d.getDate() + "일 (" + WD[d.getDay()] + ")";
  }
  function shortDate(s) {
    var d = dparse(s);
    if (isNaN(d.getTime())) return String(s || "");
    return (d.getMonth() + 1) + "월 " + d.getDate() + "일";
  }
  function stamp(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(iso || ""));
    if (!m) return String(iso || "—");
    return m[1] + "." + m[2] + "." + m[3] + " " + m[4] + ":" + m[5];
  }
  function stampMs(ms) {
    var d = new Date(Number(ms) || 0);
    if (isNaN(d.getTime())) return "—";
    return d.getFullYear() + "." + p2(d.getMonth() + 1) + "." + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
  }
  function b64url(s) {
    var bin = unescape(encodeURIComponent(s));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64url(s) {
    var t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) t += "=";
    return decodeURIComponent(escape(atob(t)));
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    requestAnimationFrame(function () { t.classList.add("on"); });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.remove("on");
      setTimeout(function () { t.hidden = true; }, 220);
    }, 2400);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "readonly");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  /* ---------------- state ---------------- */
  var S = {
    tab: "record",
    kind: "expense",
    date: todayStr(),
    amount: 0,
    memo: "",
    cat: { expense: null, income: null },
    pay: "카드",
    fixed: false,
    who: null,
    dup: false,
    txs: [],
    members: ["나"],
    swReg: null,
    swWaiting: false,
    persist: null
  };

  function liveTx() {
    return S.txs.filter(function (t) { return Number(t.is_deleted) !== 1; })
      .sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        var au = String(a.updated_at || a.created_at || ""), bu = String(b.updated_at || b.created_at || "");
        if (au === bu) return 0;
        return au < bu ? 1 : -1;
      });
  }

  function loadTxs() {
    return window.AkkDB.allTx().then(function (list) {
      var cutoff = Date.now() - 120 * 86400000;
      var keep = [], drop = [];
      (list || []).forEach(function (t) {
        if (Number(t.is_deleted) === 1 && Date.parse(String(t.updated_at || "")) < cutoff) drop.push(t.id);
        else keep.push(t);
      });
      S.txs = keep;
      if (drop.length) return Promise.all(drop.map(function (id) { return window.AkkDB.delTx(id); }));
    }).catch(function (e) {
      console.warn("기록을 읽지 못했어요", e);
      S.txs = [];
    });
  }

  function refresh() {
    renderHeader();
    renderSync();
    renderList();
    renderReport();
    if (S.tab === "settings") renderSettings();
  }

  /* ---------------- header ---------------- */
  function renderHeader() {
    var now = new Date(), ym = ymd(now).slice(0, 7);
    var inc = 0, exp = 0;
    liveTx().forEach(function (t) {
      if (String(t.date).slice(0, 7) !== ym) return;
      var a = Number(t.amount) || 0;
      if (t.kind === "income") inc += a; else exp += a;
    });
    var net = inc - exp;
    $("netK").textContent = (now.getMonth() + 1) + "월 순액";
    var v = $("netV");
    v.textContent = signedWon(net);
    v.className = "net-v" + (net > 0 ? " inc" : net < 0 ? " exp" : "");
  }

  /* ---------------- sync bar ---------------- */
  function renderSync() {
    var pill = $("syncPill"), txt = $("syncText"), btn = $("syncRefresh");
    if (!pill || !txt) return;
    pill.classList.remove("ok", "syncing", "off");
    var st = window.AkkSync.st;
    var cls = "off", s = "";
    if (!window.AkkSync.configured()) {
      cls = "off";
      s = "이 기기에 저장 중";
      if (st.pending) s += " (" + st.pending + "건)";
    } else if (st.phase === "syncing") {
      cls = "syncing";
      s = "가족 방과 맞추는 중…";
    } else if (st.phase === "ok") {
      cls = "ok";
      s = st.live ? "가족 방 연결됨 · 실시간" : "가족 방 연결됨";
      if (st.last) { var d = new Date(st.last); s += " · " + p2(d.getHours()) + ":" + p2(d.getMinutes()); }
      if (st.pending > 0) s += " · 대기 " + st.pending + "건";
    } else {
      cls = "off";
      s = "오프라인 · 기기에 저장됨";
      if (st.pending > 0) s += " (" + st.pending + "건 대기)";
    }
    pill.classList.add(cls);
    txt.textContent = s;
    pill.setAttribute("aria-label", "가족 방 연결 상태: " + s);
    if (btn) {
      btn.hidden = !window.AkkSync.configured();
      btn.classList.toggle("spin", st.phase === "syncing");
    }
  }

  function syncNow(opts) {
    var quiet = !!(opts && opts.quiet);
    if (!window.AkkSync.configured()) return Promise.resolve();
    return window.AkkSync.syncNow({ retry: true }).then(function () {
      return loadTxs();
    }).then(function () {
      refresh();
      var st = window.AkkSync.st;
      if (!quiet && st.phase === "off" && st.err) toast(st.err);
    });
  }

  /* ---------------- amount / record form ---------------- */
  function catOf(kind) { return S.cat[kind] || "기타"; }

  function renderAmount() {
    var v = $("amountVal");
    v.textContent = fmt(S.amount);
    v.classList.toggle("zero", !S.amount);
    $("amountRow").classList.toggle("inc", S.kind === "income");
    var sb = $("saveBtn");
    sb.disabled = !(S.amount > 0);
    sb.textContent = S.amount > 0
      ? (S.kind === "expense" ? "지출 " : "수입 ") + won(S.amount) + " 기록"
      : "기록하기";
    $("dupBanner").hidden = !S.dup;
  }

  function chipRow(container, items, selected, onPick) {
    clear(container);
    items.forEach(function (item) {
      var b = el("button", "chip" + (selected === item ? " on" : ""), item);
      b.type = "button";
      b.setAttribute("aria-pressed", selected === item ? "true" : "false");
      b.addEventListener("click", function () { onPick(item); });
      container.appendChild(b);
    });
  }

  function renderRecord() {
    $("dateLabel").textContent = niceDate(S.date);
    if ($("dateInput").value !== S.date) $("dateInput").value = S.date;
    $("qToday").classList.toggle("on", S.date === todayStr());
    var y = new Date(); y.setDate(y.getDate() - 1);
    $("qYest").classList.toggle("on", S.date === ymd(y));

    var kb = $("kindSeg").querySelectorAll("button");
    for (var i = 0; i < kb.length; i++) {
      var on = kb[i].getAttribute("data-kind") === S.kind;
      kb[i].classList.toggle("on", on);
      kb[i].setAttribute("aria-pressed", on ? "true" : "false");
    }

    chipRow($("catChips"), CATS[S.kind], S.cat[S.kind], function (c) {
      S.cat[S.kind] = (S.cat[S.kind] === c ? null : c);
      S.dup = false;
      renderRecord();
    });
    chipRow($("payChips"), PAYS, S.pay, function (p) { S.pay = p; renderRecord(); });
    chipRow($("whoChips"), S.members, S.who, function (p) {
      S.who = p;
      window.AkkDB.setMeta("who", p).catch(function () {});
      $("whoChips").classList.remove("need");
      renderRecord();
    });

    $("fixedTgl").checked = !!S.fixed;
    $("fixedTgl").disabled = S.kind !== "expense";
    $("fixedRow").classList.toggle("off", S.kind !== "expense");
    $("whoHint").textContent = S.who ? "" : "필수";
    $("whoHint").hidden = !!S.who;

    renderAmount();
  }

  function press(k) {
    var v = Number(S.amount) || 0;
    if (k === "⌫") v = Math.floor(v / 10);
    else if (k === "00") v = v * 100;
    else v = v * 10 + Number(k);
    if (v > MAX_AMOUNT) v = MAX_AMOUNT;
    S.amount = v;
    S.dup = false;
    renderAmount();
  }

  function dupCheck() {
    if (S.kind !== "expense" || !S.fixed) return null;
    var ym = S.date.slice(0, 7), cat = catOf("expense"), amt = Number(S.amount);
    var list = liveTx();
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t.kind === "expense" && Number(t.is_fixed) === 1 &&
          String(t.date).slice(0, 7) === ym && t.category === cat && Number(t.amount) === amt) return t;
    }
    return null;
  }

  function savePress() {
    if (!(S.amount > 0)) { toast("금액을 입력해 주세요"); return; }
    if (!S.who) {
      $("whoChips").classList.add("need");
      toast("누가 기록하는지 골라 주세요");
      return;
    }
    if (!S.dup) {
      var d = dupCheck();
      if (d) { S.dup = true; renderAmount(); return; }
    }
    commit();
  }

  function commit() {
    var now = window.AkkSync.nowIso();
    var rec = {
      id: uid(),
      date: S.date,
      kind: S.kind,
      amount: Number(S.amount),
      category: catOf(S.kind),
      payment: S.pay,
      is_fixed: (S.kind === "expense" && S.fixed) ? 1 : 0,
      memo: String(S.memo || "").trim(),
      who: S.who,
      created_at: now,
      updated_at: now,
      is_deleted: 0
    };
    window.AkkDB.putTx(rec).then(function () {
      if (window.AkkSync.configured()) return window.AkkSync.enqueue(rec.id);
    }).then(function () {
      S.amount = 0;
      S.memo = "";
      S.fixed = false;
      S.cat[S.kind] = null;
      S.dup = false;
      $("memoInput").value = "";
      return loadTxs();
    }).then(function () {
      renderRecord();
      refresh();
      toast((rec.kind === "expense" ? "지출 " : "수입 ") + won(rec.amount) + " 기록했어요");
      if (window.AkkSync.configured()) syncNow({ quiet: true });
    }).catch(function (e) {
      toast("저장하지 못했어요 · " + (e && e.message ? e.message : e));
    });
  }

  /* ---------------- list ---------------- */
  function txRow(t) {
    var b = el("button", "tx");
    b.type = "button";
    var left = el("div");
    left.appendChild(el("div", "m", String(t.memo || "").trim() || String(t.category || "기타")));
    var meta = [];
    if (t.category) meta.push(t.category);
    if (t.payment) meta.push(t.payment);
    if (t.who) meta.push(t.who);
    if (Number(t.is_fixed) === 1) meta.push("고정");
    if (String(t.id).indexOf("sms_") === 0) meta.push("문자");
    left.appendChild(el("div", "s", meta.join(" · ")));
    b.appendChild(left);

    var right = el("div");
    var inc = t.kind === "income";
    right.appendChild(el("div", "a " + (inc ? "inc" : "exp"), (inc ? "+" : "−") + fmt(Number(t.amount) || 0)));
    right.appendChild(el("div", "s2", inc ? "수입" : "지출"));
    b.appendChild(right);
    b.setAttribute("aria-label", niceDate(t.date) + " " + (String(t.memo || "").trim() || t.category || "") + " " +
      (inc ? "수입 " : "지출 ") + fmt(Number(t.amount) || 0) + "원");
    b.addEventListener("click", function () { openSheet(t.id); });
    return b;
  }

  function renderList() {
    var tx = liveTx();
    var body = $("listBody");
    if (!body) return;
    clear(body);
    $("listCount").textContent = tx.length ? "기록 " + tx.length + "건" : "";
    $("listEmpty").hidden = tx.length > 0;
    if (!tx.length) return;

    var order = [], map = {};
    tx.forEach(function (t) {
      var key = String(t.date);
      if (!map[key]) { map[key] = []; order.push(key); }
      map[key].push(t);
    });

    order.forEach(function (date) {
      var items = map[date];
      var g = el("div", "day");
      var h = el("div", "day-h");
      var dl = el("span", "d", shortDate(date));
      var dd = dparse(date);
      if (!isNaN(dd.getTime())) dl.appendChild(el("small", null, WD[dd.getDay()] + "요일"));
      h.appendChild(dl);

      var inc = 0, exp = 0;
      items.forEach(function (t) {
        var a = Number(t.amount) || 0;
        if (t.kind === "income") inc += a; else exp += a;
      });
      var tt = el("span", "day-t");
      if (inc) tt.appendChild(el("b", "inc", "+" + fmt(inc)));
      if (inc && exp) tt.appendChild(document.createTextNode("  ·  "));
      if (exp) tt.appendChild(el("b", "exp", "−" + fmt(exp)));
      h.appendChild(tt);

      g.appendChild(h);
      items.forEach(function (t) { g.appendChild(txRow(t)); });
      body.appendChild(g);
    });
  }

  /* ---------------- detail sheet ---------------- */
  var SH = { id: null, mode: "view", draft: null, confirm: false };

  function findTx(id) {
    for (var i = 0; i < S.txs.length; i++) if (S.txs[i].id === id) return S.txs[i];
    return null;
  }

  function openSheet(id) {
    SH.id = id;
    SH.mode = "view";
    SH.draft = null;
    SH.confirm = false;
    if (!findTx(id)) return;
    renderSheet();
    var w = $("sheetWrap");
    w.hidden = false;
    requestAnimationFrame(function () { w.classList.add("on"); });
  }
  function closeSheet() {
    var w = $("sheetWrap");
    w.classList.remove("on");
    setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 240);
  }

  function addRow(table, k, v, onTap) {
    var r = el("div", "sh-row" + (onTap ? " tap" : ""));
    r.appendChild(el("span", "k", k));
    r.appendChild(el("span", "v2", v));
    if (onTap) {
      r.appendChild(el("span", "chev", "›"));
      r.addEventListener("click", onTap);
      r.setAttribute("role", "button");
      r.setAttribute("aria-label", k + " " + v + " — 수정");
    }
    table.appendChild(r);
  }

  function beginEdit(tx) {
    SH.mode = "edit";
    SH.draft = {
      date: tx.date, kind: tx.kind, amount: Number(tx.amount) || 0,
      category: tx.category || "기타", payment: tx.payment || PAYS[1],
      is_fixed: Number(tx.is_fixed) || 0, memo: tx.memo || "", who: tx.who || null
    };
    renderSheet();
  }

  function renderSheet() {
    var tx = findTx(SH.id);
    var body = $("sheetBody");
    clear(body);
    if (!tx) { closeSheet(); return; }
    if (SH.mode === "edit") { renderSheetEdit(tx, body); return; }

    var top = el("div", "sh-top");
    top.appendChild(el("div", "sh-kick", tx.kind === "income" ? "수입" : "지출"));
    top.appendChild(el("div", "sh-amt " + (tx.kind === "income" ? "inc" : "exp"),
      (tx.kind === "income" ? "+" : "−") + won(Number(tx.amount) || 0)));
    var tags = el("div", "shtags");
    if (Number(tx.is_fixed) === 1) tags.appendChild(el("span", "sh-fixed", "고정비"));
    if (String(tx.id).indexOf("sms_") === 0) tags.appendChild(el("span", "sh-fixed", "카드 문자"));
    if (tags.childNodes.length) top.appendChild(tags);
    body.appendChild(top);

    var table = el("div", "sh-rows");
    var goEdit = function () { beginEdit(tx); };
    addRow(table, "날짜", niceDate(tx.date), goEdit);
    addRow(table, "분류", tx.category || "기타", goEdit);
    addRow(table, "결제수단", tx.payment || "—", goEdit);
    addRow(table, "기록한 사람", tx.who || "—", goEdit);
    addRow(table, "메모", String(tx.memo || "").trim() || "— (눌러서 추가)", goEdit);
    if (tx.created_at) addRow(table, "입력", stamp(tx.created_at));
    if (tx.updated_at && tx.created_at && tx.updated_at !== tx.created_at) addRow(table, "수정", stamp(tx.updated_at));
    body.appendChild(table);

    if (SH.confirm) {
      var cb = el("div", "confirm");
      cb.appendChild(el("p", "confirm-t", "이 기록을 장부에서 지울까요?"));
      cb.appendChild(el("p", "confirm-s", window.AkkSync.configured()
        ? "삭제로 표시되어 함께 쓰는 장부에도 이력이 남습니다."
        : "이 폰에서 지워집니다."));
      var row = el("div", "sh-acts");
      var no = el("button", "btn-s", "취소");
      no.type = "button";
      no.addEventListener("click", function () { SH.confirm = false; renderSheet(); });
      var yes = el("button", "btn-s danger solid", "삭제");
      yes.type = "button";
      yes.addEventListener("click", function () { doDelete(tx.id); });
      row.appendChild(no);
      row.appendChild(yes);
      cb.appendChild(row);
      body.appendChild(cb);
      return;
    }

    var acts = el("div", "sh-acts");
    var edit = el("button", "btn-s primary", "수정");
    edit.type = "button";
    edit.addEventListener("click", function () { beginEdit(tx); });
    var del = el("button", "btn-s danger", "삭제");
    del.type = "button";
    del.addEventListener("click", function () { SH.confirm = true; renderSheet(); });
    var close = el("button", "btn-s", "닫기");
    close.type = "button";
    close.addEventListener("click", closeSheet);
    acts.appendChild(edit);
    acts.appendChild(del);
    acts.appendChild(close);
    body.appendChild(acts);
  }

  function renderSheetEdit(tx, body) {
    var d = SH.draft;
    body.appendChild(el("div", "sh-title", "기록 수정"));

    var f1 = el("div", "fld");
    f1.appendChild(el("div", "lbl", "날짜"));
    var di = document.createElement("input");
    di.type = "date";
    di.className = "inp";
    di.value = d.date;
    di.addEventListener("change", function () { if (di.value) d.date = di.value; });
    f1.appendChild(di);
    body.appendChild(f1);

    var f2 = el("div", "fld");
    f2.appendChild(el("div", "lbl", "구분"));
    var seg = el("div", "seg");
    [["expense", "지출"], ["income", "수입"]].forEach(function (pair) {
      var b = el("button", d.kind === pair[0] ? "on" : "", pair[1]);
      b.type = "button";
      b.addEventListener("click", function () {
        d.kind = pair[0];
        if (d.kind === "income") d.is_fixed = 0;
        if (CATS[d.kind].indexOf(d.category) < 0) d.category = "기타";
        renderSheet();
      });
      seg.appendChild(b);
    });
    f2.appendChild(seg);
    body.appendChild(f2);

    var f3 = el("div", "fld");
    f3.appendChild(el("div", "lbl", "금액"));
    var ai = document.createElement("input");
    ai.type = "text";
    ai.inputMode = "numeric";
    ai.className = "inp num";
    ai.value = d.amount ? fmt(d.amount) : "";
    ai.setAttribute("aria-label", "금액");
    ai.addEventListener("input", function () {
      var digits = ai.value.replace(/[^0-9]/g, "").slice(0, 9);
      d.amount = digits ? Number(digits) : 0;
      if (d.amount > MAX_AMOUNT) d.amount = MAX_AMOUNT;
      ai.value = d.amount ? fmt(d.amount) : "";
    });
    f3.appendChild(ai);
    body.appendChild(f3);

    var f4 = el("div", "fld");
    f4.appendChild(el("div", "lbl", "분류"));
    var cc = el("div", "chips");
    chipRow(cc, CATS[d.kind], d.category, function (c) { d.category = c; renderSheet(); });
    f4.appendChild(cc);
    body.appendChild(f4);

    var f5 = el("div", "fld");
    f5.appendChild(el("div", "lbl", "결제수단"));
    var pc = el("div", "chips");
    chipRow(pc, PAYS, d.payment, function (p) { d.payment = p; renderSheet(); });
    f5.appendChild(pc);
    body.appendChild(f5);

    if (d.kind === "expense") {
      var f6 = el("div", "fld row-b fixedrow");
      f6.appendChild(el("span", "lbl", "고정비"));
      var sw = el("label", "switch");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!Number(d.is_fixed);
      cb.addEventListener("change", function () { d.is_fixed = cb.checked ? 1 : 0; });
      var tr = el("span", "track");
      tr.setAttribute("aria-hidden", "true");
      sw.appendChild(cb);
      sw.appendChild(tr);
      f6.appendChild(sw);
      body.appendChild(f6);
    }

    var f7 = el("div", "fld");
    f7.appendChild(el("div", "lbl", "메모"));
    var mi = document.createElement("input");
    mi.type = "text";
    mi.className = "memo";
    mi.maxLength = 120;
    mi.value = d.memo || "";
    mi.placeholder = "한 줄 메모 (선택)";
    mi.addEventListener("input", function () { d.memo = mi.value; });
    f7.appendChild(mi);
    body.appendChild(f7);

    var f8 = el("div", "fld");
    f8.appendChild(el("div", "lbl", "누가 기록?"));
    var wc = el("div", "chips");
    chipRow(wc, S.members, d.who, function (p) { d.who = p; renderSheet(); });
    f8.appendChild(wc);
    body.appendChild(f8);

    var acts = el("div", "sh-acts");
    var cancel = el("button", "btn-s", "취소");
    cancel.type = "button";
    cancel.addEventListener("click", function () { SH.mode = "view"; SH.draft = null; renderSheet(); });
    var save = el("button", "btn-s primary", "저장");
    save.type = "button";
    save.addEventListener("click", function () {
      var amt = Number(d.amount) || 0;
      if (!(amt > 0)) { toast("금액을 입력해 주세요"); return; }
      if (!d.who) { toast("누가 기록하는지 골라 주세요"); return; }
      var rec = {
        id: tx.id,
        date: d.date,
        kind: d.kind,
        amount: amt,
        category: d.category || "기타",
        payment: d.payment || PAYS[1],
        is_fixed: (d.kind === "expense" && Number(d.is_fixed)) ? 1 : 0,
        memo: String(d.memo || "").trim(),
        who: d.who,
        created_at: tx.created_at || window.AkkSync.nowIso(),
        updated_at: window.AkkSync.nowIso(),
        is_deleted: 0
      };
      window.AkkDB.putTx(rec).then(function () {
        if (window.AkkSync.configured()) return window.AkkSync.enqueue(rec.id);
      }).then(function () {
        closeSheet();
        return loadTxs();
      }).then(function () {
        refresh();
        toast("수정했어요");
        if (window.AkkSync.configured()) syncNow({ quiet: true });
      });
    });
    acts.appendChild(cancel);
    acts.appendChild(save);
    body.appendChild(acts);
  }

  function doDelete(id) {
    var tx = findTx(id);
    if (!tx) { closeSheet(); return; }
    var cfg = window.AkkSync.configured();
    var rec = {
      id: tx.id, date: tx.date, kind: tx.kind, amount: Number(tx.amount) || 0,
      category: tx.category || "기타", payment: tx.payment || "",
      is_fixed: Number(tx.is_fixed) || 0, memo: tx.memo || "", who: tx.who || "",
      created_at: tx.created_at || window.AkkSync.nowIso(),
      updated_at: window.AkkSync.nowIso(), is_deleted: 1
    };
    var work = cfg
      ? window.AkkDB.putTx(rec).then(function () { return window.AkkSync.enqueue(rec.id); })
      : window.AkkDB.delTx(rec.id);
    work.then(function () {
      closeSheet();
      return loadTxs();
    }).then(function () {
      refresh();
      toast("삭제했어요");
      if (cfg) syncNow({ quiet: true });
    });
  }

  /* ---------------- report ---------------- */
  var R = { period: "month", y: 0, m: 0 };
  (function initAnchor() { var d = new Date(); R.y = d.getFullYear(); R.m = d.getMonth() + 1; })();

  function shiftAnchor(period, y, m, dir) {
    var unit = period === "month" ? 1 : period === "quarter" ? 3 : period === "half" ? 6 : 12;
    var idx = y * 12 + (m - 1) + dir * unit;
    var mi = ((idx % 12) + 12) % 12;
    return { y: (idx - mi) / 12, m: mi + 1 };
  }

  function periodInfo(period, y, m) {
    var start, end, label, unit;
    if (period === "month") {
      start = new Date(y, m - 1, 1); end = new Date(y, m, 0);
      label = y + "년 " + m + "월"; unit = 1;
    } else if (period === "quarter") {
      var q = Math.floor((m - 1) / 3);
      start = new Date(y, q * 3, 1); end = new Date(y, q * 3 + 3, 0);
      label = y + "년 " + (q + 1) + "분기"; unit = 3;
    } else if (period === "half") {
      var h = m <= 6 ? 0 : 1;
      start = new Date(y, h * 6, 1); end = new Date(y, h * 6 + 6, 0);
      label = y + "년 " + (h ? "하" : "상") + "반기"; unit = 6;
    } else {
      start = new Date(y, 0, 1); end = new Date(y, 11, 31);
      label = y + "년"; unit = 12;
    }
    return {
      period: period, y: y, m: m, start: start, end: end, label: label, unit: unit,
      prev: shiftAnchor(period, y, m, -1),
      next: shiftAnchor(period, y, m, 1)
    };
  }

  function sumRange(list, startS, endS) {
    var inc = 0, exp = 0, cnt = 0, fixed = 0;
    list.forEach(function (t) {
      var d = String(t.date);
      if (d < startS || d > endS) return;
      cnt++;
      var a = Number(t.amount) || 0;
      if (t.kind === "income") inc += a;
      else { exp += a; if (Number(t.is_fixed) === 1) fixed += a; }
    });
    return { income: inc, expense: exp, net: inc - exp, count: cnt, fixed: fixed };
  }

  function deltaText(cur, prev, word) {
    if (prev === 0) return word + " 대비 " + (cur === 0 ? "—" : "신규");
    var pct = (cur - prev) / prev * 100;
    var s = (pct > 0 ? "+" : pct < 0 ? "−" : "") + Math.abs(pct).toFixed(1) + "%";
    return word + " 대비 " + s;
  }
  function deltaCls(cur, prev, goodUp) {
    if (prev === 0 || cur === prev) return "";
    return (cur > prev) === goodUp ? "good" : "bad";
  }
  /* 큰 금액을 좁은 지표 칸에 넣기 위한 짧은 표기: 3,086,000 → 308.6만 */
  function compactWon(n) {
    var a = Math.abs(Number(n) || 0);
    if (a >= 100000000) return (a / 100000000).toFixed(1).replace(/\.0$/, "") + "억";
    if (a >= 10000) return (a / 10000).toFixed(1).replace(/\.0$/, "") + "만";
    return fmt(a);
  }

  function setMetric(vId, dId, text, dText, dCls) {
    $(vId).textContent = text;
    var d = $(dId);
    d.textContent = dText || "";
    d.className = "d" + (dCls ? " " + dCls : "");
  }

  var csvUrl = null;

  function renderReport() {
    if (!$("repLabel")) return;
    var p = periodInfo(R.period, R.y, R.m);
    var startS = ymd(p.start), endS = ymd(p.end);
    var list = liveTx();
    var cur = sumRange(list, startS, endS);
    var pp = periodInfo(R.period, p.prev.y, p.prev.m);
    var prevSum = sumRange(list, ymd(pp.start), ymd(pp.end));
    var np = periodInfo(R.period, p.next.y, p.next.m);

    $("repLabel").textContent = p.label;
    $("repNext").disabled = ymd(np.start) > todayStr();

    var pb = $("perSeg").querySelectorAll("button");
    for (var i = 0; i < pb.length; i++) pb[i].classList.toggle("on", pb[i].getAttribute("data-p") === R.period);

    var word = R.period === "month" ? "전월" : R.period === "quarter" ? "전분기" : R.period === "half" ? "전반기" : "전년";

    setMetric("mvIncome", "mdIncome", won(cur.income),
      deltaText(cur.income, prevSum.income, word), deltaCls(cur.income, prevSum.income, true));
    setMetric("mvExpense", "mdExpense", won(cur.expense),
      deltaText(cur.expense, prevSum.expense, word), deltaCls(cur.expense, prevSum.expense, false));
    var netDiff = cur.net - prevSum.net;
    setMetric("mvNet", "mdNet", signedWon(cur.net),
      word + " 대비 " + (netDiff === 0 ? "—" : (netDiff > 0 ? "+" : "−") + compactWon(netDiff)),
      netDiff === 0 ? "" : (netDiff > 0 ? "good" : "bad"));
    $("mvNet").className = "v" + (cur.net > 0 ? " inc" : cur.net < 0 ? " exp" : "");

    /* 분류별 지출 */
    var byCat = {};
    list.forEach(function (t) {
      var d = String(t.date);
      if (t.kind !== "expense" || d < startS || d > endS) return;
      var c = t.category || "기타";
      byCat[c] = (byCat[c] || 0) + (Number(t.amount) || 0);
    });
    var arr = Object.keys(byCat).map(function (c) { return { c: c, v: byCat[c] }; })
      .sort(function (a, b) { return b.v - a.v; });
    var bars = $("catBars");
    clear(bars);
    $("catTotal").textContent = cur.expense ? "합계 " + won(cur.expense) : "";
    if (!arr.length) {
      bars.appendChild(el("div", "fempty", "이 기간에 지출 기록이 없어요."));
    } else {
      var total = cur.expense || arr.reduce(function (s, x) { return s + x.v; }, 0);
      arr.forEach(function (x) {
        var share = total ? Math.round(x.v / total * 1000) / 10 : 0;
        var row = el("div", "bar-row");
        var top = el("div", "bar-top");
        top.appendChild(el("span", "cn", x.c));
        var cv = el("span", "cv");
        cv.appendChild(el("b", null, won(x.v)));
        cv.appendChild(document.createTextNode("  " + share + "%"));
        top.appendChild(cv);
        row.appendChild(top);
        var bar = el("div", "bar");
        var fill = el("span");
        fill.style.width = Math.max(share, 1.5) + "%";
        bar.appendChild(fill);
        row.appendChild(bar);
        bars.appendChild(row);
      });
    }

    /* 흐름 */
    var units = [];
    if (R.period === "month") {
      var last = p.end.getDate();
      for (var d1 = 1; d1 <= last; d1++) {
        units.push({ label: String(d1), key: p.start.getFullYear() + "-" + p2(p.start.getMonth() + 1) + "-" + p2(d1), ym: null });
      }
    } else {
      for (var k = 0; k < p.unit; k++) {
        var mm = p.start.getMonth() + k;
        var yy = p.start.getFullYear() + Math.floor(mm / 12);
        var mo = ((mm % 12) + 12) % 12 + 1;
        units.push({ label: mo + "월", ym: yy + "-" + p2(mo) });
      }
    }
    units.forEach(function (u) {
      var inc = 0, exp = 0;
      list.forEach(function (t) {
        var d = String(t.date);
        var hit = u.ym ? d.slice(0, 7) === u.ym : d === u.key;
        if (!hit) return;
        var a = Number(t.amount) || 0;
        if (t.kind === "income") inc += a; else exp += a;
      });
      u.inc = inc;
      u.exp = exp;
    });
    var maxv = 0;
    units.forEach(function (u) { maxv = Math.max(maxv, u.inc, u.exp); });

    var flow = $("flow"), labs = $("flowLabs");
    clear(flow);
    clear(labs);
    $("flowTitle").textContent = R.period === "month" ? "일별 흐름" : "월별 흐름";
    if (!maxv) {
      var fe = el("div", "fempty", "이 기간 기록이 없어요.");
      fe.style.width = "100%";
      flow.appendChild(fe);
    } else {
      units.forEach(function (u) {
        var col = el("div", "fcol");
        var up = el("div", "fup");
        var dn = el("div", "fdn");
        up.style.height = (u.inc ? Math.max(2, Math.round(u.inc / maxv * 52)) : 0) + "px";
        dn.style.height = (u.exp ? Math.max(2, Math.round(u.exp / maxv * 52)) : 0) + "px";
        col.appendChild(up);
        col.appendChild(dn);
        col.setAttribute("aria-label", u.label + " 수입 " + fmt(u.inc) + " 지출 " + fmt(u.exp));
        flow.appendChild(col);
      });
      units.forEach(function (u, i) {
        var l = el("div", "flab");
        var show = R.period !== "month" ? true : (i === 0 || (i + 1) % 7 === 0 || i === units.length - 1);
        l.textContent = show ? u.label : "";
        labs.appendChild(l);
      });
    }
    $("flowRange").textContent = (p.start.getMonth() + 1) + "/" + p.start.getDate() + " – " + (p.end.getMonth() + 1) + "/" + p.end.getDate();

    /* CSV */
    var csv = csvFor(startS, endS);
    var tag = R.period === "month" ? (p.start.getFullYear() + "-" + p2(p.start.getMonth() + 1))
      : R.period === "quarter" ? (p.start.getFullYear() + "-Q" + (Math.floor(p.start.getMonth() / 3) + 1))
      : R.period === "half" ? (p.start.getFullYear() + "-H" + (p.start.getMonth() < 6 ? 1 : 2))
      : String(p.start.getFullYear());
    var a = $("csvLink");
    if (csvUrl) { try { URL.revokeObjectURL(csvUrl); } catch (e) {} csvUrl = null; }
    try {
      csvUrl = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      a.href = csvUrl;
    } catch (e) {
      a.removeAttribute("href");
    }
    a.setAttribute("download", "moadude_" + tag + ".csv");
  }

  function csvCell(v) {
    var s = String(v == null ? "" : v);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function csvFor(startS, endS) {
    var rows = liveTx().filter(function (t) {
      var d = String(t.date);
      return d >= startS && d <= endS;
    }).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      var au = String(a.updated_at || ""), bu = String(b.updated_at || "");
      return au < bu ? -1 : au > bu ? 1 : 0;
    });
    var head = ["날짜", "구분", "분류", "결제수단", "고정비", "금액", "메모", "입력자", "입력일시", "수정일시", "id"];
    var lines = [head.map(csvCell).join(",")];
    rows.forEach(function (t) {
      lines.push([
        t.date,
        t.kind === "income" ? "수입" : "지출",
        t.category || "",
        t.payment || "",
        Number(t.is_fixed) === 1 ? "고정" : "",
        Number(t.amount) || 0,
        t.memo || "",
        t.who || "",
        t.created_at || "",
        t.updated_at || "",
        t.id
      ].map(csvCell).join(","));
    });
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  /* ---------------- settings ---------------- */
  function card(title) {
    var c = el("section", "panel setcard");
    if (title) c.appendChild(el("div", "set-t", title));
    return c;
  }
  function kv(k, v, cls) {
    var r = el("div", "kv");
    r.appendChild(el("span", "k", k));
    r.appendChild(el("span", "v" + (cls ? " " + cls : ""), v));
    return r;
  }
  function btn(text, cls) {
    var b = el("button", "btn-s" + (cls ? " " + cls : ""), text);
    b.type = "button";
    return b;
  }

  function renderSettings() {
    var box = $("setBody");
    if (!box) return;
    clear(box);
    var st = window.AkkSync.st;

    /* 1. 가족과 함께 */
    var c1 = card("가족과 함께 쓰기");
    if (window.AkkSync.configured()) {
      c1.appendChild(kv("상태", st.phase === "ok" ? (st.live ? "연결됨 · 실시간" : "연결됨") : st.phase === "syncing" ? "맞추는 중…" : "연결됨 (오프라인)", st.phase === "ok" ? "ok" : ""));
      c1.appendChild(kv("방 번호", window.AkkSync.roomShort() + "…", "mono"));
      if (st.last) c1.appendChild(kv("마지막 동기화", stampMs(st.last)));
      c1.appendChild(kv("보낼 기록", st.pending ? st.pending + "건" : "없음"));
      var r1 = el("div", "set-acts");
      var b1 = btn("지금 동기화");
      b1.addEventListener("click", function () { syncNow(); });
      var b2 = btn("연결 해제", "danger");
      b2.addEventListener("click", function () { confirmDisconnect(); });
      r1.appendChild(b1);
      r1.appendChild(b2);
      c1.appendChild(r1);
      var inv = btn("🔗 가족 초대 링크 공유", "primary wide");
      inv.addEventListener("click", function () { shareInvite(); });
      c1.appendChild(inv);
      c1.appendChild(el("p", "set-note", "초대 링크를 받은 가족은 앱을 열고 누구로 기록할지만 고르면 같은 장부에 실시간으로 함께 기록합니다."));
    } else {
      c1.appendChild(kv("상태", "이 기기에만 저장 중"));
      c1.appendChild(el("p", "set-note", "지금도 모든 기록·결산이 이 폰에서 동작합니다. 부부가 같은 장부를 쓰려면 버튼 한 번으로 가족 방을 만들 수 있어요."));
    }
    var add = btn(window.AkkSync.configured() ? "👨‍👩‍👧 가족 방 관리 · 초대 링크" : "👨‍👩‍👧 가족 방 만들기 (부부 공유)", "primary wide");
    add.addEventListener("click", function () { window.AkkWizard.open(); });
    c1.appendChild(add);
    box.appendChild(c1);

    /* 1-2. 결제문자 자동입력 (갤럭시 MacroDroid) */
    var cs = card("결제문자 자동입력");
    var smsDone = window.AkkSms ? window.AkkSms.isDone() : false;
    if (window.AkkSync.configured()) {
      cs.appendChild(kv("상태", smsDone ? "연결 확인됨" : "설정 전", smsDone ? "ok" : ""));
      var sb = btn(smsDone ? "📱 결제문자 자동입력 설정 · 다시 보기" : "📱 결제문자 자동입력 설정", "primary wide");
      sb.addEventListener("click", function () { window.AkkSms.open(1); });
      cs.appendChild(sb);
      cs.appendChild(el("p", "set-note", "갤럭시에서 카드 결제 문자를 받으면 금액·가맹점을 읽어 이 장부에 자동으로 넣어 줍니다. 3단계로 설정하고, 마지막에 [연결 테스트]로 확인하세요."));
    } else {
      cs.appendChild(kv("상태", "가족 방을 연결하면 쓸 수 있어요"));
      var sb2 = btn("📱 결제문자 자동입력 안내 보기", "wide");
      sb2.addEventListener("click", function () { window.AkkSms.open(1); });
      cs.appendChild(sb2);
      cs.appendChild(el("p", "set-note", "결제문자 자동입력은 가족 방 장부에 기록을 넣는 기능이라, 먼저 가족 방을 만들어야 합니다. 혼자 쓸 때는 그냥 앱에 직접 기록하세요."));
    }
    box.appendChild(cs);

    /* 2. 구성원 */
    var c2 = card("가족 구성원");
    var chips = el("div", "chips");
    S.members.forEach(function (m) {
      var c = el("span", "chip on memchip");
      c.appendChild(document.createTextNode(m));
      if (S.members.length > 1) {
        var x = el("button", "memx", "×");
        x.type = "button";
        x.setAttribute("aria-label", m + " 삭제");
        x.addEventListener("click", function () { removeMember(m); });
        c.appendChild(x);
      }
      chips.appendChild(c);
    });
    c2.appendChild(chips);
    var addRow2 = el("div", "addmem");
    var inp = document.createElement("input");
    inp.type = "text";
    inp.className = "memo";
    inp.maxLength = 12;
    inp.placeholder = "이름 (예: 배우자)";
    inp.id = "memInput";
    var ab = btn("추가", "primary");
    ab.addEventListener("click", function () { addMember(inp.value); });
    inp.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); addMember(inp.value); }
    });
    addRow2.appendChild(inp);
    addRow2.appendChild(ab);
    c2.appendChild(addRow2);
    c2.appendChild(el("p", "set-note", "기록할 때 고르는 이름입니다. 가족 방에 연결하면 이 목록이 가족에게도 전달됩니다."));
    box.appendChild(c2);

    /* 3. 앱 정보 */
    var c3 = card("앱 정보");
    c3.appendChild(kv("버전", APP_VERSION, "mono"));
    c3.appendChild(kv("기록", liveTx().length + "건"));
    c3.appendChild(kv("영구 저장", S.persist === null ? "확인 중…" : S.persist ? "허용됨" : "제한적", S.persist === false ? "bad" : ""));
    c3.appendChild(kv("연결", navigator.onLine ? "온라인" : "오프라인"));
    if (S.swWaiting) {
      var up = btn("새 버전 적용", "primary");
      up.style.marginTop = "10px";
      up.addEventListener("click", applyUpdate);
      c3.appendChild(up);
    }
    box.appendChild(c3);

    /* 4. 설치 안내 */
    var c4 = card("폰에 앱으로 설치");
    c4.appendChild(el("div", "step", "① Android·Chrome: 오른쪽 위 ⋮ → [앱 설치] 또는 [홈 화면에 추가]"));
    c4.appendChild(el("div", "step", "② iPhone·Safari: 공유 버튼 → [홈 화면에 추가]"));
    c4.appendChild(el("div", "step", "③ 설치하면 주소창 없이 열리고, 인터넷이 없어도 기록할 수 있어요."));
    box.appendChild(c4);

    /* 5. 기기 데이터 */
    var c5 = card("이 기기의 기록");
    var wb = btn("이 폰의 기록 모두 지우기", "danger wide");
    wb.addEventListener("click", function () { confirmWipe(); });
    c5.appendChild(wb);
    c5.appendChild(el("p", "set-note", window.AkkSync.configured()
      ? "이 폰에서만 지웁니다. 가족 방에 이미 올린 기록은 남아 있어, 다음 동기화 때 다시 내려옵니다."
      : "이 폰에 저장된 기록이 모두 사라집니다. 되돌릴 수 없어요."));
    box.appendChild(c5);
  }

  function addMember(name) {
    var n = String(name || "").trim().slice(0, 12);
    if (!n) { toast("이름을 입력해 주세요"); return; }
    if (S.members.indexOf(n) >= 0) { toast("이미 있는 이름이에요"); return; }
    S.members.push(n);
    window.AkkDB.setMeta("members", S.members).catch(function () {});
    if (!S.who) S.who = n;
    renderSettings();
    renderRecord();
    toast(n + " 님을 추가했어요");
  }
  function removeMember(name) {
    if (S.members.length <= 1) return;
    S.members = S.members.filter(function (m) { return m !== name; });
    if (S.who === name) S.who = S.members[0];
    window.AkkDB.setMeta("members", S.members).catch(function () {});
    window.AkkDB.setMeta("who", S.who).catch(function () {});
    renderSettings();
    renderRecord();
  }

  function confirmDisconnect() {
    var w = $("askWrap");
    var body = $("askBody");
    clear(body);
    body.appendChild(el("div", "sh-title", "가족 방 연결을 해제할까요?"));
    body.appendChild(el("p", "set-note", "이 폰의 기록은 그대로 남고, 앞으로 가족 방과 주고받지 않습니다. 다시 연결하려면 받았던 초대 링크를 한 번 더 열어 주세요."));
    var row = el("div", "sh-acts");
    var no = btn("취소");
    no.addEventListener("click", closeAsk);
    var yes = btn("연결 해제", "danger solid");
    yes.addEventListener("click", function () {
      window.AkkSync.clear().then(function () {
        closeAsk();
        refresh();
        toast("연결을 해제했어요");
      });
    });
    row.appendChild(no);
    row.appendChild(yes);
    body.appendChild(row);
    openAsk();
  }
  function confirmWipe() {
    var w = $("askWrap");
    var body = $("askBody");
    clear(body);
    body.appendChild(el("div", "sh-title", "이 폰의 기록을 모두 지울까요?"));
    body.appendChild(el("p", "set-note", "되돌릴 수 없습니다."));
    var row = el("div", "sh-acts");
    var no = btn("취소");
    no.addEventListener("click", closeAsk);
    var yes = btn("모두 지우기", "danger solid");
    yes.addEventListener("click", function () {
      window.AkkDB.wipe().then(function () {
        return window.AkkSync.refreshPending();
      }).then(function () {
        closeAsk();
        return loadTxs();
      }).then(function () {
        refresh();
        toast("이 폰의 기록을 지웠어요");
      });
    });
    row.appendChild(no);
    row.appendChild(yes);
    body.appendChild(row);
    openAsk();
  }
  function openAsk() {
    var w = $("askWrap");
    w.hidden = false;
    requestAnimationFrame(function () { w.classList.add("on"); });
  }
  function closeAsk() {
    var w = $("askWrap");
    w.classList.remove("on");
    setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 240);
  }

  /* ---------------- invite link ---------------- */
  function inviteLink() {
    var rid = window.AkkSync.roomId();
    if (!rid) return "";
    var base = location.origin + location.pathname;
    return base + "#room=" + rid;
  }

  function shareInvite() {
    var link = inviteLink();
    if (!link) { toast("먼저 가족 방을 만들어 주세요"); return; }
    function copyFallback() {
      copyText(link).then(function (ok) {
        toast(ok ? "초대 링크를 복사했어요 · 가족에게 붙여넣어 보내세요" : link);
      });
    }
    if (navigator.share) {
      navigator.share({ title: "MoaDude 가족 장부", text: "우리 집 가계부에 함께 기록해요.", url: link })
        .catch(function (e) {
          if (e && e.name === "AbortError") return;   /* 사용자가 공유를 닫음 */
          copyFallback();
        });
      return;
    }
    copyFallback();
  }

  /* ---------------- join (#room=…) ---------------- */
  function handleRoom() {
    var hash = location.hash || "";
    var m = /[#&]room=([A-Za-z0-9]+)/.exec(hash);
    if (!m) {
      if (/[#&]connect=/.test(hash)) {
        try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
        toast("예전 초대 링크예요 · 새 초대 링크(#room=…)를 받아 주세요");
      }
      return Promise.resolve(false);
    }
    var rid = m[1];
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
    if (!window.AkkSync.roomValid(rid)) { toast("초대 링크가 올바르지 않아요"); return Promise.resolve(false); }
    return window.AkkSync.save(rid).then(function () {
      return window.AkkSync.roomMeta().catch(function () { return {}; });
    }).then(function (meta) {
      var members = (Array.isArray(meta.members) ? meta.members : [])
        .map(function (x) { return String(x || "").trim(); })
        .filter(function (x) { return x && x.length <= 12; })
        .slice(0, 8);
      if (!members.length) members = (S.members && S.members.length) ? S.members.slice(0, 8) : ["나"];
      S.members = members;
      return window.AkkDB.setMeta("members", members);
    }).then(function () {
      showJoin(S.members);
      return true;
    }).catch(function (e) {
      toast((e && e.message) ? e.message : "초대 링크로 연결하지 못했어요");
      return false;
    });
  }

  function showJoin(members) {
    var body = $("joinBody");
    clear(body);
    body.appendChild(el("div", "sh-kick", "함께 쓰는 장부"));
    body.appendChild(el("div", "sh-title", "함께 쓰는 장부에 연결됐어요"));
    body.appendChild(el("p", "set-note", "이제 이 폰과 배우자 폰의 기록이 실시간으로 오갑니다. 누구로 기록할까요?"));
    var chips = el("div", "chips");
    members.forEach(function (m) {
      var b = el("button", "chip", m);
      b.type = "button";
      b.addEventListener("click", function () { finishJoin(m, members); });
      chips.appendChild(b);
    });
    body.appendChild(chips);

    var other = el("div", "addmem");
    var inp = document.createElement("input");
    inp.type = "text";
    inp.className = "memo";
    inp.maxLength = 12;
    inp.placeholder = "다른 이름으로 기록 (예: 아들)";
    var go = btn("이 이름으로", "primary");
    go.addEventListener("click", function () {
      var n = String(inp.value || "").trim().slice(0, 12);
      if (!n) { toast("이름을 입력해 주세요"); return; }
      finishJoin(n, members.concat(members.indexOf(n) >= 0 ? [] : [n]));
    });
    other.appendChild(inp);
    other.appendChild(go);
    body.appendChild(other);

    var w = $("joinWrap");
    w.hidden = false;
    requestAnimationFrame(function () { w.classList.add("on"); });
  }

  function finishJoin(name, members) {
    S.who = name;
    S.members = members;
    Promise.all([
      window.AkkDB.setMeta("who", name),
      window.AkkDB.setMeta("members", members)
    ]).then(function () {
      var w = $("joinWrap");
      w.classList.remove("on");
      setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 240);
      return loadTxs();
    }).then(function () {
      window.AkkSync.joinName(name);
      renderRecord();
      refresh();
      toast(name + "(으)로 합류했어요");
      syncNow({ quiet: true });
    });
  }

  /* ---------------- navigation ---------------- */
  function setTab(name) {
    S.tab = name;
    ["record", "list", "report", "settings"].forEach(function (n) {
      var sec = $("tab-" + n);
      if (sec) sec.classList.toggle("on", n === name);
    });
    var btns = document.querySelectorAll(".tabbtn");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-tab") === name;
      btns[i].classList.toggle("on", on);
      btns[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    if (name === "list") renderList();
    if (name === "report") renderReport();
    if (name === "settings") renderSettings();
    if (name === "list" || name === "report") {
      if (window.AkkSync.configured()) {
        window.AkkSync.maybeSync(20000).then(function () { return loadTxs(); }).then(refresh);
      }
    }
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  /* ---------------- service worker ---------------- */
  function applyUpdate() {
    if (!S.swReg || !S.swReg.waiting) { location.reload(); return; }
    S.swReg.waiting.postMessage({ type: "SKIP_WAITING" });
    setTimeout(function () { location.reload(); }, 400);
  }

  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    var start = function () {
      navigator.serviceWorker.register("./sw.js").then(function (reg) {
        S.swReg = reg;
        if (reg.waiting) { S.swWaiting = true; if (S.tab === "settings") renderSettings(); }
        reg.addEventListener("updatefound", function () {
          var nw = reg.installing;
          if (!nw) return;
          nw.addEventListener("statechange", function () {
            if (nw.state === "installed" && navigator.serviceWorker.controller) {
              S.swWaiting = true;
              if (S.tab === "settings") renderSettings();
            }
          });
        });
      }).catch(function (e) { console.warn("service worker 등록 실패", e); });
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start);
  }

  function requestPersist() {
    if (!navigator.storage || !navigator.storage.persist) { S.persist = false; return; }
    navigator.storage.persisted().then(function (already) {
      if (already) { S.persist = true; return null; }
      return navigator.storage.persist().then(function (ok) { S.persist = !!ok; });
    }).catch(function () { S.persist = false; });
  }

  /* ---------------- wiring ---------------- */
  (function buildKeypad() {
    var kp = $("keypad");
    KEYS.forEach(function (k) {
      var b = el("button", "key" + (k === "⌫" ? " del" : ""), k);
      b.type = "button";
      b.setAttribute("aria-label", k === "⌫" ? "한 자리 지우기" : k + " 입력");
      b.addEventListener("click", function () { press(k); });
      kp.appendChild(b);
    });
  })();

  (function cloneMark() {
    var src = document.querySelector(".brand .mark");
    var slot = $("emptyMark");
    if (src && slot) {
      var c = src.cloneNode(true);
      c.classList.add("big");
      slot.appendChild(c);
    }
  })();

  function wire() {
    $("kindSeg").querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () {
        S.kind = b.getAttribute("data-kind");
        if (S.kind === "income") S.fixed = false;
        S.dup = false;
        renderRecord();
      });
    });

    $("dateInput").addEventListener("change", function () {
      var v = this.value;
      if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
        S.date = v;
        S.dup = false;
        renderRecord();
      }
    });
    $("qToday").addEventListener("click", function () { S.date = todayStr(); S.dup = false; renderRecord(); });
    $("qYest").addEventListener("click", function () {
      var d = new Date(); d.setDate(d.getDate() - 1);
      S.date = ymd(d); S.dup = false; renderRecord();
    });

    $("memoInput").addEventListener("input", function () { S.memo = this.value; });
    $("memoInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); savePress(); }
    });

    $("fixedTgl").addEventListener("change", function () {
      S.fixed = this.checked;
      S.dup = false;
      renderAmount();
    });

    $("dupCancel").addEventListener("click", function () { S.dup = false; renderAmount(); });
    $("dupGo").addEventListener("click", function () { commit(); });
    $("saveBtn").addEventListener("click", savePress);

    $("sheetBg").addEventListener("click", closeSheet);
    $("askBg").addEventListener("click", closeAsk);
    $("joinBg").addEventListener("click", function () {
      /* 합류 모달은 이름을 골라야 닫히지만, 바깥을 눌러도 그냥 닫히게 둔다 */
      var w = $("joinWrap");
      w.classList.remove("on");
      setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 240);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (!$("sheetWrap").hidden) closeSheet();
      else if (!$("askWrap").hidden) closeAsk();
    });

    document.querySelectorAll(".tabbtn").forEach(function (b) {
      b.addEventListener("click", function () { setTab(b.getAttribute("data-tab")); });
    });
    $("emptyGo").addEventListener("click", function () { setTab("record"); });

    $("perSeg").querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () {
        R.period = b.getAttribute("data-p");
        renderReport();
      });
    });
    $("repPrev").addEventListener("click", function () {
      var p = periodInfo(R.period, R.y, R.m);
      R.y = p.prev.y; R.m = p.prev.m;
      renderReport();
    });
    $("repNext").addEventListener("click", function () {
      var p = periodInfo(R.period, R.y, R.m);
      R.y = p.next.y; R.m = p.next.m;
      renderReport();
    });
    $("csvLink").addEventListener("click", function (e) {
      if (!this.getAttribute("href")) { e.preventDefault(); toast("내보낼 수 없어요"); }
    });

    $("syncPill").addEventListener("click", function () {
      if (!window.AkkSync.configured()) { setTab("settings"); return; }
      syncNow();
    });
    $("syncRefresh").addEventListener("click", function () { syncNow(); });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      if (!window.AkkSync.configured()) return;
      window.AkkSync.maybeSync(15000).then(function () { return loadTxs(); }).then(function () {
        refresh();
      });
    });
  }

  /* ---------------- boot ---------------- */
  function boot() {
    $("dateInput").value = S.date;
    renderRecord();
    wire();
    requestPersist();

    window.AkkSync.on(function () { renderSync(); });
    window.AkkSync.onData(function () {
      loadTxs().then(function () { refresh(); }).catch(function () {});
    });

    window.AkkDB.open().then(function () {
      return window.AkkSync.load();
    }).then(function () {
      return Promise.all([
        window.AkkDB.getMeta("members", ["나"]),
        window.AkkDB.getMeta("who", null)
      ]);
    }).then(function (res) {
      var members = Array.isArray(res[0]) && res[0].length ? res[0].slice(0, 8) : ["나"];
      if (members.indexOf("나") < 0 && members.length === 0) members = ["나"];
      S.members = members;
      S.who = (res[1] && members.indexOf(res[1]) >= 0) ? res[1] : members[0];
      return loadTxs();
    }).then(function () {
      renderRecord();
      renderSync();
      refresh();
      registerSW();
      if (window.AkkSms) window.AkkSms.loadState().then(function () { if (S.tab === "settings") renderSettings(); });
      return handleRoom();
    }).then(function (joined) {
      renderRecord();
      refresh();
      if (!joined && window.AkkSync.configured()) {
        window.AkkSync.maybeSync(0).then(function () { return loadTxs(); }).then(refresh);
      }
    }).catch(function (e) {
      console.error(e);
      toast("앱을 시작하지 못했어요 · " + (e && e.message ? e.message : e));
    });
  }

  window.AkkApp = {
    APP_VERSION: APP_VERSION,
    S: S,
    syncNow: syncNow,
    renderSettings: renderSettings,
    renderRecord: renderRecord,
    refresh: refresh,
    loadTxs: loadTxs,
    toast: toast,
    copyText: copyText,
    inviteLink: inviteLink,
    shareInvite: shareInvite,
    b64url: b64url
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
