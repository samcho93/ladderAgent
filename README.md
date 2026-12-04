# LadderAgent — 프롬프트 기반 MELSEC 래더 생성 에이전트

입출력(I/O) 정보와 동작 조건을 한국어로 설명하면 **미쓰비시 MELSEC PLC 래더 프로그램**을 만들어 주는 웹 앱입니다.
만든 래더는 편집기에서 바로 고칠 수 있고, **내장 시뮬레이터** 또는 **SamPLC 시뮬레이터(플러그인)** 로 동작을 확인한 뒤
GX Works2 로 가져갈 수 있는 형식으로 내보냅니다.

```
┌──────────────┬────────────────────────────────┬──────────────────┐
│ 프롬프트      │ 래더 편집기 / 니모닉 / SamPLC    │ I/O 할당표         │
│ (에이전트 대화) │ (모니터: 통전 접점·코일 표시)     │ (입력 조작, 출력 램프) │
└──────────────┴────────────────────────────────┴──────────────────┘
```

## 주요 기능

### 1. 프롬프트 → 래더 (에이전트)
- Claude(`claude-opus-5-5`)가 I/O 할당표 + MELSEC 니모닉(IL) + 설명을 **구조화된 JSON** 으로 생성합니다.
- 생성 결과를 앱이 직접 **검증**(니모닉 파싱, 이중 코일, 잘못된 디바이스)하고, 문제가 있으면 에이전트에게 오류를 돌려주어
  **최대 2회 자동 수정**합니다.
