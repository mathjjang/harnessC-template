---
id: RB-work
trigger: 파일을 고치는 작업을 시작할 때(FDR 구현·RFC spike·PLAN 통합), 끝낼 때, spike를 FDR로 승격할 때, 여러 세션·여러 사람이 같은 소스를 건드릴 때
evidence: docs/<자리>/<ID>/evidence/
pack: 코어
---

# 동시 작업 — 작업별 브랜치와 worktree

> 여러 사람·여러 에이전트가 한 작업 트리를 같이 쓰면 남의 브랜치에 커밋하거나, 미커밋 변경이 섞이거나, 남의 검증 실패에 묶인다. 그래서 처음부터 작업마다 격리한다. 따로 선언하거나 점유 대장을 두지 않는다 — 브랜치 이름이 곧 기록이고, 점유 범위는 FDR 자신의 `scope:`다.

ADR은 본 트리의 `main`에서 작성·수정·커밋한다. 결정에 따른 제품 구현은 해당 FDR worktree에서 진행한다.

## 자리

```
<repo>/                 본 트리 — 항상 main. ADR 직접 작성·커밋, 제품 코드 읽기·병합
<repo>/.worktrees/<ID>/ 기록별 worktree (gitignore · rg·VS Code·Claude Grep에 안 잡힘 · 셸 grep -r/find는 guard-search 훅이 제외를 붙임 · tsc·eslint·prettier ignore는 start가 등재)
브랜치 <type>/<ID>       fdr/FDR-… · rfc/RFC-… · plan/PLAN-… · ho/HO-… (이름은 ID에서 — 직접 만들지 않는다)
```

`harness.yaml work:` — `product`(소스 위치 glob — 선언하면 이 경로만 제품 경로이고 나머지는 main에 바로 커밋 · 설정 질문 Q8 · 바꾸면 ADR · HARNESS §11) · `dir`(기본 `.worktrees`) · `base`(`main`) · `merge`(`ff` S티어 / `pr` M·L) · `link`(gitignore된 로컬 재료, 예 `.env.local`) · `setup`(worktree 생성 후 1회 명령, 예 `pnpm install`) · `root_files`(제품 경로가 아닌 루트 파일 추가 — 파일 이름만, 등재는 ADR · HARNESS §11). 해석은 pre-commit·ci·lint와 같고(check-branch-record parseWork), 읽지 못한 줄(블록 스칼라 `|` `>`·같은 키 두 번 포함)은 lint ⑲가 알리고 work.mjs는 멈춘다 — 값은 한 줄로 쓴다.

## 1. FDR 구현

```bash
node .harness/scripts/new-doc.mjs fdr <slug> "<제목>"       # 기록 생성 → scope: [..] 채우고 커밋 (main에 문서 커밋은 허용)
node .harness/scripts/work.mjs start FDR-…                    # 브랜치 + .worktrees/FDR-…/ · 원격(origin)이 있으면 브랜치를 올려 점유한다 — 이미 있으면 멈춘다
cd .worktrees/FDR-…  …작업·커밋(pathspec)…                     # 게이트: scope 밖 제품 경로 거부 · 다른 기록 수정 거부
node .harness/scripts/work.mjs finish FDR-…                   # (본 트리에서) main 위 rebase → lint → 리뷰 판정 확인(통과·리뷰어≠작성자·high 사인오프 — PR 모드와 같은 하한) → ff 병합 → worktree·브랜치 제거  / merge: pr 이면 push + PR 생성(§4)
```

