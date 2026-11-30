# RFC-261130-runtime-neutral-enforcement: 하네스C 규칙을 어떤 LLM 에이전트에서도 같게 집행하려면 규칙마다 어느 강제 지점(구조·권한·게이트·훅·지시)에 두어야 하나

- 상태: Concluded
- 작성: Claude Code(Opus 5.5) · 담당 mathjjang · 2026-11-30
- 타임박스: 1주 (2026-12-07까지) — 2026-11-30 결론
- 질문: 훅이 없는 런타임(예: Continue + 사내 LLM 게이트웨이)에서도 하네스C가 Claude Code와 같은 수준으로 집행되려면, 훅과 게이트를 각각 어떤 규칙에 어떻게 두어야 하나

> RFC는 결정·구현 전 선행 탐구다. 재현 코드·원문은 이 폴더의 `evidence/`에. 결론이 나면 ADR 또는 FDR이 이 RFC를 인용한다. 연구를 위한 연구는 하지 않는다.

## 1. 배경과 불확실성

- AGENTS.md는 "쓰기 전 훅은 Claude Code에만 있다 — 다른 런타임은 pre-commit 게이트만이니 규칙을 커밋 전 스스로 점검한다"로 런타임 차이를 덮고 있다. 스스로 점검은 "사람(에이전트)이 읽어야 지켜지는 규칙"이라 §9 기준으로 미완성이다.
- 적용 프로젝트에서 Codex·Gemini·Continue(사내 LLM 게이트웨이 연동)를 쓰려는 요구가 생겼다. 방법론은 어떤 LLM 에이전트에서도 같게 적용되어야 한다.
- 처음 떠올린 안은 "훅이 없는 에이전트용 훅을 우리가 만든다"였다. 그러나 훅은 에이전트 루프 안의 가로채기 지점이 있어야 끼울 수 있고, 다른 강제 지점(구조·파일 권한·게이트)이 더 런타임 중립일 수 있다 — "게이트 다음은 훅"이 정답인지부터가 불확실했다.

### 1-1. 규칙 × 지금의 집행 수단 (코어 v0.4.15 전수)

| # | 규칙 | 훅 | 게이트 (로컬 pre-commit · `work.mjs` / 서버 CI) | 훅 없는 런타임에서 |
|---|---|---|---|---|
| R1 | main에 제품 코드 직접 커밋 금지 · 브랜치=기록 · FDR scope | — | `check-branch-record` / CI ⑤ | 같다 |
| R2 | 임시 파일·`docs/`·`rules/` 폴더 고정 | `guard-scratch` | `check-clutter` · lint ⑬ / CI ⑥ | 커밋 전 미추적 잡동사니는 남고, **다음 사람의 finish**(work.mjs `clean()`)에서 걸린다 |
| R3 | 참조 저장소 읽기 전용 | `guard-reference` | lint ⑧은 gitignore·미추적만 — **쓰기 자체는 게이트 없음** | **무방비** — 참조 저장소는 별도 git이라 개발 저장소 게이트가 못 본다 |
| R4 | external 협업 저장소: writable 폴더만 · 개발 ID·경로·원가·공수를 쓰지 않음 | `guard-reference` | **없음** — `collab-skeleton`에 게이트가 없다 | **무방비** — 외부 조직에 새면 되돌릴 수 없다 |
| R5 | 리뷰어·테스터는 제품 코드를 고치지 않는다 | `guard-role-write`(에이전트 정의) | CI ⑦ 리뷰어≠작성자 · ⑧ 판정 뒤 제품 코드 → 무효 | 사후로 잡힌다 |
| R6 | 리뷰 판정·risk high 사인오프 | — | CI ⑦ | 같다 |
| R7 | 생성물·코어 사본 손 편집 금지 · BOM | — | lint ①⑥⑫ · `build-index --check` · `harness-build --check` / CI ①~③ | 같다 |
| R8 | 닫힌 기록 잔존 브랜치 · 활성 scope 겹침 · 핸드오프 상태 | — | lint ⑪⑭⑮ | 같다 |
| R9 | 셸 검색에서 `.worktrees/`·`.scratch/` 제외 | `guard-search`(명령 재작성) | — (규칙이 아니라 편의) | 잘못된 검색 결과 위험 |
| R10 | 세션 시작 카드 | SessionStart `harness-status` | — | AGENTS.md 「가장 먼저 2」 문장뿐 |
| R11 | session-log 4줄 | Stop `check-session-log`(report) | — | 없음 |
| R12 | Remote Control 모바일 모드 | UserPromptSubmit | — | Claude 전용 기능 — 범위 밖 |
| G0 | (게이트 자신) pre-commit이 켜져 있다 | — | **없음** — `core.hooksPath`는 README의 손 설정 1줄, 꺼져 있어도 아무도 모른다 | 서버 CI만 남는다 |

