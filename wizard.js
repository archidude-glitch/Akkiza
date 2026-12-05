/* MoaDude · [가족 추가 (구글 시트 연동)] 단계별 마법사
 *
 * Step 1  빈 장부 시트 사본 만들기        (템플릿 사본 링크)
 * Step 2  Apps Script 코드 복사 & 배포    (이 가구 전용 토큰을 넣어 준다)
 * Step 3  웹 앱 URL 연결 & 배우자 초대    (연결 테스트 → 초대 링크)
 * Step 4  (선택) 갤럭시 카드 문자 자동입력 (MacroDroid)
 */
(function () {
  "use strict";

  /* app.js 보다 먼저 불러오므로 TEMPLATE_ID 는 쓸 때 읽는다. */
  function templateCopy() {
    var id = (window.AkkApp && window.AkkApp.TEMPLATE_ID) || "";
    return "https://docs.google.com/spreadsheets/d/" + id + "/copy";
  }

  var W = {
    open: false,
    step: 1,
    token: "",
    url: "",
    testing: false,
    connected: false,
    status: "",
    statusOk: false,
    copiedCode: false,
    tokenBusy: false
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }

  /* ---------------- 토큰 ---------------- */
  function makeToken() {
    var chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    var out = "akkz_";
    var buf = new Uint8Array(24);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(buf);
    else for (var i = 0; i < 24; i++) buf[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < 24; j++) out += chars.charAt(buf[j] % chars.length);
    return out;
  }

  function ensureToken() {
    if (W.token) return Promise.resolve(W.token);
    return window.AkkDB.getMeta("wizard_token", "").then(function (t) {
      var tok = String(t || "");
      if (!tok || tok.length < 16) tok = makeToken();
      W.token = tok;
      return window.AkkDB.setMeta("wizard_token", tok).then(function () { return tok; });
    });
  }

  /* ---------------- 코드 ---------------- */
  function scriptCode() {
    return fetch("./apps_script.gs", { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      })
      .then(function (txt) { return txt.split("__AKKIZA_TOKEN__").join(W.token); })
      .catch(function () {
        throw new Error("코드 파일을 불러오지 못했어요. 인터넷에 연결한 뒤 다시 눌러 주세요.");
      });
  }

  function copyCode(btn) {
    if (W.tokenBusy) return;
    W.tokenBusy = true;
    btn.disabled = true;
    btn.textContent = "코드 준비 중…";
    ensureToken().then(scriptCode).then(function (code) {
      return window.AkkApp.copyText(code);
    }).then(function (ok) {
      W.copiedCode = !!ok;
      btn.disabled = false;
      btn.textContent = ok ? "코드 복사 완료 ✓ (다시 복사)" : "코드 전체 복사 📋";
      window.AkkApp.toast(ok ? "코드를 복사했어요 · Apps Script 에 붙여넣으세요" : "복사하지 못했어요 · 길게 눌러 직접 복사해 주세요");
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = "코드 전체 복사 📋";
      window.AkkApp.toast(e.message || "복사하지 못했어요");
    }).then(function () { W.tokenBusy = false; });
  }

  /* ---------------- 동기화 설정 ---------------- */
  function currentConfig() {
    var st = window.AkkSync.st;
    return { url: st.cfg.url || "", token: st.cfg.token || "" };
  }

  function testAndSave() {
    var input = $("wizUrl");
    var url = String(input ? input.value : "").trim();
    var box = $("wizStatus");

    function say(msg, ok) {
      W.status = msg; W.statusOk = !!ok;
      if (box) { box.textContent = msg; box.className = "wiz-status " + (ok ? "ok" : "bad"); }
    }

    if (!window.AkkSync.urlValid(url)) {
      say("…/exec 로 끝나는 웹 앱 URL 을 붙여넣어 주세요.", false);
      return;
    }
    if (!W.token) {
      say("토큰을 준비하지 못했어요. 이전 단계로 돌아가 [코드 전체 복사]를 먼저 눌러 주세요.", false);
      return;
    }
    W.testing = true;
    say("연결을 확인하는 중…", true);

    window.AkkSync.ping({ url: url, token: W.token }).then(function (d) {
      return window.AkkSync.save(url, W.token).then(function () {
        W.url = url;
        W.connected = true;
        var rows = (d && typeof d.rows === "number") ? d.rows : 0;
        say("연결됐어요 · 시트에 " + rows + "건이 있습니다.", true);
        return window.AkkApp.loadTxs();
      });
    }).then(function () {
      W.testing = false;
      render();
      window.AkkApp.toast("가족 장부와 연결됐어요");
      window.AkkApp.syncNow();
    }).catch(function (e) {
      W.testing = false;
      W.connected = false;
      say(String((e && e.message) || e), false);
    });
  }

  /* ---------------- MacroDroid ---------------- */
  function smsBody() {
    var who = (window.AkkApp.S.who || (window.AkkApp.S.members[0] || "나"));
    return JSON.stringify({ token: W.token, action: "sms", who: who, text: "[sms_message]" });
  }

  /* ---------------- 화면 ---------------- */
  function open(step) {
    ensureToken().then(function () {
      var cfg = currentConfig();
      W.url = cfg.url || W.url;
      W.connected = !!cfg.url;
      W.step = step || 1;
      W.open = true;
      render();
      var w = $("wizWrap");
      w.hidden = false;
      requestAnimationFrame(function () { w.classList.add("on"); });
    });
  }

  function close() {
    W.open = false;
    var w = $("wizWrap");
    w.classList.remove("on");
    setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 240);
    if (window.AkkApp) {
      window.AkkApp.renderSettings();
      window.AkkApp.refresh();
    }
  }

  function go(step) {
    W.step = Math.max(1, Math.min(4, step));
    render();
    var sc = $("wizScroll");
    if (sc) sc.scrollTop = 0;
  }

  function header(body) {
    var h = el("div", "wiz-head");
    h.appendChild(el("div", "wiz-kick", "가족 추가 · " + W.step + "/4"));
    var titles = ["빈 장부 시트 만들기", "Apps Script 코드 복사 & 배포", "웹 앱 URL 연결 & 초대", "카드 문자 자동입력 (선택)"];
    h.appendChild(el("div", "wiz-title", titles[W.step - 1]));
    var dots = el("div", "wiz-dots");
    for (var i = 1; i <= 4; i++) dots.appendChild(el("span", "wdot" + (i === W.step ? " on" : "") + (i < W.step ? " done" : "")));
    h.appendChild(dots);
    body.appendChild(h);
  }

  function step1(body) {
    var p = el("p", "wiz-p", "아래 버튼을 누르면 「MoaDude 장부 템플릿」의 사본이 내 구글 드라이브에 만들어집니다. 원본은 바뀌지 않아요.");
    body.appendChild(p);

    var a = el("a", "wiz-main");
    a.href = templateCopy();
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "구글 시트 사본 만들기 ↗";
    body.appendChild(a);

    body.appendChild(el("p", "wiz-note", "사본이 열리면 주소창의 /d/ 와 /edit 사이 긴 ID 가 자동으로 만들어진 우리 집 장부입니다. 다음 단계에서 그 시트에 스크립트를 넣습니다."));

    var skip = el("button", "btn-s wide", "이미 시트가 있어요 (건너뛰기)");
    skip.type = "button";
    skip.addEventListener("click", function () { go(2); });
    body.appendChild(skip);
  }

  function step2(body) {
    body.appendChild(el("p", "wiz-p", "아래 코드에는 이 가구만의 비밀 토큰이 이미 들어 있습니다. 그대로 복사해서 붙여넣으면 됩니다."));

    var tok = el("div", "wiz-token");
    tok.appendChild(el("span", "wiz-token-k", "이 가구 토큰"));
    tok.appendChild(el("code", "wiz-token-v", W.token || "…"));
    body.appendChild(tok);

    var copy = el("button", "wiz-main", W.copiedCode ? "코드 복사 완료 ✓ (다시 복사)" : "코드 전체 복사 📋");
    copy.type = "button";
    copy.addEventListener("click", function () { copyCode(copy); });
    body.appendChild(copy);

    var steps = el("ol", "wiz-steps");
    [
      "사본 시트를 열고 위쪽 메뉴에서 [확장 프로그램] → [Apps Script]",
      "편집기의 기본 코드를 모두 지우고, 복사한 코드를 붙여넣고 저장(💾)",
      "[배포] → [새 배포] → 유형 [웹 앱] · 실행 계정 [나] · 액세스 권한 [모든 사용자] → [배포]",
      "권한 승인 후 나오는 웹 앱 URL(…/exec)을 복사해 다음 단계에 붙여넣기"
    ].forEach(function (t) { steps.appendChild(el("li", null, t)); });
    body.appendChild(steps);

    var tip = el("div", "wiz-tip");
    tip.appendChild(el("b", null, "휴대폰 팁 · "));
    tip.appendChild(document.createTextNode("Chrome 앱스크립트 화면이 좁으면 오른쪽 위 ⋮ → [데스크톱 사이트]로 바꾸면 편합니다."));
    body.appendChild(tip);
  }

  function step3(body) {
    body.appendChild(el("p", "wiz-p", "배포하면서 나온 웹 앱 URL 을 붙여넣고 연결을 확인하세요."));

    var inp = document.createElement("input");
    inp.type = "url";
    inp.className = "memo";
    inp.id = "wizUrl";
    inp.placeholder = "https://script.google.com/macros/s/…/exec";
    inp.value = W.url || "";
    inp.autocomplete = "off";
    inp.spellcheck = false;
    inp.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); testAndSave(); }
    });
    body.appendChild(inp);

    var test = el("button", "btn-s primary wide", W.testing ? "확인 중…" : (W.connected ? "다시 연결 테스트" : "연결 테스트 & 저장"));
    test.type = "button";
    test.addEventListener("click", testAndSave);
    body.appendChild(test);

    var st = el("div", "wiz-status " + (W.status ? (W.statusOk ? "ok" : "bad") : ""), W.status || "");
    st.id = "wizStatus";
    body.appendChild(st);

    if (W.connected) {
      var box = el("div", "wiz-invite");
      box.appendChild(el("div", "wiz-invite-t", "배우자·가족 초대"));
      box.appendChild(el("p", "wiz-note", "아래 링크를 받은 가족은 앱을 열고 누구로 기록할지만 고르면 같은 장부에 합류합니다."));
      var link = window.AkkApp.inviteLink();
      var code = el("div", "wiz-link");
      code.textContent = link;
      box.appendChild(code);
      var share = el("button", "wiz-main", "배우자/가족에게 초대 링크 공유하기 🔗");
      share.type = "button";
      share.addEventListener("click", function () { window.AkkApp.shareInvite(); });
      box.appendChild(share);
      var copyLink = el("button", "btn-s wide", "링크 복사");
      copyLink.type = "button";
      copyLink.addEventListener("click", function () {
        window.AkkApp.copyText(link).then(function (ok) {
          window.AkkApp.toast(ok ? "초대 링크를 복사했어요" : "복사하지 못했어요");
        });
      });
      box.appendChild(copyLink);
      body.appendChild(box);
    }
  }

  function step4(body) {
    var d = document.createElement("details");
    d.className = "wiz-acc";
    d.open = true;
    var s = document.createElement("summary");
    s.textContent = "MacroDroid 에 넣을 값";
    d.appendChild(s);

    var inner = el("div", "wiz-acc-in");
    inner.appendChild(el("p", "wiz-note", "카드 승인 문자를 받으면 자동으로 이 장부에 지출이 한 줄 추가됩니다. 카드사를 바꾸거나 문자를 안 쓰면 건너뛰세요."));

    var cfg = currentConfig();
    var hook = el("div", "wiz-field");
    hook.appendChild(el("label", "wiz-lbl", "① 웹훅 URL (매크로 → HTTP POST)"));
    var hu = el("div", "wiz-link small", cfg.url || W.url || "(3단계에서 연결하면 채워집니다)");
    hook.appendChild(hu);
    inner.appendChild(hook);

    var bodyWrap = el("div", "wiz-field");
    bodyWrap.appendChild(el("label", "wiz-lbl", "② JSON 본문 (Content-Type: text/plain)"));
    var pre = el("div", "wiz-link small mono");
    pre.textContent = W.token ? smsBody() : "{\"token\":\"…\",\"action\":\"sms\",\"who\":\"나\",\"text\":\"[sms_message]\"}";
    bodyWrap.appendChild(pre);
    var cb = el("button", "btn-s", "본문 복사 📋");
    cb.type = "button";
    cb.addEventListener("click", function () {
      window.AkkApp.copyText(pre.textContent).then(function (ok) {
        window.AkkApp.toast(ok ? "JSON 본문을 복사했어요" : "복사하지 못했어요");
      });
    });
    bodyWrap.appendChild(cb);
    inner.appendChild(bodyWrap);

    var ol = el("ol", "wiz-steps");
    [
      "MacroDroid → 매크로 추가 → 트리거: [SMS 수신] (보낸 사람에 카드사 번호 추가)",
      "동작: [HTTP 요청] → POST → 위 URL, 본문 유형 text/plain, 본문에 위 JSON ([sms_message] 는 매크로 변수로 바꿔 주세요)",
      "저장 후 카드 승인 문자를 한 번 받아 시트에 행이 생기는지 확인"
    ].forEach(function (t) { ol.appendChild(el("li", null, t)); });
    inner.appendChild(ol);

    inner.appendChild(el("p", "wiz-note", "이 앱은 카드 문자를 직접 읽지 않습니다. 문자는 MacroDroid 가 보내고, 앱은 결과만 시트에서 받아 옵니다."));
    d.appendChild(inner);
    body.appendChild(d);
  }

  function render() {
    var body = $("wizBody");
    if (!body) return;
    clear(body);
    header(body);
    var scroll = el("div", "wiz-scroll");
    scroll.id = "wizScroll";
    if (W.step === 1) step1(scroll);
    else if (W.step === 2) step2(scroll);
    else if (W.step === 3) step3(scroll);
    else step4(scroll);
    body.appendChild(scroll);

    var foot = el("div", "wiz-foot");
    var back = el("button", "btn-s", W.step === 1 ? "닫기" : "← 이전");
    back.type = "button";
    back.addEventListener("click", function () {
      if (W.step === 1) close();
      else go(W.step - 1);
    });
    foot.appendChild(back);

    if (W.step < 4) {
      var next = el("button", "btn-s primary", "다음 →");
      next.type = "button";
      if (W.step === 3 && !W.connected) {
        next.textContent = "나중에 연결할게요";
      }
      next.addEventListener("click", function () { go(W.step + 1); });
      foot.appendChild(next);
    } else {
      var done = el("button", "btn-s primary", "완료");
      done.type = "button";
      done.addEventListener("click", close);
      foot.appendChild(done);
    }
    body.appendChild(foot);
  }

  window.AkkWizard = { open: open, close: close, go: go, state: W, render: render };
})();
