---
id: RB-fdr-start
trigger: FDR을 새로 시작할 때 — "FDR 시작", "기능 개발 착수", "새 FDR", RFC spike를 FDR로 승격할 때
evidence: docs/features/<FDR-ID>/evidence/
pack: 코어
entry: fdr-start
summary: FDR 착수 절차 — 생성·출처 확인·브랜치·사실 대조·델타 스펙·일괄 질의·위험 등급. "FDR 시작", "기능 개발 착수", "새 FDR" 요청 시.
args: "<slug> \"<제목>\" [--profile lite|standard|full]"
---

# FDR 착수 (Stage spec)

1. **생성**: `node .harness/scripts/new-doc.mjs fdr <slug> "<제목>"` — 티어가 프로파일을 정한다. 손 복사 금지. spike(RFC)에서 승격이면 대신 `node .harness/scripts/work.mjs promote <RFC-ID> <slug> "<제목>"`.
2. **출처·범위**: `manifest.yaml`(lite는 `fdr.md` 머리말) `source_req`에 confirmed REQ만. 없으면 요구사항 층에 먼저(`docs/requirements/`). `scope:`에 이 FDR이 고칠 제품 경로 glob을 적는다 — 린트가 다른 활성 FDR과의 겹침을 알린다. 겹치면 공유 변경을 별도 lite FDR로 먼저 병합.
2a. **착수**: 사용자 동작·공개 계약·권한·데이터 또는 제품 소스가 바뀌면 FDR worktree를 연다. 문서·프로젝트 설정·승인된 경로의 새 단위 시험은 해당 시험을 확인하고 main으로 반입한다. 공용 변경의 담당자·선행 병합·독립 검증 경로를 먼저 정한다. 기록 커밋 후 `work.mjs start <FDR-ID>`, 검증과 리뷰 뒤 `work.mjs finish <FDR-ID>`. 종결 담당자가 main의 스펙 반영과 남은 대기를 확인하고 `closed`로 올린다.
2b. **확정 목업이 있는 화면이면** 코드보다 먼저 승격한다 — `.harness/runbooks/mockup.md` §1. 승격 뒤 스펙 출처에 `mockup/<화면>/policy.md rev N`을 적고 **policy.md 7절(상태 전이·액션·권한·빈/오류·한계값·동적 동작·문구)을 §1 시나리오(WHEN/THEN)로 옮긴다** — 정책이 스펙에 없으면 테스트도 리뷰도 그것을 보지 않는다. 사본은 고치지 않는다(지문 — 바꾸려면 목업 저장소에서).
3. **사실 대조**: 마지막 핀 이후 바뀐 요구·정책 절만 대조해 `일치/불일치/대응없음/검증불가`. 불일치는 PG로, AC를 임의 수정하지 않는다.
4. **델타 스펙**: `docs/specs/<capability>/spec.md` 대비 ADDED/MODIFIED/REMOVED로 쓴다. 시나리오마다 WHEN/THEN·단언 등급·계층.
5. **위험 등급**: 보안·스키마·공개 API·저장 형식·결제에 닿으면 `risk: high`. `gate_mode: fast`는 AC 출처가 승인된 REQ/FDR이고 새 정책 0건일 때만.
6. **일괄 질의**: 문제·질문·PG 후보를 표 하나로 모아 접점 ①에 낸다. risk low는 무응답 시 기본값으로 진행.
7. **사람 검증**: design에서 `rules/human-only.yaml` 축에 해당하는 AC만 human 큐 후보로 표시.
8. 세션 끝: `session-log.md` 4줄(완료·가설·미결·재개점).