- **구현 전에 설계 검토를 받을 때**(standard·full FDR의 `current_stage`가 spec·design·ui-flow·prototype)는 `finish`가 거부한다 — finish는 기록을 shipped로 올린다. `merge: pr`이면 `node .harness/scripts/work.mjs finish FDR-… --draft`로 상태를 두고 push + 초안 PR을 연다. 검토 뒤 같은 브랜치에서 구현을 이어 가고, 끝나면 `--draft` 없이 finish한다.
- **착수 = 원격 점유**(ADR-261119-start-remote-claim): 원격이 있으면 `start`가 `origin`에 그 브랜치가 있는지 보고, 없으면 만들자마자 push한다. 이미 있으면 「다른 곳에서 착수」로 멈춘다 — 그 담당과 맞춘 뒤 `--takeover`(origin 브랜치를 그대로 받는다). 로컬과 원격이 갈라져 있으면 어느 쪽도 덮어쓰지 않고 사람이 정한다. 오프라인·혼자 쓰는 저장소는 `--no-claim`. 구현 커밋은 쌓아 두지 말고 그때그때 push한다.
- `scope:`가 비어 있으면 제품 경로 커밋이 거부된다 — 먼저 선언한다. 활성 FDR끼리 겹치면 lint ⑭가 알린다.
- 두 FDR이 같은 파일을 고쳐야 하면: **공유 변경을 작은 lite FDR로 먼저 main에 병합**하고 둘 다 `git rebase main`. "선점 후 대기"가 아니라 "공유분을 먼저 끝낸다".
- **제품 변경은 이미 병합됐는데 기록 커밋이 lint ⑭로 막히면**(다른 세션의 열린 FDR과 scope 겹침 — 제품 저장소가 따로면 그쪽 PR이 먼저 병합된 경우) 공유분 lite FDR이 아니라 내 FDR을 종결 단계로 올린다. ⑭는 `shipped`·`closed`를 보지 않는다(이미 main에 있어 동시 편집 위험이 없다) — ADR-261113-scope-overlap-after-merge.
  1. 본 트리에 미커밋 기록이 있으면 `.worktrees/<ID>/`로 옮긴다(복사 → 같음 확인 → 본 트리에서 삭제). 본 트리에 in-progress manifest가 남으면 본 트리 lint가 계속 막힌다. **ADR은 옮기지 않는다** — FDR 브랜치에서는 다른 기록이라 거부된다. 본 트리 main에 따로 커밋한다.
  2. 스펙 병합(`last_merge`·병합 이력) · 리뷰 판정·사인오프 · manifest `status: shipped`·`current_stage: close` · 07-close · `build-index` → lint 통과 → 커밋 → `finish` → 병합 뒤 main에서 closed → `gc --apply`.
  - 하지 않는 것: 스펙 병합 없이 `status`만 올리기(겹침 회피용 상태 변경은 위반) · 상대 세션의 PR·브랜치를 대신 고치기(멈춰 있으면 사람에게 보고).
- rebase 충돌은 그 worktree에서 풀고 다시 `finish`. 본 트리의 상태는 건드리지 않는다.
- **본 트리 검사(O56)**: `finish`가 본 트리에 쓰는 경우(ff 병합 · 기록만 반입)에만 본다 — 추적 파일 변경은 막고, 미추적 경로는 병합이 쓸 경로와 겹칠 때만 막는다. 여러 세션이 한 본 트리를 같이 쓰므로 다른 세션이 new-doc으로 막 만든 미추적 기록은 그대로 두고 알리기만 한다. PR 모드(병합은 서버)는 본 트리를 보지 않는다.
- `finish`는 브랜치가 이미 main을 품으면(merge로 받았거나 최신) rebase하지 않는다. 브랜치에 병합 커밋이 있으면 main이 더 나아갔어도 rebase 대신 **merge로 받는다** — 푸시된 · 쌓은 브랜치는 merge로 base를 받는다는 규칙과 맞고, 커밋 해시(판정 기준)가 그대로다. 병합 커밋 없는 브랜치만 예전처럼 rebase. merge 충돌도 그 worktree에서 `git merge main`으로 풀고 커밋한 뒤 다시 `finish`.
- dev 서버·E2E는 자기 worktree에서 자기 포트로(프로젝트 런북). 실기기·단일 DB 같은 직렬 자원은 `rules/human-only.yaml` 옆에 등록하고 사용 중 표시.

## 2. Spike (RFC)

```bash
node .harness/scripts/new-doc.mjs rfc <slug> "<질문>"         # 타임박스·질문 두 줄
node .harness/scripts/work.mjs start RFC-…                    # rfc/RFC-… — 제품 트리를 바로 고쳐 본다. ADR·FDR·AC·스펙 없음
…실험·커밋…  결론을 rfc.md §3에: 처분 = 삭제 | 증거 보존 | 승격
node .harness/scripts/work.mjs promote RFC-… <fdr-slug> "<제목>"   # (승격) FDR 생성 → main에서 fdr 브랜치 → spike를 squash 1커밋으로 재기반
node .harness/scripts/work.mjs finish RFC-…                   # 기록 폴더(rfc.md·evidence)만 main에 반입. spike 코드는 병합되지 않는다
```

- `rfc/*`는 main에 병합되지 않는다 — spike 코드는 결론의 증거이지 제품이 아니다. spike를 그대로 병합하면 검증 안 된 코드가 대량으로 들어오므로, 필요한 부분만 `promote`로 기능 기록에 옮긴다.
- 승격 FDR은 보통 FDR이다 — 스펙 델타·테스트가 붙어야 병합된다. spike에서 돌린 실측은 FDR 브랜치에서 **다시 돌려** `evidence/runs/`에 둘 때만 RUN이다. AC 출처가 Concluded RFC이고 risk low면 `gate_mode: fast`.
- 트리와 무관한 벤치·프로토콜 실측은 `docs/research/RFC-…/evidence/spike/`에(기록과 같이 다닌다).
- 순서: 보통 `finish RFC`(기록 반입) → `promote`. promote가 먼저여도 된다(RFC 폴더 변경은 squash에서 제외된다).

