/**
 * MoaDude · 구글 시트 장부 웹훅 + 카드 문자 자동 기록 (Google Apps Script)
 * ========================================================================
 * 앱의 [가족 추가 (구글 시트 연동)] 마법사가 이 코드를 그대로 복사해 줍니다.
 * 직접 붙여넣는 경우, 아래 TOKEN 한 줄만 앱이 보여 준 값으로 바뀌어 있으면 됩니다.
 *
 * 쓰는 법 (약 4분)
 * 1) 방금 사본으로 만든 스프레드시트를 연다.
 * 2) 확장 프로그램 → Apps Script → 편집기의 기본 코드를 모두 지우고 이 코드를 붙여넣고 저장.
 *    (반드시 시트에 바인딩된 스크립트여야 합니다 — SpreadsheetApp.getActiveSpreadsheet() 사용)
 * 3) 배포 → 새 배포 → 유형 [웹 앱]
 *    · 설명: MoaDude
 *    · 실행 계정: 나
 *    · 액세스 권한: 모든 사용자
 *    → 배포 → 권한 승인 → 나오는 웹 앱 URL(.../exec)을 복사해 앱에 붙여넣는다.
 * 4) 앱의 [연결 테스트 & 저장]을 누르면 끝.
 *
 * 하는 일
 * - doGet  : token 확인 후 `ping`(행 수) / `list`(거래 전체) 를 JSON 으로 돌려준다.
 * - doPost : `sms`(카드 승인·취소 문자 자동 기록), `upsert`(앱에서 추가·수정),
 *            `delete`(앱에서 삭제), `ping`.
 *
 * 카드 문자(sms) 흐름 (선택 · 갤럭시 MacroDroid)
 * - 매크로가 카드 승인 문자를 받으면 body 에
 *     {"token":"...","action":"sms","who":"나","text":"[Web발신]○○카드 승인 ..."}
 *   를 POST 한다(Content-Type: text/plain 권장 — CORS 프리플라이트 회피).
 * - 실제 승인/취소 건이 아니면(광고·인증번호·입금·잔액 안내 등) 아무것도 쓰지 않고
 *     {"ok":true,"ignored":true,"reason":"..."} 를 돌려준다.
 * - 승인이면 `거래` 탭 맨 아래에 지출 1행을 추가한다.
 * - 취소면 최근 30일 안의 같은 금액 승인 행을 찾아 `삭제`열(K)을 1로 바꾼다(원 승인 취소).
 *   못 찾으면 음수 금액 지출 행으로 남긴다(메모 앞에 `[취소]`).
 * - 같은 문자가 두 번 오면(2분 내 동일 원문, 또는 3분 내 같은 사람·금액·가맹점) 중복으로 보고 건너뛴다.
 *
 * 시트 규격 (`거래` 탭 A~K)
 *   A id · B 날짜 · C 구분 · D 금액 · E 유형 · F 결제수단 · G 고정비 · H 입력자 · I 메모 · J 수정일시 · K 삭제
 * - 날짜(B)는 시트가 날짜 값(직렬값)이어야 월별 SUMIFS(DATE(...)) 집계가 맞습니다.
 *   그래서 B열에는 문자열이 아니라 Date 값을 씁니다(정오 KST = 03:00 UTC 로 고정).
 * - 삭제는 행을 지우지 않고 K열 = 1 (집계 수식이 전체 − 삭제 로 계산).
 */

/* ─────────────────────────────── 설정 ─────────────────────────────── */

var TOKEN = '__AKKIZA_TOKEN__';   // 앱이 자동으로 채워 주는 값입니다. 직접 바꾸지 마세요.
var SHEET_NAME = '거래';

var DUP_WINDOW_MIN = 3;        // 최근 행 중복 판정 창(분)
var DUP_SCAN_ROWS = 50;        // 중복 판정 때 훑는 최근 행 수
var CANCEL_SCAN_DAYS = 30;     // 취소와 짝지을 승인 행의 최대 나이(일)
var CANCEL_SCAN_ROWS = 100;    // 취소 짝 찾을 때 훑는 최근 행 수
var CACHE_TTL_SEC = 120;       // 같은 원문 2분 내 재수신 차단

/* 컬럼 위치 (1부터) */
var COL = { id: 1, date: 2, kind: 3, amount: 4, category: 5, payment: 6, fixed: 7, who: 8, memo: 9, updated: 10, deleted: 11 };

/* MoaDude 미니앱(index.html)의 CATS 와 같은 목록이어야 칩이 맞습니다. */
var EXPENSE_CATEGORIES = ['식비', '카페/간식', '교통/주유', '생활/마트', '골프/취미', '의료/건강', '경조사/선물', '구독/고정비', '주거/공과금', '기타'];
var INCOME_CATEGORIES = ['급여/자문', '배당/금융', '환급', '기타'];

/* 예전 초안에서 쓰던 이름 → 앱의 실제 카테고리로 맞춘다. */
var CATEGORY_ALIASES = {
  '경조사': '경조사/선물',
  '주거/관리비': '주거/공과금',
  '통신/구독': '구독/고정비',
  '구독': '구독/고정비',
  '의류/미용': '생활/마트'
};