훅만으로 집행되는 규칙은 R3·R4(강제)와 R9~R11(편의·보고)이다. 게이트 쪽에도 G0 구멍이 있다.

## 2. 조사·실험 (spike)

| # | 무엇을 | 어떻게 (명령·출처) | 결과 원문 | 판정 |
|---|---|---|---|---|
| 1 | 런타임별 쓰기 전 훅 존재·도입 시기 | 공식 문서·변경 기록 검색 (아래 출처) | Claude Code 2025 중반(날짜 미확인) · Cursor 1.7 2025-10 무렵 베타 · Gemini CLI v0.26 2026-01 · Codex v0.114 시작·종료만 → v0.117(2026-02~03) 도구 이벤트 → v0.124(2026-04) 안정 → 0.145 기본 켜짐 · Continue 훅 없음 | 훅은 1년 안에 퍼진 기능 |
| 2 | 훅 공통 표준 | 교차 런타임 표준 검색 | 지시 문서는 AGENTS.md로 수렴, 훅 표준 없음. Gemini CLI 문서: "replaced by Antigravity CLI on June 18th, 2026" | 표준 없음 · 런타임 자체도 바뀐다 |
| 3 | 훅 fail-open | Cursor 포럼 · Cursor·Gemini 공식 문서 | Cursor "Other exit codes - Hook failed, action proceeds (fail-open by default)" · Gemini 0·2 외 종료 코드는 경고만 하고 진행 | 훅은 기본이 fail-open |
| 4 | 코어 훅 판정의 런타임 의존 | `.claude/hooks/*.mjs` 읽기 | 판정 함수(`judge`) export · 의존은 입출력 형식·등록 위치뿐 · `write-targets.mjs`: 변수 전개·`node -e` 내부 쓰기는 못 잡음 | 어댑터로 이식 가능 |
| 5 | 사내 LLM 게이트웨이 문서 | 연동 문서 페이지 | JS 렌더링이라 본문을 못 읽음 | 미확인(§4) — 결론에 영향 없음 |
| A | 파일 권한으로 참조 체크아웃 잠그기 (Windows) | `evidence/spike/A-readonly-windows.txt` | `attrib +R`: 수정 차단 · 생성 허용 · pull 됨 · pull 뒤 속성 사라짐 / `icacls /deny (W,D,DC)`: 수정·생성·셸 리다이렉션 모두 차단 · **pull도 실패**(exit 128) · 풀고 pull하면 정상 | ACL 잠금은 런타임 무관하게 쓰기 전에 막는다 — 갱신은 「풀기→pull→잠그기」 스크립트가 필요 |
| B | 참조 저장소 오염 검사 비용 | 실제 중첩 참조에서 `git -C <ref> status --porcelain` | 0줄 · 0.165s | 게이트·세션 카드에 넣어도 비용 무시 |
| C | 런타임별 형식 | `evidence/runtime-formats.md` | Codex PreToolUse 응답이 **Claude와 같은 모양**(`hookSpecificOutput.permissionDecision`) · 편집 도구는 `apply_patch`(패치 본문) · 프로젝트 훅은 신뢰 승인 필요 / Cursor `preToolUse` `permission` · 신뢰 필요 · `failClosed` 설정 / Gemini `decision` · 도구 `write_file`·`replace`·`run_shell_command` | 판정 코어 + 형식 어댑터로 이식 가능 |
| C' | 런타임 선언형 권한 | 같은 파일 | Claude `permissions.deny` `Edit(<경로>/**)`(Bash 우회 가능) · **Codex 권한 프로필 `"<경로>" = "read"` — 샌드박스(OS)가 집행** · Gemini 정책 엔진 argsPattern — **Workspace tier 비작동**(#18186) | Codex는 훅보다 선언형 권한이 강하다 · Gemini는 저장소로 배포 불가 |
| D | 훅 없는 런타임(Continue) | 같은 파일 | 훅 없음 · IDE 도구 정책은 "stored locally per user"(config 키 없음) · CLI 권한도 `~/.continue/` 사용자 단위 | MCP 대체·도구 제외는 저장소로 배포할 수 없다 → 방법론 표준이 될 수 없다 |
| E | 미추적 잡동사니·session-log를 런타임 밖에서 | `work.mjs`·`harness-status.mjs`·`check-session-log.mjs` 읽기 | `work.mjs:59 clean()` · finish(fdr) 병합 뒤 본 트리가 더러우면 실패 · `harness-status.mjs:90`이 `check-clutter --report` 호출 · session-log는 Stop 훅에서만 | 둘 다 `work.mjs`·세션 카드로 옮길 수 있다 |

