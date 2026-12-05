# MoaDude · 가족 공유 가계부

부부가 함께 모으고 아끼는 절약 — 폰에 먼저 저장하고, 원할 때만 가족의 구글 시트와 연결하는 가계부입니다.
설치형 웹앱(PWA)이라 홈 화면에 앱처럼 추가되고, 인터넷이 없어도 기록·결산이 됩니다.

- 기록: 지출/수입 · 분류 · 결제수단 · 고정비 · 누가 기록했는지
- 내역: 날짜별 목록, 카드로 들어온 항목을 눌러 분류·메모·입력자를 바로 고치기
- 결산: 월/분기/반기/연 단위 수입·지출·순액, 분류별 비중, 일별·월별 흐름, CSV 내보내기
- 가족 연동(선택): 구글 시트 한 장을 우리 집 장부로 — 배우자·가족과 같은 장부를 함께 씁니다

## 쓰는 법 (혼자, 30초)

1. `https://<아이디>.github.io/Akkiza/` 를 폰 브라우저로 엽니다.
2. Chrome은 ⋮ → **앱 설치**, iPhone Safari는 공유 → **홈 화면에 추가**.
3. 바로 기록하면 이 폰(IndexedDB)에 저장됩니다. 시트·계정 설정은 필요 없습니다.

## 가족과 함께 (선택 · 4분)

설정 탭 → **👨‍👩‍👧 가족 추가 (구글 시트 연동)** 을 누르면 4단계 마법사가 열립니다.

| 단계 | 하는 일 |
| --- | --- |
| 1 | **구글 시트 사본 만들기** — [MoaDude 장부 템플릿](https://docs.google.com/spreadsheets/d/19nYCMeI3tGZf0H2gqNhCcUsT1ZpAqxYu0fXqJtz0e90/copy) 사본이 내 드라이브에 저장됩니다. |
| 2 | **Apps Script 코드 복사 & 배포** — 이 가구 전용 토큰(`akkz_…`)이 들어간 코드를 원터치 복사 → 시트의 확장 프로그램 → Apps Script 에 붙여넣고 배포(웹 앱 · 실행: 나 · 액세스: 모든 사용자). |
| 3 | **웹 앱 URL 연결 & 초대** — `…/exec` 주소를 붙여넣고 연결 테스트. 성공하면 **초대 링크**(`#connect=…`)가 만들어져 배우자·가족에게 보낼 수 있습니다. |
| 4 | **(선택) 카드 문자 자동입력** — 갤럭시 MacroDroid에서 쓸 웹훅 URL·JSON 본문 복사와 3줄 안내. |

초대 링크를 받은 가족은 앱을 열고 **누구로 기록할지**만 고르면 같은 장부에 합류합니다.

### 시트 규격

`거래` 탭 A~K: `id · 날짜 · 구분 · 금액 · 유형 · 결제수단 · 고정비 · 입력자 · 메모 · 수정일시 · 삭제`
`월별 · 분기별 · 반기별 · 연간` 탭은 `전체 − 삭제` SUMIFS/COUNTIFS 로 자동 집계되고, `설정` 탭에 건수와 안내가 있습니다.
앱은 시트에서 **2026-01-01 이후** 내역만 불러옵니다.

### 카드 문자(MacroDroid) 본문

```json
{"token":"akkz_…","action":"sms","who":"나","text":"[sms_message]"}
```

`Content-Type: text/plain` 으로 POST 하면 됩니다. 광고·인증번호·잔액 안내는 무시하고,
승인 문자만 지출 한 줄로 남기며, 취소 문자는 최근 승인 행을 찾아 삭제 표시합니다.

## 이 저장소에 없는 것 (일부러)

공개 저장소이므로 **개인 웹 앱 URL과 토큰은 코드에 넣지 않았습니다.** 토큰은 마법사가 그때그때
만들어 이 폰에만 저장하고, 시트를 연결할 때만 Apps Script 코드에 넣어 복사합니다.

## 구조

```
index.html            화면
style.css             스타일(라이트/다크)
db.js                 IndexedDB 저장소 (tx / meta / outbox)
sync.js               구글 시트 연동 (ping · list · upsert/delete · outbox)
wizard.js             가족 추가 4단계 마법사
apps_script.gs        시트에 붙여넣는 Apps Script 원문 (TOKEN 은 __AKKIZA_TOKEN__ 자리표시자)
sw.js / manifest      오프라인 캐시 · 설치 정보
icons/                앱 아이콘
```

## 배포 (GitHub Pages)

`main` 브랜치 루트를 그대로 올리면 됩니다. Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)`.
`.nojekyll` 이 있어 밑줄로 시작하는 파일도 그대로 제공됩니다.
저장소 이름이 `Akkiza`라서 주소(`https://<아이디>.github.io/Akkiza/`)는 그대로이고, 앱에 보이는 이름만 **MoaDude** 입니다.
(IndexedDB `akkiza`, `akkiza_v1` 키, Apps Script `service: "akkiza"`, `akkz_` 토큰 접두사는 이미 배포된 데이터·시트와 호환되도록 일부러 바꾸지 않았습니다.)

## 라이선스

개인용으로 만든 앱입니다. 자유롭게 사본을 만들어 쓰세요.