/* ─────────────────────────── HTTP 진입점 ─────────────────────────── */

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (tokenMissing_()) return json_({ ok: false, error: 'token_not_set', message: 'Apps Script 맨 위 TOKEN 이 아직 비어 있습니다. 앱에서 복사한 코드를 그대로 붙여넣어 주세요.' });
    if (String(p.token || '') !== TOKEN) return json_({ ok: false, error: 'unauthorized' });
    var action = String(p.action || 'list');
    if (action === 'ping') {
      return json_({ ok: true, service: 'akkiza', rows: countRows_() });
    }
    if (action === 'list') {
      var items = listRows_();
      return json_({ ok: true, service: 'akkiza', count: items.length, items: items });
    }
    return json_({ ok: false, error: 'unknown_action', action: action });
  } catch (err) {
    return json_({ ok: false, error: 'exception', message: errText_(err) });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    locked = lock.tryLock(25000);
    if (!locked) return json_({ ok: false, error: 'busy' });

    var body = readBody_(e);
    if (tokenMissing_()) return json_({ ok: false, error: 'token_not_set', message: 'Apps Script 맨 위 TOKEN 이 아직 비어 있습니다. 앱에서 복사한 코드를 그대로 붙여넣어 주세요.' });
    if (String(body.token || '') !== TOKEN) return json_({ ok: false, error: 'unauthorized' });

    var action = String(body.action || '');
    if (action === 'ping') return json_({ ok: true, service: 'akkiza', rows: countRows_() });
    if (action === 'sms') return json_(handleSms_(body));
    if (action === 'upsert') return json_(handleUpsert_(body));
    if (action === 'delete') return json_(handleDelete_(body));

    return json_({ ok: false, error: 'unknown_action', action: action });
  } catch (err) {
    return json_({ ok: false, error: 'exception', message: errText_(err) });
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (ignore) {} }
  }
}

/** 복사가 덜 되어 TOKEN 자리표시자가 남아 있으면 모든 요청을 거절한다. */
function tokenMissing_() {
  var t = String(TOKEN || '');
  return !t || t.indexOf('__AKKIZA') === 0 || t.length < 12;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function errText_(err) {
  if (!err) return 'unknown';
  return String(err.message || err);
}

/**
 * POST 본문. JSON(text/plain 포함) 우선, 안 되면 form-urlencoded, 마지막으로 쿼리 파라미터.
 */
function readBody_(e) {
  var raw = '';
  var type = '';
  if (e && e.postData) {
    raw = String(e.postData.contents || '');
    type = String(e.postData.type || '');
  }
  raw = raw.trim();
  if (raw) {
    if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
      try { return JSON.parse(raw); } catch (ignore) {}
    }
    if (type.indexOf('x-www-form-urlencoded') >= 0 || raw.indexOf('=') > 0) {
      var obj = {};
      var parts = raw.split('&');
      for (var i = 0; i < parts.length; i++) {
        var cut = parts[i].indexOf('=');
        if (cut <= 0) continue;
        var k = decodeURIComponent(parts[i].slice(0, cut).replace(/\+/g, ' '));
        var v = decodeURIComponent(parts[i].slice(cut + 1).replace(/\+/g, ' '));
        obj[k] = v;
      }
      if (Object.keys(obj).length) return obj;
    }
  }
  return (e && e.parameter) || {};
}

/* ─────────────────────────── 시트 읽기/쓰기 ─────────────────────────── */

function book_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;
  throw new Error('시트에 바인딩된 스크립트가 아닙니다. 시트 → 확장 프로그램 → Apps Script 에서 실행하세요.');
}

function sheet_() {
  var sh = book_().getSheetByName(SHEET_NAME);
  if (!sh) throw new Error('탭을 찾을 수 없습니다: ' + SHEET_NAME);
  return sh;
}

function readRows_(sh) {
  var sh2 = sh || sheet_();
  var last = sh2.getLastRow();
  if (last < 2) return [];
  var values = sh2.getRange(2, 1, last - 1, COL.deleted).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (isBlankRow_(r)) continue;
    rows.push({
      rowNumber: i + 2,
      id: String(r[0] == null ? '' : r[0]),
      date: cellDateKey_(r[1]),
      kind: String(r[2] || '').indexOf('수입') >= 0 ? 'income' : 'expense',
      amount: toNum_(r[3]),
      category: String(r[4] == null ? '' : r[4]),
      payment: String(r[5] == null ? '' : r[5]),
      is_fixed: toNum_(r[6]) ? 1 : 0,
      who: String(r[7] == null ? '' : r[7]),
      memo: String(r[8] == null ? '' : r[8]),
      updated_at: cellStamp_(r[9]),
      is_deleted: toNum_(r[10]) ? 1 : 0
    });
  }
  return rows;
}

function isBlankRow_(r) {
  for (var i = 0; i < r.length; i++) {
    if (String(r[i] == null ? '' : r[i]).trim() !== '') return false;
  }
  return true;
}

function listRows_() {
  var rows = readRows_();
  var out = [];
  for (var i = 0; i < rows.length; i++) out.push(publicTx_(rows[i]));
  return out;
}

