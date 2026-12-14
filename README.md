# MoaDude · 부부 공유 가계부 (v2.1.1 · Firebase Firestore · 카드문자 자동입력)

부부가 함께 모으고 아끼는 절약 — 폰에 먼저 저장하고, 원할 때 **가족 방**을 만들어 배우자와 실시간으로 함께 쓰는 가계부입니다.
설치형 웹앱(PWA)이라 홈 화면에 앱처럼 추가되고, 인터넷이 없어도 기록·결산이 됩니다.

- 기록: 지출/수입 · 분류 · 결제수단 · 고정비 · 누가 기록했는지
- 내역: 날짜별 목록, 카드로 들어온 항목을 눌러 분류·메모·입력자를 바로 고치기
- 결산: 월/분기/반기/연 단위 수입·지출·순액, 분류별 비중, 일별·월별 흐름, CSV 내보내기
- 가족 방(선택): **버튼 한 번**으로 부부 공유 장부 생성 — 배우자는 초대 링크만 열면 설정 없이 합류
- 카드문자 자동입력(선택 · 갤럭시): 카드 결제 문자를 받으면 금액·가맹점·분류를 읽어 **장부에 자동으로 기록**

## 쓰는 법 (혼자, 30초)

1. `https://archidude-glitch.github.io/Akkiza/` 를 폰 브라우저로 엽니다.
2. Chrome은 ⋮ → **앱 설치**, iPhone Safari는 공유 → **홈 화면에 추가**.
3. 바로 기록하면 이 폰(IndexedDB)에 저장됩니다. 계정·설정은 필요 없습니다.

## 부부가 함께 (선택 · 10초)

설정 탭 → **👨‍👩‍👧 가족 방 만들기 (부부 공유)** → **[가족 방 만들기]** 한 번.

| 단계 | 하는 일 |
| --- | --- |
| 1 | **가족 방 만들기** — 24자리 난수 방 ID(`roomId`)가 만들어지고, 이 폰의 기록이 그대로 올라갑니다. |
| 2 | **초대 링크 공유** — `https://archidude-glitch.github.io/Akkiza/#room=<roomId>` 가 만들어집니다. 카톡·문자로 보내세요. |
| 3 | **배우자는 링크만 열면 끝** — 앱이 열리고 "누구로 기록할까요?"만 고르면 같은 장부에 합류합니다. |

구글 로그인, 구글 시트 사본, Apps Script 배포, MacroDroid 웹훅 — **모두 필요 없습니다.**

### 어떻게 동작하나

- 저장 구조: `rooms/{roomId}` (방 정보·구성원) + `rooms/{roomId}/transactions/{id}` (기록 1건 = 문서 1건)
- 실시간: Firestore `onSnapshot` 으로 상대 폰의 추가·수정·삭제가 바로 반영됩니다.
- 오프라인: 이 폰 IndexedDB에 먼저 저장하고 `outbox` 에 남겨 두었다가, 연결되면 자동으로 올립니다.
- 충돌: `updated_at`(수정 시각)이 더 새로운 쪽을 남깁니다. 삭제는 `is_deleted = 1` 로 이력을 남깁니다.
- 백업: 결산 탭 **CSV 내보내기**로 언제든 엑셀/시트로 뺄 수 있습니다.