## 3. 큰 요청 (PLAN)

`plan/PLAN-…`이 통합 브랜치다. PLAN을 main으로 올리는 PR에서 CI는 PLAN 자체의 판정을 묻지 않고, 그 PR로 들어오는 FDR마다 그 기록의 판정을 본다(판정 뒤 제품 코드 ⑧은 각 FDR이 plan에 병합될 때 이미 물었다). 기록·문서만 바꾸는 일은 plan 브랜치가 아니라 main에 바로 커밋한다(제품 경로가 아니다). FDR 브랜치는 `work.mjs start FDR-… --base plan/PLAN-…`으로 거기서 갈라지고 finish가 거기로 ff 병합한다. 마지막에 PLAN을 finish하면 main으로 한 번 간다.

## 4. 여러 사람

같은 장치다. 사람마다가 아니라 **기록마다** 브랜치. 한 FDR = 구현자 세션 하나 — `start`가 원격 브랜치로 점유하므로 두 번째 `start`는 다른 PC에서도 멈춘다. 리뷰어·테스터는 그 FDR의 worktree를 읽기 전용으로 쓴다(`guard-role-write`). M 티어부터 `work.merge: pr`.

### PR 흐름 (`merge: pr`)

```bash
node .harness/scripts/work.mjs protect                 # 저장소당 1회 — main 직접 push 금지 · 필수 검사 harness · 필수 승인(S0·M1·L2) · force-push 금지
node .harness/scripts/work.mjs finish FDR-…            # main 위 rebase → push → PR 생성(gh) · 본문은 기록에서 — worktree는 병합 때까지 남는다
#   → CI(harness): lint·생성물·입구 신선도 + 브랜치=기록·scope·임시 파일·리뷰 판정. 리뷰 전이라 「판정 없음」으로 실패하는 것이 정상
#   → 리뷰어(다른 세션 또는 risk low·medium 리뷰 서브에이전트 — runbooks/review.md)가 06-review.md(lite §5)에 판정·리뷰어(모델) — risk high면 사람 사인오프. 리뷰어는 커밋할 수 없으니 구현자가 커밋
node .harness/scripts/work.mjs finish FDR-…            # 다시: rebase·push·PR 본문 갱신 → CI 통과 → 사람 승인 → GitHub에서 병합(squash 권장)
git pull && node .harness/scripts/work.mjs gc --apply  # 병합된 PR의 worktree·브랜치 정리(gh로 병합 여부 확인)
```

- **CI가 정본 게이트다.** pre-commit은 편의다 — 우회돼도 PR에서 같은 검사가 다시 돈다(`.github/workflows/harness.yml` → `ci.mjs`). 이 파일은 코어라 프로젝트에서 고치지 않는다. 다른 검사(빌드·테스트)는 프로젝트가 별도 워크플로로 더한다.
- 리뷰 판정 `재작업`·미기입·리뷰어=작성자는 병합이 막힌다. `조건부`는 조건에 권고를 넘긴 BL(또는 후속 FDR) ID를 적고 그 기록이 있어야 한다. 해소 표시 없는 「차단」 행이 남거나 리뷰 라운드 상한(low·medium 2 · high 5 + 「차단 재리뷰」 1회)을 넘어도 막힌다(runbooks/review.md §4).
- 브랜치 이름은 기록 ID(`fdr/FDR-…`). 기록 없는 브랜치(봇·hotfix)는 CI가 거부한다 — hotfix도 lite FDR 한 장.
- `protect`가 403이면 GitHub Free의 비공개 저장소다. CI 실패 표시는 남지만 병합을 막지는 못한다 — 사람이 빨간 검사를 보고 멈추는 규율만 남는다(공개 또는 Team/Pro로 해소).

## 5. 수명

- 세션 카드가 열린 worktree와 닫힌 기록의 잔존을 보여 준다. `work.mjs list` · `gc --apply`.
- gc는 **main 체크아웃의 기록이 닫혔거나 PR이 병합된 것만** 지운다. 기록이 아직 브랜치에만 있으면(start → PR 병합 전) 활성으로 보고, main에도 브랜치에도 기록이 없으면 `skip(… 손으로 확인)`으로 남긴다 — 지우는 쪽을 기본으로 두지 않는다.
- 기록이 closed/abandoned/Concluded인데 브랜치나 worktree가 남으면 lint ⑮ 위반 — 커밋이 막힌다.
- `.scratch/`에 worktree를 두지 않는다(14일 gc 대상).

## 판정

`git worktree list`에 `.worktrees/<ID>`가 없고 `git branch --list <type>/<ID>`가 비면 끝난 것이다. main의 `git log --oneline -3`에 병합(fdr) 또는 "기록 반입"(rfc) 커밋이 보인다.