function countRows_() {
  return readRows_().length;
}

function findRowById_(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var values = sh.getRange(2, COL.id, last - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0] == null ? '' : values[i][0]) === String(id)) return i + 2;
  }
  return 0;
}

function appendTx_(sh, tx) {
  var target = Math.max(sh.getLastRow() + 1, 2);
  sh.getRange(target, 1, 1, COL.deleted).setValues([rowValues_(tx)]);
  return target;
}

function markDeleted_(sh, rowNumber, isoNow) {
  sh.getRange(rowNumber, COL.updated, 1, 2).setValues([[isoNow, 1]]);   /* J 수정일시, K 삭제=1 */
}

function rowValues_(tx) {
  return [
    String(tx.id || ''),
    sheetDate_(tx.date),
    tx.kind === 'income' ? '수입' : '지출',
    toNum_(tx.amount),
    String(tx.category || ''),
    String(tx.payment || ''),
    toNum_(tx.is_fixed) ? '1' : '',
    String(tx.who || ''),
    String(tx.memo || ''),
    String(tx.updated_at || ''),
    toNum_(tx.is_deleted) ? '1' : ''
  ];
}

function publicTx_(tx) {
  return {
    id: String(tx.id || ''),
    date: String(tx.date || ''),
    kind: tx.kind === 'income' ? 'income' : 'expense',
    amount: toNum_(tx.amount),
    category: String(tx.category || ''),
    payment: String(tx.payment || ''),
    is_fixed: toNum_(tx.is_fixed) ? 1 : 0,
    who: String(tx.who || ''),
    memo: String(tx.memo || ''),
    updated_at: String(tx.updated_at || ''),
    is_deleted: toNum_(tx.is_deleted) ? 1 : 0
  };
}

/**
 * "YYYY-MM-DD" → 시트용 Date.
 * 스크립트/시트 시간대가 달라도 날짜가 하루 밀리지 않도록 03:00 UTC(=정오 KST)로 만든다.
 * 시트 시간대는 Etc/GMT 라서 03:00 UTC 는 그대로 12/05 로 보인다.
 */
function sheetDate_(value) {
  var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value == null ? '' : value).trim());
  if (!m) return value;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 3, 0, 0));
}

/** 셀 값을 "YYYY-MM-DD" 로. Date / 직렬숫자 / 문자열 모두 받는다. */
function cellDateKey_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return kstDateKey_(v);
  if (typeof v === 'number' && isFinite(v)) {
    // 구글 시트 직렬값: 1899-12-30 기준 일수
    return kstDateKey_(new Date(Math.round((v - 25569) * 86400000)));
  }
  var s = String(v == null ? '' : v).trim();
  var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + p2_(Number(m[2])) + '-' + p2_(Number(m[3]));
  return s;
}

function cellStamp_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return kstIso_(v);
  return String(v == null ? '' : v);
}

/* ─────────────────────────── 날짜·숫자 유틸 ─────────────────────────── */

function p2_(n) { return (n < 10 ? '0' : '') + n; }

function kstParts_(d) {
  var t = (d instanceof Date) ? d : new Date(d == null ? Date.now() : d);
  var k = new Date(t.getTime() + 9 * 3600 * 1000);
  return {
    year: k.getUTCFullYear(), month: k.getUTCMonth() + 1, day: k.getUTCDate(),
    hour: k.getUTCHours(), minute: k.getUTCMinutes(), second: k.getUTCSeconds()
  };
}

function kstDateKey_(d) {
  var p = kstParts_(d);
  return p.year + '-' + p2_(p.month) + '-' + p2_(p.day);
}

function kstIso_(d) {
  var p = kstParts_(d);
  return p.year + '-' + p2_(p.month) + '-' + p2_(p.day) + 'T' +
    p2_(p.hour) + ':' + p2_(p.minute) + ':' + p2_(p.second) + '+09:00';
}

function ymdStr_(y, mo, da) { return y + '-' + p2_(mo) + '-' + p2_(da); }

function validYmd_(y, mo, da) {
  if (!(mo >= 1 && mo <= 12 && da >= 1 && da <= 31)) return false;
  var d = new Date(Date.UTC(y, mo - 1, da));
  return d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da;
}

function dateKeyToMs_(key) {
  var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(key == null ? '' : key));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** a → b 일수(b가 나중이면 양수). 하나라도 못 읽으면 Infinity. */
function daysBetweenKeys_(a, b) {
  var x = dateKeyToMs_(a), y = dateKeyToMs_(b);
  if (isNaN(x) || isNaN(y)) return Infinity;
  return Math.round((y - x) / 86400000);
}