- 대화를 이어가며 수정할 수 있습니다: "정지 후 3초 뒤 램프 소등 추가", "X3 을 비상정지로 추가" 등. 현재 I/O 표와 프로그램이 매번 함께 전달됩니다.
- 기본 I/O 는 SamPLC 기본 구성과 같은 **Q03UDVCPU + QX41(X0~X1F) + QY41P(Y20~Y3F)** 입니다. FX 계열을 지정하면 8진 주소를 씁니다.
- Claude 연결은 **Claude API(브라우저 키)**, **Claude CLI(로컬 브리지, 구독 로그인)**, **Claude API(로컬 브리지, 서버 키)** 중 선택합니다 (아래 [Claude 연결 방식](#claude-연결-방식)).
- 연결이 없으면 **규칙 기반 간이 생성기**(자기유지·지연 타이머·니모닉 직접 붙여넣기)로 동작합니다.

### 2. 래더 편집기 (가운데)
- GX Works 스타일 표시: 왼쪽/오른쪽 모선, a/b 접점, 상승/하강 펄스, 비교 접점, 코일, 응용 명령 박스, 디바이스 코멘트, 스텝 번호
- 접점 선택 → 종류/디바이스 변경, 직렬(앞/뒤)·병렬(OR) 추가, 출력 분기 추가, 삭제 (`F5` 직렬, `Shift+F6` 병렬, `Del` 삭제)
- 회로 설명 편집, 회로 이동/삭제, 회로 단위 니모닉 편집, 전체 니모닉 탭에서 직접 편집 → 래더 변환
- 실행 취소/다시 실행 (`Ctrl+Z` / `Ctrl+Y`), 브라우저 자동 저장

### 3. I/O 할당표 (오른쪽)
- 입력(X)·출력(Y)·내부(M)·타이머(T)·카운터(C)·데이터(D) 이름/설명 편집
- 시뮬레이션 중 입력은 **토글(유지형)** 또는 **PB(누르는 동안 ON)** 로 조작, 출력은 램프, T/C/D 는 현재값 표시
- 프로그램에서 쓰지만 표에 없는 디바이스 / 표에 있지만 안 쓰는 디바이스 경고

### 4. 시뮬레이션 패널 (2D 기구)
래더 아래의 **시뮬레이션 패널**에 기구를 놓고 I/O 에 연결해 동작을 확인합니다. 내장 시뮬레이터와 SamPLC 어느 쪽으로 실행해도 같은 패널이 동작합니다.

| 기구 | 연결 | 동작 |
|---|---|---|
| 푸시버튼 | 입력 X | 누르는 동안 ON (b접점 배선이면 반대) |
| 셀렉터 스위치 · 비상정지 | 입력 X | 클릭할 때마다 전환 / 눌림 유지(래치) |
| 센서(수동) | 입력 X | 클릭으로 공작물 감지 ON/OFF |
| 램프 · 부저 | 출력 Y | 점등(색 선택) / 경보 표시 |
| 모터 | 출력 Y(정)·Y2(역) | 회전 방향 표시, 동시 ON 이면 충돌 경고 |
| 숫자 표시기 | D · C | 현재값 표시 (내장 시뮬레이터) |
| 단동 실린더 | 전진 SOL(Y), 전진끝·후진끝 센서(X) | SOL ON 이면 전진, OFF 면 스프링 복귀 |
| 복동 실린더 | 전진 SOL·후진 SOL(Y), 전진끝·후진끝 센서(X) | 더블 솔레노이드: 양쪽 OFF 면 위치 유지 |

- 에이전트가 래더와 함께 **패널 구성(devices)** 도 만듭니다. 없으면 I/O 이름(PB, 램프, "B 실린더 전진 SOL", "실린더A 전진끝 LS" …)으로 **자동 구성**합니다.
- [편집]으로 기구 추가·삭제·주소 변경, 실린더 행정 시간 설정. 구성은 프로젝트에 함께 저장됩니다.
- 기구는 드래그해서 원하는 위치로 옮길 수 있습니다(버튼·스위치는 이름표 부분을 잡고 끌기, 편집 중에는 어디든). [정렬]을 누르면 차례대로 다시 배치합니다.

### 5. 시뮬레이션 엔진
| 엔진 | 설명 |
|---|---|
| 내장 시뮬레이터 | 10ms 스캔, 타이머 100ms 단위, 카운터, SET/RST, PLS/PLF, ALT, MOV·INC·DEC·사칙연산·ZRST·FMOV, 비교 접점, SM400/SM402/SM412 등 |
| **SamPLC 시뮬레이터** | [samPLC](https://github.com/samcho93/samPLC) 를 iframe 으로 붙여 `postMessage` 브리지(`loadIL`, `setInputs`, `run`, `subscribe` …)로 래더를 전송·실행하고 X/Y 상태를 받아 모니터합니다. SamPLC 탭에서 SamPLC 자체 화면(래더 모니터, 디바이스 모니터)도 볼 수 있습니다. |

래더가 **생성되거나 편집되면 자동으로 SamPLC 래더에도 적용**됩니다 (SamPLC 탭의 [자동 적용], 탭 제목의 ⟳/✓ 표시). SamPLC 로 실행 중이면 새 래더로 다시 실행합니다.

SamPLC 주소는 설정(⚙)에서 바꿀 수 있습니다 (기본 `https://samcho93.github.io/samPLC/`).

### 6. 미쓰비시 PLC 적용 (내보내기)
- **PLC 타입**: I/O 할당표 위 목록에서 GX Works2 의 PLC 타입을 고릅니다 — QCPU(Q모드: 베이직·하이퍼포먼스·프로세스·이중화·유니버설), LCPU, FXCPU 62종. FXCPU 를 고르면 에이전트가 8진수 X/Y(X0~, Y0~)와 M8000 대 특수 릴레이를 쓰고, 내장 시뮬레이터도 M8000/M8002/M8011~M8014 를 흉내 냅니다.
- **[GX Works2에서 열기]** (상단 버튼, 브리지 1.5.0 이상) — .gxw 를 만들어 `문서\LadderAgent\<이름>.gxw` 에 저장하고 GX Works2(`MELSOFT\GPPW2\GD2.exe` 또는 .gxw 연결 프로그램)로 엽니다. GX Works2 를 찾지 못하면 탐색기로 파일 위치를 보여 줍니다. 설치 위치가 다르면 브리지 환경 변수 `GXWORKS2_EXE` 로 지정하세요.
- **GX Works2 프로젝트 (.gxw)** — 로컬 브리지(1.4.0 이상)가 [GXWorks Agent](https://github.com/Arienax/gxworks-agent)(AGPL-3.0)로 빈 템플릿 프로젝트의 MAIN 에 니모닉과 디바이스 코멘트를 써 넣습니다. GX Works2 에서 바로 열 수 있습니다.
  - 처음 한 번 GXWorks Agent MCP 패키지(약 371MB, GitHub 공식 릴리스 `v0.4.4-20261129`)를 `%LOCALAPPDATA%\LadderAgent\gxworks-agent` 에 내려받습니다(앱에서 확인 후 진행). LadderAgent 에 포함해 배포하지 않고 별도 프로그램으로 실행합니다.
  - 템플릿이 있는 CPU: **Q03UDV**, FX3U/FX3UC. 그 밖의 기종(브리지 1.7.0 이상):
    1. **이 PC 에 GX Works2 가 있으면** GXWorks Agent 가 그 기종으로 새 프로젝트를 만들고(처음 한 번, 1~2분), 이후에는 그 기종 템플릿으로 재사용합니다 (`C:\LadderAgent\gx\templates\gen`).
    2. **GX Works2 가 없거나 생성에 실패하면** 같은 계열 템플릿으로 만듭니다 — QCPU 유니버설(Q03UD 등)·LCPU → Q03UDV, FX3S/FX3G → FX3U.
       GX Works2 에서 **[프로젝트] → [PLC 타입 변경]** 으로 원래 기종을 고르면 프로그램과 코멘트가 그대로 옮겨집니다.
    3. 그 외(Q 베이직·하이퍼포먼스·프로세스·이중화, 구형 FX)는 GX Works2 가 있어야 하며, 없으면 명령 리스트 CSV 를 쓰세요.
  - GX Works2 가 없는 PC 에서도 파일은 만들어지지만 컴파일·코드 체크는 하지 않습니다. GX Works2 에서 열어 [변환/컴파일]로 확인하세요.
  - 작업 폴더는 `C:\LadderAgent\gx` 입니다 (GXWorks Agent 가 한글·긴 경로에서 실패해 짧은 영문 경로를 씀).
- **GX Works2 명령 리스트 CSV** (UTF-16, 탭 구분) — GX Works2 `프로젝트 → 읽기 → CSV` 로 가져오기
- **GX Works2 디바이스 코멘트 CSV**
- 니모닉 텍스트(.txt), I/O 할당표 CSV(엑셀), 프로젝트 저장/열기(`*.ladder.json`)

> 실제 장비에 적용하기 전에 반드시 배선(a/b 접점), 비상정지 회로(하드와이어), 인터록을 확인하세요. 생성된 프로그램은 설계 보조용입니다.

## 실행

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/ 정적 파일
```

## Claude 연결 방식

프롬프트 패널의 배지(또는 ⚙ 설정)에서 연결 방식을 고릅니다.

| 방식 | 필요한 것 | 특징 |
|---|---|---|
| **Claude API (브라우저)** | Anthropic API 키 | 브라우저가 API 를 직접 호출. 생성 진행(글자 수) 실시간 표시. 키는 이 브라우저 localStorage 에만 저장 |
| **Claude CLI (로컬 브리지)** | Claude Code CLI 설치 + 로그인, `npm run bridge` | 이 PC 의 `claude -p` 를 실행 → **Claude 구독 로그인 사용, API 키 불필요**. 대화는 CLI 세션(`--resume`)으로 이어짐 |
| **Claude API (로컬 브리지)** | 브리지 PC 의 `ANTHROPIC_API_KEY` 또는 `ant auth login` | 키를 브라우저에 두지 않고 서버 쪽에서 API 호출 |
| 오프라인 | 없음 | 규칙 기반 간이 생성 |

### 브리지 설치 (다른 PC 에서 사용)

1. 사이트를 열면 브리지를 자동으로 찾습니다. 없으면 왼쪽 위에 **⬇ 브리지 설치** 배너가 나타납니다.
2. `LadderAgentBridge.exe` 를 받아 **한 번 실행**합니다. (서명되지 않은 파일이라 "Windows의 PC 보호" 창이 뜨면 **추가 정보 → 실행**.
   백신 프로그램이 첫 실행 때 검사하느라 시작이 늦을 수 있습니다.)
   - `%LOCALAPPDATA%\LadderAgent` 에 자신을 복사하고, **Windows 로그인 시 자동 실행**과 `ladderagent://` 링크를 등록한 뒤 창 없이 실행됩니다.
   - 관리자 권한이 필요 없고(현재 사용자 레지스트리만 사용), Node.js 설치도 필요 없습니다.
3. 사이트가 브리지를 감지하면 API 키가 없을 때 **Claude CLI 로 자동 연결**합니다.
4. 이후에는 PC 를 켜면 브리지가 이미 실행 중이므로 사이트를 열자마자 바로 연결됩니다. 꺼져 있으면 배너의 **▶ 브리지 실행** 버튼(`ladderagent://start`)으로 켭니다.
5. **자동 업데이트(1.6.0 이상)**: 브리지가 시작 20초 뒤와 6시간마다 사이트의 `download/version.json` 을 확인해, 새 버전이 있으면
   exe 를 받아(크기·SHA-256 확인) 스스로 교체·재시작합니다. 사이트를 열었을 때 브리지가 구버전이면 즉시 업데이트를 요청합니다.
   1.5.0 이하는 이 기능이 없어 배너의 **⬇ 브리지 업데이트** 로 한 번만 새 파일을 받아 실행하면 됩니다. 끄려면 환경 변수 `LADDERAGENT_NO_AUTOUPDATE=1`.
6. 제거: 설정(⚙) → **브리지 제거**, 또는 `LadderAgentBridge.exe --uninstall`. 로그는 `%LOCALAPPDATA%\LadderAgent\bridge.log`.

- Claude CLI 모드를 쓰려면 그 PC 에 Claude Code 가 설치·로그인되어 있어야 합니다 (PowerShell: `irm https://claude.ai/install.ps1 | iex` 후 `claude` 실행).
- macOS/Linux: `ladderagent-bridge.cjs` 를 받아 `node ladderagent-bridge.cjs` 로 실행합니다 (Node.js 20 이상).
- 브라우저는 보안상 파일을 받아서 **스스로 실행할 수 없기 때문에**, 처음 한 번의 실행은 사용자가 해야 합니다.

### 로컬 브리지 실행 (개발)

```bash
npm install
npm run bridge                       # http://127.0.0.1:18787
# 포트 변경: PORT=18788 npm run bridge   (앱 설정의 브리지 주소도 같이 변경)
# CLI 경로 지정: CLAUDE_BIN=/path/to/claude npm run bridge
# 서버 API 모드: ANTHROPIC_API_KEY=sk-ant-... npm run bridge
```

- 배포된 웹 앱(`https://samcho93.github.io/ladderAgent/`)에서도 로컬 브리지에 연결됩니다 (CORS + Private Network Access 허용).
- 브리지는 `127.0.0.1` 에서만 열리고, 허용된 출처(localhost, samcho93.github.io, `ALLOWED_ORIGINS`)의 요청만 받습니다.
- CLI 는 **도구 없이**(`--tools ""`), MCP·사용자 설정을 불러오지 않고(`--strict-mcp-config --setting-sources ""`), 전용 임시 폴더에서 실행되어 텍스트 생성만 합니다.
- CLI 모드는 프로세스 시작 시간 때문에 요청당 수십 초~1분 정도 걸립니다.
- 점검: 브리지 실행 후 `node bridge/test-cli.mts` (서버 API 모드는 `MODE=api node bridge/test-cli.mts`).

> 브라우저 API 모드는 `dangerouslyAllowBrowser` 로 키를 브라우저에서 사용합니다. 개인용 도구이므로 공유 PC 에 키를 저장하지 마세요.

## 구조

```
src/
  App.tsx                  화면 구성, 에이전트 흐름(생성 → 검증 → 자동 수정), 시뮬레이션 제어, 파일 입출력
  agent/claude.ts          Claude API 호출 (구조화 출력 JSON 스키마, 시스템 프롬프트) + 로컬 브리지 클라이언트
  agent/rules.ts           오프라인 규칙 기반 생성기
bridge/
  server.mjs               로컬 브리지 (Claude CLI `claude -p --json-schema` / 서버 쪽 Claude API)
  test-cli.mts             브리지 점검 스크립트
  build-exe.mjs            배포 파일 빌드 (Windows 단일 실행 파일 LadderAgentBridge.exe, 단일 스크립트 .cjs)
  ladder/model.ts          래더 모델(직렬/병렬 트리 + 출력 분기), 니모닉 ⇄ 래더 변환, GX Works2 CSV
  ladder/layout.ts         트리 → 그리드 배치
  ladder/sim.ts            내장 스캔 시뮬레이터
  sim/samplc.ts            SamPLC iframe 브리지 클라이언트
  components/              ChatPanel · LadderEditor · IOTable
```

MELSEC, GX Works2 는 미쓰비시전기의 상표입니다.