### 안전장치 (Firestore 보안 규칙)

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /rooms {
      allow list: if false;                      // 방 목록 훑기 금지
    }
    match /rooms/{roomId} {
      allow get, create, update: if roomId.size() >= 20;   // 방 ID를 아는 기기만
      allow list, delete: if false;
      match /transactions/{txId} {
        allow read, write: if roomId.size() >= 20;
      }
    }
  }
}
```

- 방 ID는 `crypto.getRandomValues` 로 만든 24자리(약 118비트) 난수라 추측이 사실상 불가능합니다.
- 방 목록 조회(`list`)는 막혀 있어, 남이 다른 가족의 장부를 찾아볼 수 없습니다.
- 초대 링크를 아는 사람은 그 장부를 읽고 쓸 수 있습니다. 링크는 가족에게만 보내세요.
- `firebaseConfig` 의 `apiKey` 등은 Firebase 설계상 공개 값이며, 실제 보호는 위 규칙이 담당합니다.

## 카드 결제 문자 자동입력 (갤럭시 · 3단계)

설정 탭 → **📱 결제문자 자동입력 설정** → 단계별 마법사.

| 단계 | 하는 일 |
| --- | --- |
| 1 | **MacroDroid 설치(무료)** — Play 스토어에서 설치하고 문자(SMS) 권한을 허용 |
| 2 | **규칙 만들기** — [+ 매크로 추가] → 트리거 `문자(SMS) 수신` → 동작 `웹 요청(HTTP 요청)` · POST · `application/json` |
| 3 | **주소·본문 붙여넣기** — 3단계 칸에 **내 웹훅 주소**를 넣으면(이 기기에만 저장) 앱이 그 주소와 `{"room":"<내 방>","who":"<입력자>","text":"[sms_message]"}` 를 보여 줍니다. MacroDroid에 붙여넣고 **[연결 테스트]** 로 확인 |

- **웹훅 주소는 앱에 들어 있지 않습니다.** 쓰는 사람이 자기 Google 계정에 Apps Script 웹 앱을 하나 배포해 그 `/exec` 주소를 넣습니다. 이 저장소에는 어떤 웹훅 서버 주소도, 남의 방 ID도 들어 있지 않습니다.
- 입력한 주소는 폰의 IndexedDB(`sms_webhook`)에만 들어가고 어디로도 전송되지 않습니다.
- 문자 파서는 하나·신한·삼성·현대·KB국민·롯데·우리·NH농협·BC·IBK·카카오뱅크·토스뱅크·카카오페이·네이버페이·페이코·씨티 등 국내 카드사 승인/취소 문자 35종으로 검증되었습니다.
- 광고·인증번호(OTP)·결제예정·잔액 안내는 자동으로 건너뛰고, 같은 문자가 두 번 와도 한 번만 기록합니다.
- 취소 문자는 최근 30일의 같은 금액 승인 기록을 찾아 감춥니다(못 찾으면 `[취소]` 음수 기록).
- **[연결 테스트]** 는 샘플 문자를 실제로 보냈다가 바로 지우므로 장부에 아무것도 남지 않습니다.

## 구조

```
index.html            화면
style.css             스타일(라이트/다크)
db.js                 IndexedDB 저장소 (tx / meta / outbox) — 혼자 쓸 때의 원본
sync.js               Firebase Firestore 실시간 공유 (방 만들기·초대·onSnapshot·outbox)
wizard.js             가족 방 만들기 한 단계 화면
sms.js                결제문자 자동입력 설정 마법사(3단계 · MacroDroid)
sw.js / manifest      오프라인 캐시 · 설치 정보
icons/                앱 아이콘
```

Firebase JS SDK(compat v10)는 `sync.js` 가 필요할 때 `gstatic.com` 에서 불러옵니다.
방을 만들지 않으면 SDK도 내려받지 않습니다.

## 배포 (GitHub Pages)

`main` 브랜치 루트를 그대로 올리면 됩니다. Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)`.
`.nojekyll` 이 있어 밑줄로 시작하는 파일도 그대로 제공됩니다.
저장소 이름이 `Akkiza`라서 주소(`https://archidude-glitch.github.io/Akkiza/`)는 그대로이고, 앱에 보이는 이름만 **MoaDude** 입니다.

## 버전

- v2.1.1 — 카드문자 웹훅 주소 기본값을 없앴습니다(쓰는 사람이 3단계에서 자기 웹훅 주소를 넣고 이 기기에만 저장).
- v2.1.0 — **카드 결제 문자 자동입력(MacroDroid)** 추가. 설정에 3단계 마법사(설치 → 규칙 → 주소·본문 붙여넣기 + 연결 테스트).
- v2.0.0 — 구글 시트 + Apps Script 공유를 **Firebase Firestore 가족 방**으로 교체. 방 만들기 1단계, 초대 링크 `#room=`, 실시간 동기화.
- v1.0.x — MoaDude 리브랜딩, 새 아이콘, 구글 시트 연동(4단계 마법사).

## 라이선스

개인용으로 만든 앱입니다. 자유롭게 사본을 만들어 쓰세요.