/** "2026-12-05T00:40:58+09:00" / "2026-12-05 14:23" / Date → epoch ms. 표기 없으면 KST 로 본다. */
function parseStampMs_(v) {
  if (v instanceof Date) return v.getTime();
  var s = String(v == null ? '' : v).trim();
  if (!s) return NaN;
  var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?\s*(Z|[+-]\d{2}:?\d{2})?/.exec(s);
  if (!m) return NaN;
  var y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
  var h = Number(m[4] || 0), mi = Number(m[5] || 0), se = Number(m[6] || 0);
  var offMin = 540;
  if (m[7] === 'Z') offMin = 0;
  else if (m[7]) {
    var sign = m[7].charAt(0) === '-' ? -1 : 1;
    var body = m[7].slice(1).replace(':', '');
    offMin = sign * (Number(body.slice(0, 2)) * 60 + Number(body.slice(2, 4)));
  }
  return Date.UTC(y, mo - 1, da, h, mi, se) - offMin * 60000;
}

function toNum_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  if (v == null) return 0;
  var s = String(v).replace(/[^0-9.\-]/g, '');
  if (!s || s === '-' || s === '.' || s === '-.') return 0;
  var n = Number(s);
  return isFinite(n) ? n : 0;
}

function hash32_(s) {
  var h = 2166136261;
  var str = String(s == null ? '' : s);
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return ('0000000' + h.toString(16)).slice(-8);
}

function normalizeWho_(v) {
  /* 앱·MacroDroid 가 보낸 입력자 이름을 그대로 쓴다. 비어 있으면 '나'. */
  var s = String(v == null ? '' : v).trim();
  if (!s) return '나';
  if (s.length > 20) s = s.slice(0, 20);
  return s;
}

function normalizeCategory_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '기타';
  if (CATEGORY_ALIASES[s]) s = CATEGORY_ALIASES[s];
  if (EXPENSE_CATEGORIES.indexOf(s) >= 0) return s;
  if (INCOME_CATEGORIES.indexOf(s) >= 0) return s;
  return s;
}

/* ────────────────────────── 카드 문자 파서 (순수 함수) ────────────────────────── */

/** 전각 → 반각, 특수 공백 정리, 공백 압축. */
function normSms_(text) {
  var s = String(text == null ? '' : text);
  s = s.replace(/[\u200b\u200c\u200d\ufeff]/g, '');
  s = s.replace(/[\uFF01-\uFF5E]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  });
  s = s.replace(/\u3000/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/** 카드사·간편결제 이름 (긴 이름이 먼저 걸리도록 순서 고정). */
var PAY_PATTERNS = [
  ['카카오뱅크', /카카오뱅크/],
  ['토스뱅크', /토스뱅크|토스\s*체크|토스\s*페이/],
  ['카카오페이', /카카오페이/],
  ['네이버페이', /네이버\s*페이/],
  ['페이코', /페이코/],
  ['삼성카드', /삼성\s*카드/],
  ['현대카드', /현대\s*카드/],
  ['신한카드', /신한\s*카드|신한\s*은행\s*체크|신한\s*체크/],
  ['KB국민카드', /KB\s*국민\s*카드|국민\s*카드|KB\s*카드/],
  ['롯데카드', /롯데\s*카드/],
  ['우리카드', /우리\s*카드|우리\s*은행\s*체크/],
  ['NH농협카드', /NH\s*농협\s*카드|농협\s*카드|NH\s*카드|농협\s*체크/],
  ['BC카드', /BC\s*카드|비씨\s*카드|BC\s*체크/],
  ['IBK기업은행', /IBK\s*기업\s*은행|기업\s*은행\s*체크|IBK\s*카드/],
  ['하나카드', /하나\s*카드|KEB\s*하나|하나\s*은행\s*체크|하나\s*체크/],
  ['씨티카드', /씨티\s*카드|Citi\s*카드/i]
];

/** 가맹점에서 지울 카드사 표기 (접미사가 붙은 것만 — '네이버쇼핑'/'카카오T' 보호). */
var CARD_WORD_RE = /(?:하나|신한|삼성|현대|KB\s*국민|국민|롯데|우리|NH\s*농협|농협|비씨|BC|IBK\s*기업|씨티)\s*카드|(?:하나|신한|우리|기업|농협)\s*은행|카카오뱅크|카카오페이|네이버\s*페이|토스뱅크|토스\s*페이|페이코/gi;

/** 금액 앞에 붙으면 결제금액이 아닌 숫자. */
var AMOUNT_NOISE_RE = /(누적|누계|잔액|잔여|한도|합계|사용가능|이용가능|결제예정|청구|할인|포인트|마일리지|정상가|할부원금|월\s*납입|총\s*잔액)/;

function detectCard_(t) {
  for (var i = 0; i < PAY_PATTERNS.length; i++) {
    if (PAY_PATTERNS[i][1].test(t)) return PAY_PATTERNS[i][0];
  }
  return '신용카드';
}

function isOtp_(t) {
  return /인증\s*번호|인증\s*코드|OTP|일회용\s*비밀번호|보안\s*카드\s*번호|비밀번호\s*\d+\s*자리/.test(t);
}

function isAdMarker_(t) {
  return /\(\s*광고\s*\)|\[\s*광고\s*\]|^\s*광고[\]\)\s]|수신\s*거부|무료\s*거부/.test(t);
}

function isCancel_(t) {
  return /취소|반품|환불/.test(t);
}

/**
 * 실제 결제/취소 금액. "누적 1,234,567원" 처럼 앞에 누적·잔액·한도가 붙은 숫자는 버리고,
 * 남은 것 중 첫 번째를 쓴다. (0원 이하는 버린다)
 */
