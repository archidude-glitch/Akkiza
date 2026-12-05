/* MoaDude · 가족 방 만들기 (한 단계)
 *
 * 예전의 구글 시트 사본 → Apps Script 배포 → URL 연결 → MacroDroid 4단계 마법사를
 * 없애고, [가족 방 만들기] 한 번으로 끝나게 바꿨다.
 *  1) 24자리 난수 방 ID 생성 → Firestore rooms/{roomId}
 *  2) 이 폰의 기록을 그대로 올림
 *  3) 초대 링크(#room=…) 생성 → 배우자는 링크만 열면 합류
 */
(function (global) {
  "use strict";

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

  var busy = false;

  function open() {
    if (!$("wizWrap")) return;
    render();
    var w = $("wizWrap");
    w.hidden = false;
    requestAnimationFrame(function () { w.classList.add("on"); });
  }

  function close() {
    var w = $("wizWrap");
    if (!w) return;
    w.classList.remove("on");
    setTimeout(function () { if (!w.classList.contains("on")) w.hidden = true; }, 220);
  }

  function inviteLink(roomId) {
    var base = location.origin + location.pathname;
    return base + "#room=" + roomId;
  }

  function render() {
    var body = $("wizBody");
    if (!body) return;
    clear(body);

    var head = el("div", "wiz-head");
    head.appendChild(el("div", "wiz-kick", "부부·가족 공유"));
    head.appendChild(el("div", "wiz-title", "가족 방 만들기"));
    body.appendChild(head);

    var scroll = el("div", "wiz-scroll");
    body.appendChild(scroll);

    var foot = el("div", "wiz-foot");
    body.appendChild(foot);

    var st = global.AkkSync.st;
    if (global.AkkSync.configured() && st.cfg.roomId) {
      renderConnected(scroll, foot);
    } else {
      renderIntro(scroll, foot);
    }
  }

  function renderIntro(scroll, foot) {
    scroll.appendChild(el("p", "wiz-p",
      "버튼 한 번이면 끝나요. 이 폰에 있는 기록을 그대로 올려서 부부가 함께 쓰는 장부를 만들고, 배우자에게 보낼 초대 링크를 만들어 드립니다."));
    var ol = el("ol", "wiz-steps");
    ol.appendChild(el("li", null, "[가족 방 만들기]를 누르면 방이 만들어지고 기록이 올라갑니다."));
    ol.appendChild(el("li", null, "만들어진 초대 링크를 배우자에게 카톡·문자로 보냅니다."));
    ol.appendChild(el("li", null, "배우자는 링크를 열고 이름만 고르면 끝 — 설정도 로그인도 필요 없습니다."));
    scroll.appendChild(ol);

    scroll.appendChild(el("div", "wiz-tip",
      "구글 로그인·시트 사본·Apps Script·MacroDroid 설정이 전혀 필요 없어요. 방 주소는 24자리 난수라 남이 추측하거나 목록으로 훔쳐볼 수 없습니다."));

    var status = el("div", "wiz-status");
    status.id = "wizStatus";
    scroll.appendChild(status);

    var main = el("button", "wiz-main");
    main.type = "button";
    main.textContent = "👨‍👩‍👧 가족 방 만들기";
    main.addEventListener("click", function () { create(main, status); });
    scroll.appendChild(main);

    var c = btn("닫기");
    c.addEventListener("click", close);
    foot.appendChild(c);
  }

  function create(mainBtn, status) {
    if (busy) return;
    busy = true;
    mainBtn.disabled = true;
    mainBtn.textContent = "방을 만드는 중…";
    status.className = "wiz-status";
    status.textContent = "이 폰의 기록을 올리고 있어요. 잠시만 기다려 주세요.";

    global.AkkSync.createRoom().then(function (roomId) {
      busy = false;
      mainBtn.disabled = false;
      mainBtn.textContent = "👨‍👩‍👧 가족 방 만들기";
      status.className = "wiz-status ok";
      status.textContent = "가족 방이 만들어졌어요.";
      if (global.AkkApp && global.AkkApp.refresh) global.AkkApp.refresh();
      render();
      if (global.AkkApp && global.AkkApp.toast) global.AkkApp.toast("가족 방을 만들었어요 · 이제 초대 링크를 보내세요");
      return roomId;
    }).catch(function (e) {
      busy = false;
      mainBtn.disabled = false;
      mainBtn.textContent = "👨‍👩‍👧 가족 방 만들기";
      status.className = "wiz-status bad";
      status.textContent = (e && e.message) ? e.message : "방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    });
  }

  function renderConnected(scroll, foot) {
    var rid = global.AkkSync.roomId();
    scroll.appendChild(el("p", "wiz-p", "이 폰은 이미 가족 방에 연결되어 있어요. 아래 링크를 배우자·가족에게 보내면 같은 장부에 함께 기록합니다."));

    var box = el("div", "wiz-invite");
    box.appendChild(el("div", "wiz-invite-t", "초대 링크"));
    box.appendChild(el("div", "wiz-link", inviteLink(rid)));
    scroll.appendChild(box);

    var share = btn("🔗 초대 링크 공유하기", "primary wide");
    share.addEventListener("click", function () { shareLink(inviteLink(rid)); });
    scroll.appendChild(share);

    var copy = btn("링크 복사", "wide");
    copy.style.marginTop = "8px";
    copy.addEventListener("click", function () {
      global.AkkApp.copyText(inviteLink(rid)).then(function (ok) {
        global.AkkApp.toast(ok ? "초대 링크를 복사했어요" : inviteLink(rid));
      });
    });
    scroll.appendChild(copy);

    scroll.appendChild(el("p", "wiz-note",
      "방 번호 " + rid.slice(0, 6) + "… · " + rid.length + "자리. 이 링크를 아는 기기만 장부를 읽고 쓸 수 있어요. 링크를 잃어버리면 위 목록에서 다시 복사할 수 있습니다."));

    var c = btn("닫기");
    c.addEventListener("click", close);
    foot.appendChild(c);
  }

  function shareLink(link) {
    if (navigator.share) {
      navigator.share({ title: "MoaDude 가족 장부", text: "우리 집 가계부에 함께 기록해요.", url: link })
        .catch(function (e) {
          if (e && e.name === "AbortError") return;
          global.AkkApp.copyText(link).then(function (ok) {
            global.AkkApp.toast(ok ? "초대 링크를 복사했어요 · 붙여넣어 보내세요" : link);
          });
        });
      return;
    }
    global.AkkApp.copyText(link).then(function (ok) {
      global.AkkApp.toast(ok ? "초대 링크를 복사했어요 · 붙여넣어 보내세요" : link);
    });
  }

  global.AkkWizard = { open: open, close: close, inviteLink: inviteLink };
})(typeof self !== "undefined" ? self : this);
