/* MoaDude · 결제문자 자동입력 설정 마법사 (갤럭시 MacroDroid)
 *
 * 카드 결제 문자(SMS)를 MacroDroid 가 받아서 이 앱의 가족 방 장부에 자동으로 넣습니다.
 * 설정은 3단계:
 *   1) MacroDroid 설치 (무료)
 *   2) 카드 문자 감지 규칙 만들기 (문자 수신 → HTTP 요청)
 *   3) 주소·내 방 코드 붙여넣기 + 연결 테스트
 *
 * 웹훅 주소는 앱에 들어 있지 않습니다. 쓰는 사람이 자기 Google 계정에 배포한
 * Apps Script 웹 앱 주소를 3단계에서 직접 넣고, 그 값은 이 기기에만 저장됩니다.
 */
(function (global) {
  "use strict";

  /* 카드문자 웹훅 주소 — 앱에는 기본값을 넣지 않는다.
     쓰는 사람이 자기 Apps Script 웹 앱 주소를 3단계에서 넣고, 그 값은 이 기기(IndexedDB)에만 남는다. */
  var WEBHOOK = "";
  var WEBHOOK_KEY = "sms_webhook";
  var PLAY_URL = "https://play.google.com/store/apps/details?id=com.arlosoft.macrodroid";
  var DONE_KEY = "sms_setup_done";
  var SAMPLE = "[Web발신]삼성카드 승인 테스트 12/05 15:00 예시가맹점 4,200원 일시불";

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function btn(text, cls) {
    var b = el("button", "btn-s" + (cls ? " " + cls : ""), text);
    b.type = "button";
    return b;
  }
  function app() { return global.AkkApp || {}; }
  function toast(msg) { if (app().toast) app().toast(msg); }

  var step = 1;
  var done = false;
  var testing = false;

  function roomId() { return global.AkkSync ? global.AkkSync.roomId() : ""; }
  function who() {
    var st = app().S || {};
    var w = String(st.who || "").trim();
    if (!w && st.members && st.members.length) w = String(st.members[0] || "").trim();
    return w || "나";
  }

  function bodyText() {
    return '{"room":"' + roomId() + '","who":"' + who() + '","text":"[sms_message]"}';
  }

  function loadState() {
    if (!global.AkkDB) return Promise.resolve();
    return Promise.all([
      global.AkkDB.getMeta(DONE_KEY, false),
      global.AkkDB.getMeta(WEBHOOK_KEY, "")
    ]).then(function (res) {
      var v = res[0];
      done = v === true || v === "1" || v === 1;
      WEBHOOK = String(res[1] || "").trim();
    }).catch(function () {});
  }

  function setWebhook(url) {
    WEBHOOK = String(url || "").trim();
    if (global.AkkDB) return global.AkkDB.setMeta(WEBHOOK_KEY, WEBHOOK).catch(function () {});
    return Promise.resolve();
  }

  function markDone() {
    done = true;
    if (global.AkkDB) global.AkkDB.setMeta(DONE_KEY, true).catch(function () {});
  }

  function open(startStep) {
    if (!$("smsWrap")) return;
    step = startStep || 1;
    loadState().then(function () {
      render();
      var w = $("smsWrap");
      w.hidden = false;
      requestAnimationFrame(function () { w.classList.add("on"); });
    });
  }

  function close() {
    var w = $("smsWrap");
    if (!w) return;
    w.classList.remove("on");
    setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 220);
  }

  function go(n) {
    step = Math.max(1, Math.min(3, n));
    render();
    var sc = $("smsScroll");
    if (sc) sc.scrollTop = 0;
  }

  function render() {
    var body = $("smsBody");
    if (!body) return;
    clear(body);

    var head = el("div", "wiz-head");
    var kick = el("div", "wiz-kick", "자동 입력 · 갤럭시 MacroDroid");
    var title = el("div", "wiz-title", "결제문자 자동입력 설정");
    head.appendChild(kick);
    head.appendChild(title);

    var dots = el("div", "sms-dots");
    for (var i = 1; i <= 3; i++) {
      var d = el("div", "sms-dot" + (i < step || (done && i === step) ? " past" : "") + (i === step ? " now" : ""));
      d.appendChild(el("span", "sms-dot-n", done && i <= step ? "✓" : String(i)));
      d.appendChild(el("span", "sms-dot-t", ["설치", "규칙", "연결"][i - 1]));
      dots.appendChild(d);
      if (i < 3) dots.appendChild(el("div", "sms-dot-line" + (i < step ? " past" : "")));
    }
    head.appendChild(dots);
    body.appendChild(head);

    var scroll = el("div", "wiz-scroll");
    scroll.id = "smsScroll";
    body.appendChild(scroll);

    if (!roomId()) renderNeedRoom(scroll);
    else if (step === 1) renderStep1(scroll);
    else if (step === 2) renderStep2(scroll);
    else renderStep3(scroll);

    var foot = el("div", "wiz-foot");
    if (step > 1 && roomId()) {
      var prev = btn("이전");
      prev.addEventListener("click", function () { go(step - 1); });
      foot.appendChild(prev);
    }
    var c = btn("닫기");
    c.addEventListener("click", close);
    foot.appendChild(c);
    body.appendChild(foot);
  }

  /* ── 가족 방이 아직 없을 때 ── */
  function renderNeedRoom(scroll) {
    scroll.appendChild(el("p", "wiz-p",
      "결제문자 자동입력은 ‘가족 방’에 기록을 넣는 기능이에요. 먼저 가족 방을 연결하면 이 마법사가 열립니다."));
    var box = el("div", "wiz-tip");
    box.textContent = "혼자 쓰실 때는 그냥 앱에 직접 기록하면 됩니다. 부부·가족이 같은 장부를 쓰고, 카드 문자도 자동으로 모으고 싶을 때 설정하세요.";
    scroll.appendChild(box);

    var b = btn("👨‍👩‍👧 가족 방 만들기 · 관리", "primary wide");
    b.addEventListener("click", function () {
      close();
      if (global.AkkWizard) global.AkkWizard.open();
    });
    scroll.appendChild(b);
  }

  /* ── 1단계: MacroDroid 설치 ── */
  function renderStep1(scroll) {
    var card = el("section", "sms-step");
    card.appendChild(el("div", "sms-step-h", "1 · MacroDroid 설치 (무료)"));
    card.appendChild(el("p", "wiz-p",
      "갤럭시에서 카드 결제 문자를 가로채 이 장부로 넘겨주는 무료 앱이에요. 광고가 있지만 설정은 한 번만 하면 됩니다."));

    var a = document.createElement("a");
    a.className = "wiz-main sms-play";
    a.href = PLAY_URL;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "▶ Google Play에서 MacroDroid 설치";
    card.appendChild(a);

    card.appendChild(el("div", "step", "① 설치 후 MacroDroid를 엽니다."));
    card.appendChild(el("div", "step", "② 처음 뜨는 안내에서 문자(SMS)·알림 접근을 [허용]해 주세요."));
    card.appendChild(el("div", "step", "③ 삼성폰이면 [배터리 사용 제한 없음]도 함께 켜 두면 문자가 늦게 오지 않아요."));
    scroll.appendChild(card);

    scroll.appendChild(el("p", "wiz-note",
      "이 앱은 문자 내용을 읽어 금액·가맹점만 뽑아 장부에 넣습니다. 다른 곳으로 보내지 않고, 결제가 아닌 문자(광고·인증번호)는 그냥 건너뜁니다."));

    var next = btn("설치했어요 · 2단계로", "primary wide");
    next.addEventListener("click", function () { go(2); });
    scroll.appendChild(next);
  }

  /* ── 2단계: 규칙 만들기 ── */
  function renderStep2(scroll) {
    var card = el("section", "sms-step");
    card.appendChild(el("div", "sms-step-h", "2 · 카드 문자 감지 규칙 만들기"));
    card.appendChild(el("p", "wiz-p", "MacroDroid에서 매크로(규칙) 하나를 만듭니다. 3분이면 끝나요."));

    var ol = el("ol", "wiz-steps");
    ol.appendChild(el("li", null, "MacroDroid 아래쪽 [+ 매크로 추가]를 누릅니다."));
    ol.appendChild(el("li", null, "트리거 → [문자(SMS) 수신] 을 고릅니다. 보낸 사람은 ‘모든 번호’ 그대로 두세요(카드사만 골라도 됩니다)."));
    ol.appendChild(el("li", null, "동작 → [웹 요청(HTTP 요청)] 을 고릅니다."));
    ol.appendChild(el("li", null, "방식은 POST, Content-Type 은 application/json 으로 바꿉니다. (주소·본문은 3단계에서 붙여넣어요)"));
    card.appendChild(ol);

    card.appendChild(el("div", "wiz-tip",
      "‘문자 수신’ 트리거가 없는 버전이면 [알림 수신] 트리거로도 됩니다. 다만 카드사 앱 알림을 쓰는 경우에만 권장해요."));
    scroll.appendChild(card);

    var next = btn("규칙을 만들었어요 · 3단계로", "primary wide");
    next.addEventListener("click", function () { go(3); });
    scroll.appendChild(next);
  }

  /* ── 3단계: 주소·본문 붙여넣기 + 테스트 ── */
  function renderStep3(scroll) {
    var card = el("section", "sms-step");
    card.appendChild(el("div", "sms-step-h", "3 · 웹훅 주소와 내 방 코드 붙여넣기"));

    card.appendChild(el("div", "sms-lbl", "웹훅 주소 (MacroDroid의 URL 칸)"));
    if (WEBHOOK) {
      card.appendChild(el("div", "wiz-link mono", WEBHOOK));
      var copyUrl = btn("주소 복사", "wide");
      copyUrl.addEventListener("click", function () {
        (app().copyText || function (t) { return Promise.resolve(false); })(WEBHOOK).then(function (ok) {
          toast(ok ? "웹훅 주소를 복사했어요" : WEBHOOK);
        });
      });
      card.appendChild(copyUrl);
      var changeUrl = btn("다른 주소로 바꾸기");
      changeUrl.addEventListener("click", function () { setWebhook("").then(render); });
      card.appendChild(changeUrl);
    } else {
      var inp = document.createElement("input");
      inp.type = "url";
      inp.className = "wiz-input";
      inp.id = "smsWebhook";
      inp.placeholder = "https://script.google.com/macros/s/…/exec";
      inp.autocomplete = "off";
      inp.spellcheck = false;
      card.appendChild(inp);
      var saveUrl = btn("이 주소를 내 웹훅으로 저장", "primary wide");
      saveUrl.addEventListener("click", function () {
        var v = String(inp.value || "").trim();
        if (!/^https:\/\/\S+$/.test(v)) { toast("https:// 로 시작하는 웹훅 주소를 넣어 주세요"); return; }
        setWebhook(v).then(function () { toast("웹훅 주소를 저장했어요"); render(); });
      });
      card.appendChild(saveUrl);
      card.appendChild(el("p", "set-note",
        "이 앱에는 어떤 웹훅도 들어 있지 않습니다. 내 Google 계정에 배포한 Apps Script 웹 앱 주소를 넣어 주세요. 주소는 이 기기에만 저장되고 다른 곳으로 보내지 않습니다."));
    }

    card.appendChild(el("div", "sms-lbl", "본문 (Content-Type: application/json)"));
    var bodyBox = el("div", "wiz-link mono sms-json", bodyText());
    card.appendChild(bodyBox);
    var copyBody = btn("본문 복사", "wide");
    copyBody.addEventListener("click", function () {
      (app().copyText || function (t) { return Promise.resolve(false); })(bodyText()).then(function (ok) {
        toast(ok ? "본문을 복사했어요 · MacroDroid 본문 칸에 붙여넣으세요" : bodyText());
      });
    });
    card.appendChild(copyBody);

    card.appendChild(el("p", "set-note",
      "MacroDroid 의 [웹 요청] 동작에서 URL 칸에 주소를, 본문(Body) 칸에 위 JSON 을 붙여넣고 저장하세요. 본문의 [sms_message] 는 MacroDroid 가 실제 문자 내용으로 바꿔 줍니다."));

    var test = btn("🔎 연결 테스트 (샘플 문자로 1건)", "primary wide");
    test.addEventListener("click", function () { runTest(test); });
    if (!WEBHOOK) { test.disabled = true; test.textContent = "웹훅 주소를 넣으면 테스트할 수 있어요"; }
    card.appendChild(test);

    var res = el("div", "sms-result");
    res.id = "smsResult";
    card.appendChild(res);

    if (done) {
      res.className = "sms-result ok";
      res.textContent = "지난번에 연결이 확인되었어요. 문자를 한 번 받아 보면 장부에 자동으로 들어갑니다.";
    }
    scroll.appendChild(card);

    scroll.appendChild(el("p", "wiz-note",
      "테스트는 샘플 기록을 실제로 보냈다가 바로 지우기 때문에 장부에는 남지 않습니다."));
  }

  function runTest(button) {
    if (testing) return;
    var room = roomId();
    if (!room) { toast("가족 방을 먼저 연결해 주세요"); return; }
    if (!WEBHOOK) { toast("웹훅 주소를 먼저 넣어 주세요"); return; }
    testing = true;
    button.disabled = true;
    var old = button.textContent;
    button.textContent = "확인하는 중…";
    var res = $("smsResult");
    if (res) { res.className = "sms-result"; res.textContent = "웹훅에 연결하고 있어요…"; }

    fetch(WEBHOOK, {
      method: "POST",
      /* text/plain 으로 보내야 브라우저 사전요청(CORS preflight) 없이 바로 갑니다. */
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ room: room, who: who(), text: SAMPLE, test: true })
    }).then(function (r) { return r.json(); }).then(function (data) {
      testing = false;
      button.disabled = false;
      button.textContent = old;
      if (!res) return;
      if (data && data.ok && data.test) {
        var p = data.parse || {};
        markDone();
        res.className = "sms-result ok";
        res.textContent = "연결 성공! 샘플 문자를 " + (Number(p.amount) || 0).toLocaleString("ko-KR") + "원 · " +
          (p.merchant || "가맹점") + " · " + (p.category || "기타") + " 로 읽었어요" +
          (data.cleanup === false ? " (정리 실패 · 장부에서 삭제해 주세요)" : " · 장부에는 남기지 않았습니다");
        renderDotsOnly();
      } else if (data && data.error === "invalid_room") {
        res.className = "sms-result bad";
        res.textContent = "방 번호가 올바르지 않아요. 가족 방을 다시 연결해 주세요.";
      } else if (data && data.error === "firestore_write_failed") {
        res.className = "sms-result bad";
        res.textContent = "웹훅은 닿았지만 장부에 쓰지 못했어요 (방 연결을 확인해 주세요).";
      } else {
        res.className = "sms-result bad";
        res.textContent = "연결하지 못했어요. 잠시 뒤 다시 눌러 주세요.";
      }
      if (global.AkkApp && global.AkkApp.renderSettings) global.AkkApp.renderSettings();
    }).catch(function () {
      testing = false;
      button.disabled = false;
      button.textContent = old;
      if (res) {
        res.className = "sms-result bad";
        res.textContent = "인터넷 연결을 확인하고 다시 눌러 주세요 (웹훅에 닿지 못했어요).";
      }
    });
  }

  function renderDotsOnly() {
    var head = document.querySelector("#smsBody .wiz-head");
    if (!head) return;
    var dots = head.querySelector(".sms-dots");
    if (!dots) return;
    clear(dots);
    for (var i = 1; i <= 3; i++) {
      var d = el("div", "sms-dot" + (done && i <= step ? " past" : "") + (i === step ? " now" : ""));
      d.appendChild(el("span", "sms-dot-n", done && i <= step ? "✓" : String(i)));
      d.appendChild(el("span", "sms-dot-t", ["설치", "규칙", "연결"][i - 1]));
      dots.appendChild(d);
      if (i < 3) dots.appendChild(el("div", "sms-dot-line" + (i < step ? " past" : "")));
    }
  }

  global.AkkSms = {
    getWebhook: function () { return WEBHOOK; },
    PLAY_URL: PLAY_URL,
    open: open,
    close: close,
    isDone: function () { return done; },
    loadState: loadState,
    bodyText: bodyText
  };
})(typeof self !== "undefined" ? self : this);