function extractAmounts_(t) {
  var out = [];
  var re = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*원/g;
  var m;
  while ((m = re.exec(t)) !== null) {
    var value = Number(String(m[1]).replace(/,/g, ''));
    if (!isFinite(value) || value <= 0) continue;
    var before = t.slice(Math.max(0, m.index - 12), m.index);
    if (AMOUNT_NOISE_RE.test(before)) continue;
    out.push(value);
  }
  return out;
}

/**
 * 문자 속 날짜 → "YYYY-MM-DD" (KST).
 * - "2026-12-05" / "2026.12.05" 는 그대로.
 * - "12/05" 는 올해로 보고, 오늘보다 7일 넘게 앞서면 작년으로 본다(연말·연초 경계).
 * - 날짜가 없으면 now 의 KST 날짜.
 */
function parseSmsDate_(t, now) {
  var base = (now instanceof Date && !isNaN(now.getTime())) ? now : new Date();
  var bp = kstParts_(base);

  var full = /(20\d{2})\s*[-\/.]\s*(\d{1,2})\s*[-\/.]\s*(\d{1,2})/.exec(t);
  if (full) {
    var fy = Number(full[1]), fm = Number(full[2]), fd = Number(full[3]);
    if (validYmd_(fy, fm, fd)) return ymdStr_(fy, fm, fd);
  }

  var short = /(?:^|[^\d])(\d{1,2})\s*[\/.]\s*(\d{1,2})(?!\d)/.exec(t);
  if (short) {
    var sm = Number(short[1]), sd = Number(short[2]);
    if (sm >= 1 && sm <= 12 && sd >= 1 && sd <= 31) {
      var year = bp.year;
      var cand = Date.UTC(year, sm - 1, sd);
      var today = Date.UTC(bp.year, bp.month - 1, bp.day);
      if (cand - today > 7 * 86400000) year -= 1;
      return ymdStr_(year, sm, sd);
    }
  }
  return ymdStr_(bp.year, bp.month, bp.day);
}

/** 승인/취소·날짜·금액·카드사 표기를 걷어내고 가맹점명만 남긴다. */
function extractMerchant_(t, cardName) {
  var s = ' ' + t + ' ';
  s = s.replace(/\[\s*(?:web|웹|국제|mms|sms|알림|푸시)\s*발신?\s*\]/gi, ' ');
  s = s.replace(/\[\s*(?:광고|ad)\s*\]/gi, ' ').replace(/\(\s*광고\s*\)/gi, ' ');
  /* "승인 홍길동 12/05" 처럼 승인 뒤에 이름이 오고 그 뒤가 날짜면 이름을 지운다. */
  s = s.replace(/(승인|취소)\s*([가-힣]{2,4})\s*(?:님|고객님)?\s*(?=\d{1,2}\s*[\/.]\s*\d{1,2}|\d{4}\s*[-\/.]\s*\d{1,2})/g, '$1 ');
  /* "홍길동님 12/05" 처럼 이름+님이 날짜 앞에 오면 지운다. */
  s = s.replace(/([가-힣]{2,4})\s*(?:님|고객님)\s*(?=\d{1,2}\s*[\/.]\s*\d{1,2})/g, ' ');
  s = s.replace(CARD_WORD_RE, ' ');
  s = s.replace(/(^|\s)(IBK|NH|KB|BC|KEB|CITI)(?=\s)/gi, ' ');   /* 'IBK기업은행' 이 'IBK' 만 남는 경우 */
  if (cardName && cardName !== '신용카드') {
    s = s.split(cardName).join(' ');
  }
  s = s.replace(/\b1[5-9]\d{2}\s*-\s*\d{4}\b/g, ' ');                        /* 1544-7000 대표번호 */
  s = s.replace(/\(?\b0\d{1,2}\)?\s*-?\s*\d{3,4}\s*-?\s*\d{4}\b/g, ' ');   /* 02-1234-5678, 010-1234-5678 */
  s = s.replace(/\b\d{4}\s*[-\/.]\s*\d{1,2}\s*[-\/.]\s*\d{1,2}\b/g, ' ');   /* 2026-12-05 */
  s = s.replace(/\b\d{1,2}\s*[\/.]\s*\d{1,2}\b/g, ' ');                     /* 12/05 */
  s = s.replace(/\b\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?\b/g, ' ');          /* 14:23 */
  s = s.replace(/\b\d{1,2}\s*(?:am|pm)\b/gi, ' ');
  s = s.replace(/[0-9][0-9,]*(?:\.[0-9]+)?\s*원/g, ' ');
  s = s.replace(/(누적|누계|잔액|잔여한도|잔여|한도|합계|사용가능액?|이용가능액?|결제예정금액?|청구금액?|할부원금|정상가)\s*[:：]?/g, ' ');
  s = s.replace(/승인\s*취소|승인취소|승인|취소|반품|환불/g, ' ');
  s = s.replace(/일시불|부분무이자|무이자|할부|개월|체크카드|체크|신용카드|신용|해외|국내|온라인|오프라인|가맹점|고객센터|문의|인터넷|홈페이지|ARS/gi, ' ');
  s = s.replace(/[\[\](){}<>]/g, ' ');
  s = s.replace(/[·|,;\/\\]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/(^|\s)\d{1,3}(?=\s|$)/g, ' ');    /* "할부 12 개월" 의 12 같은 잔여 숫자 */
  s = s.replace(/^(?:주|㈜)\s*/, '');
  s = s.replace(/^[\s\-:]+|[\s\-:]+$/g, '').trim();
  if (s.length > 40) s = s.slice(0, 40).trim();
  return s || '카드결제';
}