| F | 훅 없는 런타임에 "우리 훅" 끼우기 (Continue 2.0.0) | 확장 번들 직접 읽기 `evidence/continue-setup.md` · spike MCP 서버 `evidence/spike/F-continue-mcp/` | **가로채기 지점은 없지만 도구를 바꿔 끼울 수 있다**: ① 루트 AGENTS.md를 항상 적용 규칙으로 읽는다 ② 저장소 `.continue/mcpServers/*.yaml`을 불러오고 cwd 생략 시 워크스페이스 루트 ③ 모델 `chatOptions.toolOverrides.<도구>.disabled`가 내장 도구를 모델에 보내기 전에 뺀다 — 파일 설정이라 PC마다 스크립트로 넣을 수 있다. spike MCP(코어 훅을 Claude 형식 입력으로 그대로 호출) 9건: 허용 3·거부 4(참조 쓰기·참조로 리다이렉션·임시 이름·`docs/` 새 폴더)·명령 재작성 1 기대대로, `node -e` 내부 쓰기 1건 통과 → 직후 게이트 B가 `?? spikeF2.txt`로 잡음 | **실현 가능** — 판정 코드 하나, 입구만 MCP. PC 설정 1회(내장 쓰기 도구 6개 끄기) |
| G | 사내 중계(BYOK) 모델로 판정 거부가 **지켜지는가** — VS Code 내장 채팅 · Kilo Code | 적용 프로젝트 worktree spike 2건([vscode-hook-deny](https://github.com/mathjjang/deepcostudio-v1/tree/main/docs/research/RFC-261130-vscode-hook-deny) · [kilo-hook-deny](https://github.com/mathjjang/deepcostudio-v1/tree/main/docs/research/RFC-261130-kilo-hook-deny)) · 장치 `evidence/spike/G-runtime-deny/` · 시험 전용 카나리아(모델이 모르는 문자열이면 거부)와 생성 시각 비교 | **VS Code 1.145.2 Local 하네스**: 훅은 매 호출 불림(입력 snake_case · 도구 `read_file`·`create_file`·`apply_patch`·`run_in_terminal` · 경로 `filePath` 절대 경로) 그러나 거부 뒤 `apply_patch`·`create_file`·터미널 모두 실행(71ms~11초 뒤 생성) / **Kilo Code 7.8.40**(CLI, 같은 엔진): `write`·`edit`·`bash`·하위 에이전트 `bash` 모두 거부 시 실행 안 됨, 대조 명령은 실행 · 저장소 `.kilo/plugin/` 자동 로드 확인 | **불리는 것 ≠ 지켜지는 것.** Kilo는 집행 수단, VS Code 내장 채팅은 경보만 |

### 2-1. 훅과 게이트의 쓰임새 비교

| 기준 | 훅 (런타임 PreToolUse류) | 게이트 (pre-commit · `work.mjs` · CI) |
|---|---|---|
| 걸리는 시점 | 도구 호출 직전 — 파일이 생기기 **전** | 커밋 직전(로컬) · PR/병합 직전(서버) — 파일이 생긴 **뒤** |
| 무엇을 보고 판정하나 | **의도** — 도구 이름·인자·셸 명령 문자열 | **결과** — 스테이징·브랜치 diff, 실제 파일 상태 |
| 판정 정확도 | 셸 문자열 해석이라 누락이 있다(변수 전개·`node -e`·스크립트 내부 쓰기) | 실제 바뀐 파일을 보므로 누락이 없다 |
| 런타임 의존 | 큼 — 런타임마다 이벤트·형식·설정 위치·켜는 법이 다르고, 없는 런타임도 있다 | 없음 — git·CI만 있으면 어떤 에이전트·사람에게도 같다 |
| 실패할 때 | 기본 fail-open(Cursor·Gemini) — 훅이 죽으면 통과 | fail-closed — 스크립트가 죽으면 커밋이 막힌다 |
| 우회 | 훅 끄기 · 신뢰 미승인(Codex·Cursor) · 훅 없는 런타임 | 로컬: `--no-verify`·`core.hooksPath` 미설정 / 서버: 불가 |
| 배포 | 사용자·런타임마다 설정과 신뢰 승인 | 로컬 `core.hooksPath` 1회 · CI는 저장소에 한 번 |
| 피드백 속도 | 즉시 | 늦음 — 작업이 쌓인 뒤 한꺼번에 |
| 실패 비용 | 작다 — 한 동작만 거절 | 크다 — 여러 파일을 되돌리거나 옮겨야 |
| 실행 비용 | 매 도구 호출마다 | 커밋·PR마다 1회 |
| 할 수 있는 일 | 거부·질의·**명령 재작성**·**문맥 주입** | 거부 — 대신 전체 diff·생성물 신선도·리뷰 판정·커밋 범위처럼 **결과 전체**가 필요한 검사 |
| 못 하는 일 | 결과 전체 검사 | 쓰기 전 차단 · 커밋하지 않는 오염(미추적 파일 · **다른 git 저장소**) |
| 알맞은 규칙 | 되돌리기 비싼 쓰기를 미리 막기, 행동 교정, 편의 | 규칙의 최종 판정 — 사람·어느 런타임이든 같아야 하는 것 |
| 하네스C 안의 자리 | 조기 경보 · 편의(선택) | 집행 하한(필수) |

둘은 대체 관계가 아니다. 게이트는 "무엇이 바뀌었나"로 판정하는 법이고, 훅은 "무엇을 하려 하나"로 판정하는 조기 경보다. 게이트가 닿지 않는 곳(커밋하지 않는 파일·다른 저장소)은 훅이 아니라 **게이트를 넓히거나 구조·파일 권한**으로 덮는다.

### 2-2. 강제 지점 전체 (런타임 의존이 작은 순)

| 강제 지점 | 런타임 의존 | 쓰기 전 차단 | 우회 |
|---|---|---|---|
| 구조 — 위반이 불가능하게 배치 | 없음 | 예 | 거의 없음 |
| 파일시스템 권한 — ACL·chmod (실측 A) | 없음 | 예 | 사람이 풀어야 |
| 서버 게이트 — CI·브랜치 보호 | 없음 | 아니요 | 불가 |
| 로컬 게이트 — pre-commit·`work.mjs` | 없음 | 아니요 | `--no-verify` · hooksPath 미설정 |
| 런타임 선언형 권한 — Claude deny · Codex 권한 프로필 · (Gemini 정책은 사용자 단위만) | 있음(형식만 다름) | 예 | 설정 끄기 |
| 런타임 훅 | 가장 큼 | 예 | 끄기·미승인·fail-open |
| 지시 — AGENTS.md | 없음 | — | 강제력 없음 |

## 3. 결론

- 결론: **"게이트 다음은 훅"이 아니라 "규칙마다 가장 런타임 중립인 지점이 법, 훅은 조기 경보"다.** 훅 있는 런타임(Codex·Cursor)은 자체 훅에 어댑터만 붙이면 되고, 훅 없는 런타임(Continue)은 **내장 쓰기 도구를 끄고 하네스 MCP 도구로 바꿔 끼우면 "우리 훅"이 된다**(실측 F — PC마다 설정 1회). 어느 쪽이든 판정 코드는 코어 하나다. 대신 훅만으로 집행되던 규칙을 게이트·파일 권한으로 내린다. 그러면 훅 없는 런타임도 **같은 법**을 받고, 훅 있는 런타임은 그 법을 **먼저 알려 주는 편의**만 더 받는다.
- 근거: 실측 1~5 · A~E · 2-1 · 2-2

### 3-1. 원칙 (REP 후보)

- P1 **법은 게이트·구조·파일 권한에.** 모든 강제 규칙은 `catalog.yaml`에 집행 지점을 적고, **훅·선언형 권한만으로 집행되는 강제 규칙은 lint 위반**으로 한다(§9 "사람이 읽어야 지켜지는 규칙은 미완성"을 "특정 런타임에서만 지켜지는 규칙은 미완성"으로 넓힘).
- P2 **훅은 조기 경보.** 판정 코어 하나(`.harness/scripts/guards/`) + 런타임 어댑터. 게이트와 같은 판정 함수를 쓴다(훅이 허용한 것을 게이트가 막는 어긋남 방지).
- P3 **런타임 설정은 생성물.** `harness.yaml`에 쓰는 런타임 목록을 두고, `harness-build.mjs`가 런타임별 훅·선언형 권한 파일을 만든다 — 지금 런북 → 스킬 입구를 만드는 것과 같은 방식.
- P4 **사내 중계(BYOK) 모델은 "쓰기 전 판정을 실제로 지키는 런타임"으로 쓴다 — 실측으로 고른다.** 훅이 불리는 것과 거부가 지켜지는 것은 다르다(실측 G: VS Code 내장 채팅은 불리지만 무시, Kilo Code는 지킴). 지원 런타임 요건: ① 저장소 단위 설정(판정 장치를 저장소에 둔다) ② 쓰기·편집·터미널·하위 에이전트 모든 경로에서 거부가 지켜진다 ③ 판정 오류는 막는다(fail-closed) ④ AGENTS.md를 읽는다. 요건을 못 채우는 런타임은 경보(시도 기록)로만 쓰고, 어느 쪽이든 법(게이트·파일 권한)은 그대로다. MCP 도구 대체(실측 F)는 요건 ①을 PC 설정에 기대므로 보조 수단이다.

### 3-2. 규칙별 목표 배치

| # | 규칙 | 법 (런타임 무관) | 조기 경보 (런타임별) | 바꿀 것 |
|---|---|---|---|---|
| R3 | 참조 저장소 읽기 전용 | **게이트 신설**: pre-commit · `work.mjs start/finish` · 세션 카드에서 `git -C <ref> status --porcelain`이 비어 있지 않으면 거부(실측 B) / **파일 권한(선택)**: `refs` 잠금·갱신 스크립트(실측 A — 풀기→pull→잠그기) | 훅 + Claude `deny Edit(<ref>/**)` + Codex 권한 프로필 `read` | 게이트·스크립트 신설 · 선언형 권한 생성 |
| R4 | 협업 저장소 내용·폴더 | **게이트 신설**: `collab-skeleton`에 pre-commit + CI(쓰기 폴더 · 개발 ID·경로 정규식 · ask_words는 보고) — 외부 조직이 커밋해도 같이 걸린다 | 훅(지금 그대로) | collab-skeleton에 게이트 추가 · 판정식(`DEV_MARK_RE`)을 lib로 |
| R2 | 임시 파일 | 지금 게이트 유지 + **미추적 잡동사니를 만든 쪽에서**: `work.mjs finish`가 자기 worktree뿐 아니라 본 트리 미추적 신규를 보고 · 세션 카드 범위를 `docs/`·`rules/`까지 | 훅 | check-clutter `--report` 범위 · finish 메시지 |
| R5 | 리뷰어 쓰기 | 지금 CI ⑦⑧ 유지 | 훅 + 리뷰 세션 읽기 전용 샌드박스(Codex `sandbox_mode=read-only`) 안내 | review 런북 한 줄 |
| R9 | 검색 제외 | — (편의 — catalog 등급 `none` 사유 명시) | 훅(명령 재작성) | 등급 명시만 |
| R10 | 시작 카드 | 지시(지금) | Claude SessionStart · Codex SessionStart · Cursor sessionStart 어댑터 | 어댑터 |
| R11 | session-log | **`work.mjs finish`에서 report**(Stop 훅과 같은 판정) | Stop 훅 | finish에 호출 추가 |
| G0 | pre-commit 켜짐 | **세션 카드·`work.mjs start`가 `core.hooksPath` 미설정을 경고**(또는 start가 설정) | — | harness-status · work.mjs |
| R1·R6~R8 | (게이트 전용) | 지금 그대로 | — | 없음 |
| — | AGENTS.md 문장 | "쓰기 전 훅은 Claude Code에만" → "법은 게이트다 — 어느 런타임이든 같다. 훅은 런타임에 따라 먼저 알려 줄 뿐" | — | 문장 교체 |

### 3-3. 어댑터 대상과 순서

| 런타임 | 어댑터 | 근거 |
|---|---|---|
| Claude Code | 지금 그대로(코어를 lib로 옮긴 뒤 얇은 진입점) | — |
| Codex | 훅(`.codex/hooks.json` — 응답 모양이 Claude와 같다) + 권한 프로필 | 실측 C·C' — 단 `apply_patch`는 패치 본문에서 경로를 뽑아야 한다 |
| Cursor | 훅(`.cursor/hooks.json` · `failClosed: true`) | 실측 C |
| Gemini·Antigravity | **보류** — 런타임 전환 중 · 정책 Workspace tier 비작동 | 실측 2·C' |
| **Kilo Code**(OpenCode 기반 · VS Code 확장·CLI 같은 엔진) | **플러그인으로 집행** — 저장소 `.kilo/plugin/harness-guard.js`가 모든 도구 호출 전에 판정 어댑터를 부르고 거부면 `throw` · 사내 중계 모델은 `@ai-sdk/openai-compatible` 제공자 | 실측 G — 사내 BYOK의 권장 런타임 |
| VS Code 내장 채팅(Local 하네스) | **경보만** — `.github/hooks/*.json` preToolUse로 시도를 기록. 거부는 지켜지지 않는다 | 실측 G |
| Continue | **쓰지 않음** — 설정·대화 세션이 사용자 전역(`~/.continue/`)이라 저장소 단위 집행이 안 된다. MCP 도구 대체(실측 F)는 가능하지만 내장 도구 끄기가 전역 설정이라 다른 프로젝트까지 바뀐다 | 실측 D·F · 담당 시험(2026-11-30) |
| 그 밖의 훅 없는 런타임 | P4 요건으로 실측해 고른다 · 못 채우면 MCP 도구 대체 또는 경보만 | P4 |

- 순서: ① 게이트 보강(R3·R4·R11·G0 — 모든 런타임에 즉시 효과) ② 판정 코어 lib 분리 + 형식 어댑터(실측 G의 `harness-adapter.mjs` — Claude·VS Code·Copilot 입력 모두, `apply_patch` 경로 추출) ③ 런타임 입구 생성: Kilo 플러그인(우선) · Codex·Cursor 훅 · VS Code 경보 훅 ④ AGENTS.md·catalog·lint(P1).
- 후속: REP `rep/runtime-neutral-enforcement` — ADR 초안에 3-1 원칙과 3-2 배치, 영향 스캔(§9 ②), 위 순서로 나눈 적용.

## 4. 유보 (찾아본 경로를 적은 것만)

| 항목 | 찾아본 곳 | 왜 지금 못 닫나 |
|---|---|---|
| 사내 LLM 게이트웨이가 tool_call을 검사·주입할 수 있나 | 게이트웨이 연동 문서 페이지 | JS 렌더링이라 본문을 못 읽음. 결론(P4)은 게이트웨이에 기대지 않으므로 막히지 않는다 — 가능하다면 추가 조기 경보 후보 |
| Codex `apply_patch` 패치 본문에서 대상 경로를 안정적으로 뽑을 수 있나 | 공식 훅 문서(경로 칸 없음) | 어댑터 구현(REP ③)에서 실측 |
| Kilo Code VS Code 확장 화면에서도 같은가 | 실측 G는 같은 엔진의 CLI(`kilo run` 7.8.40) · 저장소 `.kilo/plugin/` 자동 로드는 CLI로 확인 | 화면 시험 없음 — 문서상 확장은 내장 런타임(같은 엔진) |
| VS Code 내장 채팅이 왜 거부를 무시하나 | 설치본 압축 코드(`invokeTool` · `_handlePreToolUseDenial`) | 거부 처리 코드는 있으나 Local 하네스 실측은 쓰기가 일어난다 — VS Code 이슈 거리 |
| 회사 LLM 중계에서 내장 쓰기 도구를 요청 `tools`에서 빼기 | 설정 파일에서 중계가 OpenAI 호환(`/v1`)임만 확인 | 중계 운영 쪽 몫 — 코어 밖 선택지 |
| 파일 권한 잠금의 macOS·Linux 동작 | Windows만 실측 | REP ①에서 `chmod -R a-w` 동등 실측 |
| Claude Code 훅 도입 날짜 · Codex v0.117 날짜 | 공식 문서·변경 기록 두 곳 | 문서에 날짜 없음·출처 엇갈림 — 결론에 영향 없음 |

출처: [Codex hooks](https://learn.chatgpt.com/docs/hooks) · [Codex permissions](https://learn.chatgpt.com/codex/permissions) · [Codex CLI Changelog](https://changelogs.info/codex-cli/changelog/) · [Gemini CLI hooks reference](https://geminicli.com/docs/hooks/reference/) · [Gemini policy engine](https://geminicli.com/docs/reference/policy-engine/) · [Gemini hooks 블로그](https://developers.googleblog.com/tailor-gemini-cli-to-your-workflow-with-hooks/) · [Cursor hooks](https://cursor.com/docs/agent/hooks) · [Cursor 1.7](https://cursor.com/de/changelog/1-7) · [InfoQ Cursor hooks](https://www.infoq.com/news/2025/10/cursor-hooks) · [Cursor 포럼 fail-open](https://forum.cursor.com/t/beforeshellexecution-hook-malformed-json-response-silently-allows-command-instead-of-blocking/152669) · [Claude Code hooks](https://code.claude.com/docs/en/hooks) · [Claude Code permissions](https://code.claude.com/docs/en/permissions) · [Continue 도구 정책](https://docs.continue.dev/ide-extensions/agent/how-to-customize) · [Continue CLI 권한](https://docs.continue.dev/cli/tool-permissions) · [Continue reference](https://docs.continue.dev/reference)

## 세션 로그

| 날짜 | 완료 | 가설 | 미결 | 재개점 |
|---|---|---|---|---|
| 2026-11-30 | 실측 1~5·A~E · 규칙 전수 · 결론 | 법=게이트·파일 권한, 훅=조기 경보 | §4 유보 4건 | REP ADR 초안 |
| 2026-11-30 | 실측 F(Continue MCP 도구 대체) · P4·어댑터 표 갱신 | 훅 없는 런타임은 도구 대체로 같은 판정을 받는다 | §4 유보 6건 | REP ADR 초안 |
| 2026-11-30 | 실측 G(VS Code 내장 채팅 · Kilo Code) · P4 요건 · 어댑터 표 | 불리는 것과 지켜지는 것은 다르다 — Kilo는 지키고 VS Code는 무시 | §4 유보 6건 | REP ① 게이트 보강 |

## 개정 이력

| 날짜 | 에이전트(모델) | 수정 부위 | 요지 |
|---|---|---|---|
| 2026-11-30 | Claude Code(Opus 5.5) · 담당 mathjjang | 전체 | 최초 작성 — 훅·게이트 비교, 강제 지점 표, 남은 실측 A~E |
| 2026-11-30 | Claude Code(Opus 5.5) · 담당 mathjjang | §1-1 · §2 · §3 · §4 | 규칙 전수(R1~R12·G0) · 실측 A~E 결과 · 결론(원칙 P1~P4 · 규칙별 배치 · 어댑터 순서) · Concluded |
| 2026-11-30 | Claude Code(Opus 5.5) · 담당 mathjjang | §2 F · §3 결론·P4·3-3 · §4 | 담당 지시("PC마다 세팅하면 된다") — Continue 방안: 내장 쓰기 도구 끄기(`toolOverrides`) + 하네스 MCP 도구 대체 · 실측 F |
| 2026-11-30 | Claude Code(Opus 5.5) · 담당 mathjjang | §2 G · §3 P4·3-3 · §4 | 담당 판단(Continue 시험 뒤 "쓰지 않음") · 실측 G: VS Code 내장 채팅은 훅 거부를 무시, Kilo Code 플러그인은 write·edit·bash·하위 에이전트 모두에서 지킴 → P4를 "지원 런타임 요건"으로, Kilo를 사내 BYOK 권장 런타임으로 |
