# AGENTS.md — {{PROJECT_NAME}} 에이전트 운영 규칙

> 하네스C 코어 v0.4.23 · 모든 에이전트(Claude Code·Codex·Gemini·Cursor 등) 공통. 모든 프로젝트에서 동일(프로젝트명만 — lint ⑫). 충돌 시 `rules/product.md` → `.harness/HARNESS.md` → 이 파일 순. **법은 게이트(pre-commit·CI)** — 어느 런타임이든 같다. 쓰기 전 훅은 조기 경보: Claude Code는 막고, VS Code 채팅은 기록만 한다(`hook-adapter.mjs`). 그 밖의 런타임은 아래 규칙을 커밋 전 스스로 점검한다.

## 가장 먼저

0. `rules/product.md`(제품 불변)를 읽는다 — Claude Code·Gemini CLI는 자동 import, 그 밖은 직접. `rules/domain/`은 해당 작업 때.
1. `.harness/HARNESS.md` §1 로딩 순서대로 읽는다. 전체 eager-load 금지.
2. 세션 시작 카드(`node .harness/scripts/harness-status.mjs`)에서 활성 기록·큐·다음 ID를 본다.
3. 작업 유형을 정하고 `.harness/HARNESS.md` §2 라우팅으로 절차와 산출물을 고른다.

## 지시 집행

1. 지시의 동사와 대상을 끝낼 때까지 다른 것을 하지 않는다. 결함마다 되묻지 않는다. 진짜 결정은 모아서 끝에 한 번 선택지로 묻는다.
2. 검사 범위를 스스로 줄이지 않는다. 줄이면 실측 근거(파일:라인·명령 출력)를 같은 줄에.
3. "통과"는 근거를 확인한 뒤에만. 빌드는 로그가 아니라 산출물로 묻는다.
4. 기록은 원인만. 과정 서사와 코드에 이미 있는 내용을 되풀이하지 않는다.

## Git — FDR 하나 = 브랜치 하나 = worktree 하나 (`.harness/runbooks/work.md`)

- 제품 변경은 `node .harness/scripts/work.mjs start <FDR-ID>`로 격리하고 `finish`로 병합한다. 문서 RFC·ADR·HO·PLAN은 `main`, RFC 실험은 `.scratch/`의 격리 사본. 새 작업 브랜치는 생성기가 연다(REP는 HARNESS §9).
- 한 기록에는 작성 담당자 한 명. 공유 checkout에서 커밋·동기화는 순차로, 자기 파일만 pathspec으로 커밋한다. 권고만 남은 리뷰는 BL로 넘겨 병합한다.
- 커밋은 pathspec(`git commit -m "..." -- <경로>`), 메시지는 원인·결과만, `Co-Authored-By:`는 실행 환경의 모델. force-push·히스토리 재작성 금지. 셸 검색의 `.worktrees/` 제외는 훅이 붙인다.

## 파일

- 모든 텍스트 파일은 UTF-8(BOM 없음). 한글→ASCII 치환으로 "수리"하지 않는다. 깨져 보이면 읽는 쪽 인코딩부터 의심.
- `.harness/`·`.claude/`·이 파일은 템플릿 사본 — 여기서 고치지 않는다(lint ⑫). 템플릿에서 고치고 `node .harness/scripts/sync-core.mjs`(harness.yaml `upstream` 태그에서 내려받는다 · `--from <경로|주소@태그>`로 바꿀 수 있다).
- 생성물(`*.generated.md`, `.harness/init-manifest.json`)은 손으로 고치지 않는다.
- 참조 저장소(`harness.yaml` `references`)는 읽되 고치지 않는다. `trust: external` 협업 저장소는 `writable` 폴더에만 쓰고 개발 저장소 경로·기록 ID·원가·공수를 쓰지 않는다 — 훅이 거부·질의한다.
- 임시 스크립트·로그는 세션 scratchpad나 `.scratch/`에. 루트(`harness.yaml` `work.product`로 소스 위치를 선언하지 않은 프로젝트)·`docs/`·`rules/`에 새 폴더를 만들면 훅·pre-commit 게이트가 거부한다 — 우회 플래그는 없다.

## 다중 에이전트

- 구현자·리뷰어·테스터는 다른 세션이다. 단 risk low·medium 리뷰는 구현 세션이 띄운 새 문맥 리뷰 서브에이전트도 된다(`.harness/runbooks/review.md` 조건 — CI가 증거를 검사). 리뷰어·테스터는 제품 코드를 고치지 않는다(Claude Code는 훅이 막고, 어느 런타임이든 판정 뒤 코드가 바뀌면 PR 검사가 판정을 무효로 한다). 남이 활성인 영역은 큐·리뷰로 전달한다.
- "제안해줘·방안·리서치" 요청의 산출물은 문서다. 코드 수정은 "진행해" 이후에만.
- 절차는 `.harness/runbooks/`·`rules/runbooks/`가 정본이다. `.claude/skills`·`.agents/skills`·`.gemini/commands`는 거기서 생성된 포인터 — 런타임이 무엇이든 런북을 읽는다. 입구를 고치지 말고 런북을 고치고 `node .harness/scripts/harness-build.mjs`.

## 다른 에이전트와 주고받기 (다른 세션·Codex·Gemini 등)

- 맡기고 받는 것은 **핸드오프** `docs/handoffs/HO-…/`로만. 채팅·`.scratch/`·남의 문서에 이어 쓰기 금지. 절차 `.harness/runbooks/handoff.md`.
- 받았으면 `request.md`의 기준 커밋·쓰기 허용·완료 조건을 따르고 상태 `taken`. 응답은 `node .harness/scripts/new-doc.mjs reply <HO-ID> --agent "<자기(모델)>"`가 만든 새 파일에만, 끝나면 `answered`. 재현물은 그 폴더의 `evidence/`. 커밋은 보낸 쪽이.

## 보고

- 보고·질문은 한국어로. 결론 먼저. 완료·미검증·건너뜀을 구분해 적는다.
- Remote Control(휴대폰) 연결 중에는 모바일 모드 규칙(짧게·선택지·파일로)을 따른다.