/* 가맹점 키워드 → MoaDude 카테고리 (구체적인 것부터) */
var CATEGORY_RULES = [
  ['주거/공과금', /관리비|아파트|입주|도시가스|가스요금|한국전력|전기요금|수도|상하수도|난방|지역난방|임대|전세|LH|부동산|장기수선/i],
  ['구독/고정비', /넷플릭스|유튜브|스포티파이|멜론|웨이브|티빙|쿠팡플레이|디즈니|왓챠|밀리의서재|리디|통신|SKT|SK텔레콤|KT|LGU|유플러스|알뜰폰|보험|정수기|렌탈|구독/i],
  ['교통/주유', /주유|GS칼텍스|SK에너지|S-?OIL|에쓰오일|오일뱅크|현대오일|하이패스|통행료|톨게이트|택시|카카오\s*T|타다|주차|파킹|버스|지하철|교통카드|코레일|KTX|SRT|티머니|쏘카|렌터카|렌트|충전소|전기차|슈퍼차저/i],
  ['골프/취미', /골프|베어크리크|아도니스|스크린|실내골프|연습장|그린피|캐디|필드|볼링|당구|빌리어드|헬스|피트니스|요가|필라테스|클라이밍|등산|낚시|캠핑|수영|테니스|배드민턴|스쿼시|서핑|사우나|찜질방|PC방|노래방|영화|CGV|메가박스|롯데시네마|공연|콘서트|전시|박물관/i],
  ['의료/건강', /병원|의원|약국|치과|한의원|클리닉|건강검진|검진|피부과|안과|내과|정형|재활|보건소|백신|예방접종|영양제|비타민/i],
  ['경조사/선물', /경조사|축의|조의|부의|화환|꽃집|플라워|꽃|상조회|장례|결혼|선물|기프트|답례/i],
  ['카페/간식', /스타벅스|투썸|이디야|메가커피|빽다방|커피|카페|coffee|cafe|파리바게뜨|뚜레쥬르|던킨|배스킨|베이커리|제과|디저트|아이스크림|빙수|와플|도넛|주스|쥬스|스무디|젤라또|샌드위치/i],
  ['식비', /식당|음식|맥도날드|롯데리아|버거킹|맘스터치|서브웨이|KFC|치킨|교촌|BBQ|피자|도미노|국밥|설렁탕|곰탕|감자탕|삼겹|갈비|고기|정육|횟집|초밥|스시|라멘|우동|쌀국수|마라|중국집|짜장|탕수육|한식|백반|찌개|분식|떡볶이|순대|토스트|김밥|배달의민족|배민|쿠팡이츠|요기요|땡겨요|푸드|구내식당|뷔페/i],
  ['생활/마트', /마트|이마트|홈플러스|롯데마트|농협하나로|하나로마트|코스트코|트레이더스|노브랜드|GS25|지에스25|CU|세븐일레븐|편의점|다이소|올리브영|무신사|유니클로|자라|H&M|스파오|탑텐|쿠팡|네이버쇼핑|11번가|G마켓|지마켓|옥션|SSG|마켓컬리|컬리|생활|세탁|크린토피아|청소|방역|문구|오피스/i]
];

function classifyCategory_(text) {
  var s = ' ' + String(text == null ? '' : text) + ' ';
  for (var i = 0; i < CATEGORY_RULES.length; i++) {
    if (CATEGORY_RULES[i][1].test(s)) return CATEGORY_RULES[i][0];
  }
  return '기타';
}

function ignored_(reason) {
  return { ok: true, ignored: true, reason: reason };
}

/**
 * 카드 승인/취소 문자 판별 + 파싱. 시트를 건드리지 않는 순수 함수.
 * @return { ok, ignored?, reason?, cancel?, amount?, date?, payment?, merchant?, category? }
 */
function parseCardSms(text, now) {
  var base = (now instanceof Date && !isNaN(now.getTime())) ? now : new Date();
  var raw = String(text == null ? '' : text).trim();
  if (!raw) return ignored_('empty');
  var t = normSms_(raw);
  if (isOtp_(t)) return ignored_('otp');
  if (isAdMarker_(t)) return ignored_('ad');
  if (/취소\s*(?:가|를|는)?\s*불가|취소불가/.test(t)) return ignored_('cancel_not_allowed_notice');

  var hasTx = /승인|취소|반품|환불/.test(t);
  if (!hasTx) return ignored_('not_card_tx');

  var amounts = extractAmounts_(t);
  if (!amounts.length) {
    if (/USD|JPY|EUR|CNY|HKD|달러|엔화|위안/.test(t)) return ignored_('foreign_currency_no_krw');
    return ignored_('no_amount');
  }

  var card = detectCard_(t);
  var cancel = isCancel_(t);
  var date = parseSmsDate_(t, base);
  var merchant = extractMerchant_(t, card);
  var category = classifyCategory_(merchant);
  if (category === '기타') {
    var fromText = classifyCategory_(t.replace(/[0-9][0-9,]*(?:\.[0-9]+)?\s*원/g, ' '));
    if (fromText !== '기타') category = fromText;
  }
  category = normalizeCategory_(category);

  return {
    ok: true,
    ignored: false,
    cancel: cancel,
    amount: amounts[0],
    date: date,
    payment: card,
    merchant: merchant,
    category: category,
    raw: raw
  };
}

/* ─────────────────────── 중복·취소 짝 판정 (순수 함수) ─────────────────────── */

function normMemo_(s) {
  return String(s == null ? '' : s).replace(/[\s()\[\]{},.\-·\/]/g, '').toLowerCase();
}

/** 가맹점명 비교 — 띄어쓰기·기호 차이는 같은 가게로 본다. */
function sameMemo_(a, b) {
  var x = normMemo_(a), y = normMemo_(b);
  if (!x || !y) return false;
  return x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0;
}

/** 최근 50행 중 같은 사람·같은 금액·같은 가맹점이 3분 안에 있으면 그 행. */
function isDuplicate(rows, tx, now) {
  var list = rows || [];
  var nowMs = (now instanceof Date ? now : new Date()).getTime();
  var limit = Math.min(list.length, DUP_SCAN_ROWS);
  for (var i = list.length - 1, n = 0; i >= 0 && n < limit; i--, n++) {
    var r = list[i];
    if (toNum_(r.is_deleted)) continue;
    if (toNum_(r.amount) !== toNum_(tx.amount)) continue;
    if (tx.who && r.who && r.who !== tx.who) continue;
    if (!sameMemo_(r.memo, tx.memo)) continue;
    var when = parseStampMs_(r.updated_at);
    if (!isNaN(when) && Math.abs(nowMs - when) <= DUP_WINDOW_MIN * 60000) return r;
  }
  return null;
}

/** 이미 남긴 [취소] 행(음수)이 최근 이틀 안에 있는지 — MacroDroid 재전송 대비. */
function findDuplicateCancel(rows, tx, now) {
  var list = rows || [];
  var nowMs = (now instanceof Date ? now : new Date()).getTime();
  var limit = Math.min(list.length, DUP_SCAN_ROWS);
  for (var i = list.length - 1, n = 0; i >= 0 && n < limit; i--, n++) {
    var r = list[i];
    if (toNum_(r.is_deleted)) continue;
    if (toNum_(r.amount) !== toNum_(tx.amount)) continue;
    if (tx.who && r.who && r.who !== tx.who) continue;
    if (!sameMemo_(r.memo, tx.memo)) continue;
    var when = parseStampMs_(r.updated_at);
    if (!isNaN(when) && Math.abs(nowMs - when) <= 2 * 86400000) return r;
  }
  return null;
}

/**
 * 취소와 짝지을 승인 행을 찾는다.
 * 점수: 가맹점 같음 +3, 같은 사람 +2, 같은 카드사 +1 → 2점 이상 중 가장 오래된 행(원 승인).
 */
function findCancelCandidate(rows, tx, now) {
  var list = rows || [];
  var today = kstDateKey_(now instanceof Date ? now : new Date());
  var amount = Math.abs(toNum_(tx.amount));
  var best = null, bestScore = 0;
  var from = Math.max(0, list.length - CANCEL_SCAN_ROWS);
  for (var i = from; i < list.length; i++) {
    var r = list[i];
    if (toNum_(r.is_deleted)) continue;
    if (r.kind === 'income') continue;
    if (toNum_(r.amount) !== amount) continue;
    var gap = daysBetweenKeys_(r.date, today);
    if (!(gap >= 0 && gap <= CANCEL_SCAN_DAYS)) continue;
    var score = 0;
    if (sameMemo_(r.memo, tx.memo)) score += 3;
    if (tx.who && r.who && r.who === tx.who) score += 2;
    if (tx.payment && r.payment && r.payment === tx.payment) score += 1;
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return bestScore >= 2 ? best : null;
}

/* ─────────────────────────── doPost 동작 ─────────────────────────── */

function buildTx_(parsed, who, now, isCancel) {
  return {
    id: 'sms_' + String(Utilities.getUuid()).replace(/-/g, '').slice(0, 12),
    date: parsed.date,
    kind: 'expense',
    amount: isCancel ? -Math.abs(parsed.amount) : Math.abs(parsed.amount),
    category: parsed.category,
    payment: parsed.payment,
    is_fixed: 0,
    who: who,
    memo: isCancel ? '[취소] ' + parsed.merchant : parsed.merchant,
    updated_at: kstIso_(now),
    is_deleted: 0
  };
}

/** action=sms : 카드 승인/취소 문자 1건 처리 */
function handleSms_(body) {
  var rawText = String(body.text || body.message || body.body || '').trim();
  if (!rawText) return { ok: false, error: 'empty_text' };
  var who = normalizeWho_(body.who || body.person || '');
  var now = new Date();

  var parsed = parseCardSms(rawText, now);
  if (!parsed.ok) return parsed;
  if (parsed.ignored) return parsed;

  var cache = CacheService.getScriptCache();
  var cacheKey = 'akkiza:sms:' + hash32_(who + '|' + normSms_(rawText));
  if (cache.get(cacheKey)) return { ok: true, duplicate: true, reason: 'same_text_within_2min' };

  var sh = sheet_();
  var rows = readRows_(sh);

  if (parsed.cancel) {
    var hit = findCancelCandidate(rows, {
      who: who, payment: parsed.payment, amount: parsed.amount, memo: parsed.merchant
    }, now);
    if (hit) {
      markDeleted_(sh, hit.rowNumber, kstIso_(now));
      cache.put(cacheKey, '1', CACHE_TTL_SEC);
      return {
        ok: true, mode: 'canceled_matched', id: hit.id, row: hit.rowNumber,
        amount: parsed.amount, merchant: parsed.merchant, category: hit.category
      };
    }
    var cancelTx = buildTx_(parsed, who, now, true);
    var dupCancel = findDuplicateCancel(rows, cancelTx, now);
    if (dupCancel) {
      cache.put(cacheKey, '1', CACHE_TTL_SEC);
      return { ok: true, duplicate: true, id: dupCancel.id };
    }
    var cancelRow = appendTx_(sh, cancelTx);
    cache.put(cacheKey, '1', CACHE_TTL_SEC);
    return { ok: true, mode: 'added_cancel', row: cancelRow, tx: publicTx_(cancelTx) };
  }

  var tx = buildTx_(parsed, who, now, false);
  var dup = isDuplicate(rows, tx, now);
  if (dup) {
    cache.put(cacheKey, '1', CACHE_TTL_SEC);
    return { ok: true, duplicate: true, id: dup.id };
  }
  var addedRow = appendTx_(sh, tx);
  cache.put(cacheKey, '1', CACHE_TTL_SEC);
  return { ok: true, mode: 'added', row: addedRow, tx: publicTx_(tx) };
}

function normalizeTx_(src, now) {
  var tx = {};
  var keys = ['id', 'date', 'kind', 'amount', 'category', 'payment', 'is_fixed', 'who', 'memo', 'updated_at', 'is_deleted'];
  for (var i = 0; i < keys.length; i++) tx[keys[i]] = src[keys[i]];

  tx.id = String(tx.id == null ? '' : tx.id).trim();
  tx.kind = String(tx.kind || '') === 'income' ? 'income' : 'expense';
  tx.date = /^\d{4}-\d{1,2}-\d{1,2}$/.test(String(tx.date || '').trim())
    ? cellDateKey_(tx.date)
    : kstDateKey_(now);
  tx.amount = toNum_(tx.amount);
  tx.category = normalizeCategory_(tx.category || '기타');
  tx.payment = String(tx.payment || '카드').trim();
  tx.is_fixed = toNum_(tx.is_fixed) ? 1 : 0;
  tx.who = normalizeWho_(tx.who);
  tx.memo = String(tx.memo == null ? '' : tx.memo);
  tx.updated_at = /^\d{4}-\d{1,2}-\d{1,2}[T ]\d{1,2}:\d{2}/.test(String(tx.updated_at || ''))
    ? String(tx.updated_at).trim()
    : kstIso_(now);
  tx.is_deleted = toNum_(tx.is_deleted) ? 1 : 0;
  return tx;
}

/** action=upsert : 앱에서 추가/수정 (id 가 있으면 그 행 갱신) */
function handleUpsert_(body) {
  var src = body.tx || body.record || body.item || null;
  if (!src || typeof src !== 'object') return { ok: false, error: 'missing_tx' };
  if (!String(src.id || '').trim()) return { ok: false, error: 'missing_id' };

  var now = new Date();
  var tx = normalizeTx_(src, now);
  var sh = sheet_();
  var target = findRowById_(sh, tx.id);
  if (target) {
    sh.getRange(target, 1, 1, COL.deleted).setValues([rowValues_(tx)]);
    return { ok: true, mode: 'updated', id: tx.id, row: target, tx: publicTx_(tx) };
  }
  var added = appendTx_(sh, tx);
  return { ok: true, mode: 'added', id: tx.id, row: added, tx: publicTx_(tx) };
}

/** action=delete : 행을 지우지 않고 삭제열(K)=1, 수정일시(J) 갱신 */
function handleDelete_(body) {
  var id = String(body.id || (body.tx && body.tx.id) || '').trim();
  if (!id) return { ok: false, error: 'missing_id' };
  var sh = sheet_();
  var target = findRowById_(sh, id);
  if (!target) return { ok: false, error: 'not_found', id: id };

  var now = new Date();
  var already = toNum_(sh.getRange(target, COL.deleted, 1, 1).getValue()) === 1;
  markDeleted_(sh, target, kstIso_(now));
  return { ok: true, mode: 'deleted', id: id, row: target, already_deleted: already };
}
