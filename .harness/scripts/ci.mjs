#!/usr/bin/env node
// ci.mjs — 서버 쪽 게이트 (GitHub Actions `.github/workflows/harness.yml`이 부른다 · 로컬에서도 같은 결과). pre-commit은 우회될 수 있으므로(--no-verify · 훅 미설정 · 다른 런타임) PR에서 다시 묻는다.
//
//   node .harness/scripts/ci.mjs [--base <브랜치>] [--head <브랜치>]     (Actions: HARNESS_CI_BASE=github.base_ref · HARNESS_CI_HEAD=github.head_ref)
//
// 언제나: ① lint ② build-index --check(추적 생성물만 — 두 *.generated.md는 로컬 전용) ③ harness-build --check ④ (템플릿 저장소면) 코어 전 self-test
// PR일 때(head가 있으면): ⑤ 브랜치=기록 · scope — check-branch-record 판정을 PR 변경 파일 전체에 ⑥ 임시 파일 ⑦ 리뷰 판정 — fdr/*·plan/* PR은
//   그 기록의 리뷰 판정이 `통과`(또는 `조건부` + 조건)여야 하고, risk high면 사람 사인오프가 있어야 병합 가능. 리뷰어는 구현자와 달라야 한다(리뷰어 칸 ≠ 작성 머리).
//   ⑧ 판정 뒤 제품 코드 — 판정(판정 줄 · 리뷰어 · 「판정 기준:」 줄)이 마지막으로 바뀐 커밋에 제품 경로가 섞였거나, 그 뒤 커밋이 바꾼 제품 파일의 **내용**이 머리에서 판정 커밋과 다르면 판정 무효(다시 리뷰). 고쳤다 되돌림 · rebase로 해시만 바뀜은 무효가 아니다(실증 O25 · O48). 런타임과 무관한 하한:
//   Claude Code의 리뷰어 쓰기 차단(guard-role-write)이 없는 Codex·Gemini에서도 「리뷰어가 고치고 통과」는 병합되지 않는다.
// 검사하지 않는 것: 리뷰 내용의 타당성 — 판정이 기록됐는지·누가 했는지까지만. --self-test: 판정 파싱·PR 판정을 픽스처로.
import { existsSync, readFileSync, appendFileSync, readdirSync } from 'node:fs';
import { git as runGit, node as runNode } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge, fdrScope, fdrBase, parseWork, NON_PRODUCT, nonProductOf, nonProductOfYaml, templateRep } from './check-branch-record.mjs';
import { isClutter } from './check-clutter.mjs';
import { recordDir } from './lib/records.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
/** risk high 사람 사인오프를 묻는가 — harness.yaml review.high_signoff(기본 true). false면 다른 세션 리뷰 판정으로 닫는다(서브에이전트는 여전히 인정 안 함). 판정은 base 쪽 harness.yaml로 한다 — PR이 스스로 끈 값은 그 PR에 효력이 없다 */
export const highSignoffOfYaml = (text) => !/^(false|no|0)$/i.test(yamlScalar(text || '', 'high_signoff'));
export const roundCapFromOfYaml = (text) => yamlScalar(text || '', 'round_cap_from');
const yamlScalar = (t, k) => ((t.match(new RegExp(`^\\s*${k}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim().replace(/^["']|["']$/g, '');
const frontmatter = (t) => (t.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';

/** 리뷰어 칸의 서브에이전트 표지 — 양식의 정해진 꼴은 「reviewer 서브에이전트 (<모델>)」. 띄어 쓴 꼴·영문(sub-agent·subagent)도 같은 표지로 본다 */
export const SUBAGENT = /서브\s*에이전트|sub-?agent/i;
/** 표지를 찾는 자리 — 리뷰어 줄을 ·로 나눈 조각 중 첫 조각(이름)과 「라벨:」로 시작하지 않는 조각. 「· 일자: …」「· 메모: 서브에이전트 아님」 같은 메모 조각은 보지 않는다(오탐). 「reviewer · 서브에이전트 (m)」은 그대로 잡는다 */
//  부정문 조각(「서브에이전트 아님」 · 「서브에이전트가 아니다」 · 「not a subagent」 · 「non-subagent」)도 표지가 아니다 — 라벨 없는 「· 서브에이전트 아님 ·」을 표지로 읽어 brief/report를 요구하던 결함(harnessC-vscode 조각 9 finish 3차)
const NEG_SUBAGENT = /(서브\s*에이전트\s*(가|이|는)?\s*(아님|아니다|아닌|아니에요|아닙니다)|\bnot\s+(a\s+)?sub-?agent|\bnon-?sub-?agent|\bno\s+sub-?agent)/i;
//  부정은 그 말만 지운다 — 조각 전체를 버리면 「리뷰 서브에이전트(m) — 하위 서브에이전트 아님」의 진짜 표지까지 사라진다(리뷰 #29 P1)
export const markerPart = (line) => line.split('·').filter((seg, i) => i === 0 || !/^\s*[^\s:：]+\s*[:：]/.test(seg)).map((seg) => seg.replace(new RegExp(NEG_SUBAGENT.source, 'gi'), ' ')).join('·');
/** 글이 있는지 — 보이는 글자(문자 L·숫자 N·문장 부호 P·기호 S)가 하나 이상이어야 한다(증거 파일·사인오프 칸). 먼저 Default_Ignorable_Code_Point(영폭, 한글 채움 U+3164·U+115F·U+1160·U+FFA0 — 이것들은 L로 분류된다)와 점자 공백 U+2800(S)을 지운다.
 *  그래서 공백 Z·제어 Cc·서식 Cf(U+0600처럼 보이는 Cf도 — 혼자서는 글이 아니다)·사용 영역 Co·미할당 Cn·비문자(U+FFFE)·결합 문자 M(U+0300·U+20DD)만 든 값은 빈 값이다. U+1D159(악보 빈 음표머리)는 기호 S라 글로 센다 — 일반 분류로 정하고 낱글자 목록을 두지 않는다.
 *  짝 없는 서로게이트(Cs)는 파일을 UTF-8로 읽을 때 U+FFFD(S)로 바뀌어 글로 센다 */
export const hasText = (t) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(t.replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, ''));

/** 리뷰 칸 해석 — 파일 원문(standard 06-review.md · lite fdr.md)에서 판정 줄·리뷰어 */
function parseReview(raw, std) {
  const text = std ? raw : ((raw.split(/^## 5\. Review[^\n]*$/m)[1] || '').split(/^## /m)[0]);
  // 재리뷰 라운드를 §5에 누적해 적으면 판정 줄 · 리뷰어 줄이 여럿이다 — 마지막(가장 새) 것을 읽는다(O67 — 첫 줄 옛 「재작업」을 읽어 마지막 통과를 인정하지 않았다)
  // 판정 줄(#47 리뷰 P1 — 「- 통과한 시험: …」 · 「- 재작업 고침: …」 같은 목록 줄을 판정으로 읽어 마지막 재작업 뒤 통과로 열렸다):
  //   lite는 「- 판정:」 키 줄만 · standard는 「## 1. 판정」 절 안의 줄(양식이 키 없이 「- 통과 | …」)에서 다른 키(「낱말: 」)가 없는 줄만 —
  //   값의 첫 낱말이 통과 · 재작업 · 조건부(뒤에 글자가 붙지 않음)이고 마지막 줄
  const V = '(통과|재작업|조건부)(?![가-힣A-Za-z0-9_])';
  const keyed = new RegExp(`^\\s*-\\s*판정\\s*[:：]\\s*${V}`); const bare = new RegExp(`^\\s*-\\s*${V}`);
  const sec1 = std ? ((text.split(/^## 1\.[^\n]*$/m)[1] || '').split(/^## /m)[0]) : '';
  //   lite에서 「- 판정:」 값이 비고 바로 다음 목록 줄 하나에 「- 통과(…)」를 적은 꼴(실제 기록 다수 — #47 재확인 P1)은 그 줄을 판정 값으로
  const emptyKey = /^\s*-\s*판정\s*[:：]\s*$/;
  //   lite에 판정 키 줄이 하나도 없으면(옛 기록 — §5 첫머리에 「- 통과(…)」만) standard와 같이 다른 키가 없는 「- 통과 …」 줄을 읽는다
  const lines = (std ? sec1 : text).split('\n');
  const noOtherKey = (l) => bare.test(l) && !/^\s*-\s*[^:：()|]{1,30}[:：]/.test(l);
  const afterEmptyKey = (i) => { let k = i - 1; while (k >= 0 && !lines[k].trim()) k--; return k >= 0 && emptyKey.test(lines[k]); };   // 빈 줄은 건너 바로 앞 줄
  const ok = (l) => !/통과\s*\|/.test(l);
  const keyedLines = std ? [] : lines.filter((l, i) => ok(l) && (keyed.test(l) || (bare.test(l) && afterEmptyKey(i))));
  const hasKey = !std && lines.some((l) => emptyKey.test(l) || keyed.test(l));
  const allVerdicts = std || !hasKey ? lines.filter((l) => ok(l) && (keyed.test(l) || noOtherKey(l))) : keyedLines;
  const verdictLine = allVerdicts[allVerdicts.length - 1] || '';
  const reviewerLine = ([...text.matchAll(/리뷰어\(모델\)[:：][^\S\n]*([^\n]*)/g)].map((m) => m[1].trim()).filter(Boolean).pop() || '');   // 줄 끝을 넘지 않는다 — 칸이 비면 다음 줄을 리뷰어로 읽지 않게
  const reviewer = reviewerLine.split('·')[0].trim();
  return { text, verdictLine, reviewer, reviewerLine, verdictCount: allVerdicts.length };
}

/** 리뷰 라운드 상한(REP review-round-cap · 담당 2026-12-03) — risk low · medium 2 · high 5. 상한 뒤에는 「차단 재리뷰」(그 차단만 고친 재리뷰) 1회만 더 */
export const ROUND_CAP = { low: 2, medium: 2, high: 5 };
export const roundCapOf = (risk) => ROUND_CAP[risk] ?? ROUND_CAP.low;
/** 해소는 표의 독립 셀 또는 목록의 마지막 상태 표지로 기록한다. */
const BLOCK_ROW = /(^|\|)\s*차단\s*(\||$)|^\s*-\s*(\[)?차단(\])?\s*[:：·]/;
const RESOLVED = /(?:^|[·|—])\s*(?:해소(?:\s*\([^|\n]+\))?|리뷰어\s*확인\s*[:：]\s*고침)\s*(?:\||$)/;
/** 해소 표시 없이 남은 차단 행 */
export const openBlocks = (text) => String(text || '').split('\n').filter((l) => BLOCK_ROW.test(l) && !RESOLVED.test(l));
/** 조건부 조건이 가리키는 기록 ID(BL · 후속 FDR) */
export const conditionIds = (cond) => [...String(cond || '').matchAll(/\b((?:BL|FDR)-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*)/g)].map((m) => m[1]);
const recordExists = (root, id) => id.startsWith('BL-') ? existsSync(join(root, 'docs', 'queue', id + '.md')) || existsSync(join(root, 'docs', 'queue', id)) : existsSync(join(root, recordDir(id), id));

/** 리뷰 판정 읽기 — standard 06-review.md §1 · lite fdr.md §5. 양식 그대로(「통과 | 재작업 …」)면 미기입 */
export function reviewOf(dir) {
  const std = existsSync(join(dir, '06-review.md'));
  const { text, verdictLine, reviewer, reviewerLine, verdictCount } = parseReview(rd(join(dir, std ? '06-review.md' : 'fdr.md')), std);
  const head = std ? rd(join(dir, 'manifest.yaml')) : frontmatter(rd(join(dir, 'fdr.md')));
  const verdict = (verdictLine.match(/(통과|재작업|조건부)/) || [])[1] || '';
  const authorLine = ((rd(join(dir, std ? '01-spec.md' : 'fdr.md')).match(/작성[:：][^\S\n]*([^\n]*)/) || [])[1] || '').trim();
  const author = authorLine.split('·')[0].trim();
  const signoff = ((text.match(/사인오프[^:：\n]*[:：]\s*([^\n]*)/) || [])[1] || '').trim();   // "사인오프(risk high): …" 꼴도
  const condition = ((verdictLine.match(/조건[:：]\s*([^)\n]+)/) || [])[1] || '').trim();
  return { verdict, reviewer, reviewerLine, author, authorLine, signoff, condition, text, verdictCount, risk:(yamlScalar(head, 'risk') || 'low').toLowerCase(), status: yamlScalar(head, 'status'), evidenceText: reviewEvidenceText(dir) };
}

/** 세션 식별 — 「세션 29ad1f」 · 「session_01Ej…」(4자 이상 영숫자). 날짜 꼴(2026-12-02 · 20261202 · 2026)은 ID가 아니다(#38 리뷰 P2) */
/** git log -z --format=%x01%H --name-status의 커밋 한 덩어리(\x01 뒤) → { sha, files, added } — 경로는 NUL로만 자르고 다듬지 않는다 */
export function parseLogZ(chunk) {
  const tok = String(chunk).split('\0'); const sha = (tok.shift() || '').trim(); const st = [];
  for (let i = 0; i < tok.length; i++) { const s = tok[i].replace(/^\n+/, ''); if (/^[A-Z]+\d*$/.test(s) && i + 1 < tok.length) { st.push([s[0], tok[i + 1]]); i++; } }
  return { sha, files: st.map((x) => x[1]), added: st.filter((x) => x[0] === 'A').map((x) => x[1]) };
}
export const sessionIds = (s) => [...String(s || '').matchAll(/(?:세션|session)[\s:_#=-]*([0-9a-z][0-9a-z_-]{3,})/gi)]
  // 숫자가 하나는 있어야(「세션 pass」 · 「세션 zzzz」는 낱말이지 ID가 아니다 — #40 리뷰 P2) · 끝의 - _는 뗀다
  .map((m) => m[1].toLowerCase()).filter((id) => !/^\d{4}-\d{1,2}(-\d{1,2})?/.test(id) && !/^(19|20)\d{6}$/.test(id) && !/^\d{4}$/.test(id) && /\d/.test(id)).map((id) => id.replace(/[-_]+$/, ''));
/** 리뷰 원문 글(evidence/review/ 아래 파일 전부) — 세션 ID 대조용 */
function reviewEvidenceText(dir) {
  const ev = join(dir, 'evidence', 'review'); if (!existsSync(ev)) return '';
  const out = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) { try { out.push(readFileSync(p, 'utf8')); } catch { /* */ } } } };
  walk(ev); return out.join('\n');
}
/** 리뷰어가 작성자와 같은가(O59) — 모델(첫 조각)만 같다고 같은 것이 아니다. 리뷰어 줄 전체를 본다:
 *  리뷰어 줄에 작성 줄에 없는 세션 식별이 있거나 서브에이전트 표지가 있으면 다른 검증자다(같은 모델의 다른 세션 · 새 문맥 서브에이전트 — HARNESS §5).
 *  모델이 같고 구분 표지가 없거나, 같은 세션 ID를 적었으면 같다.
 *  한계(정직하게): 독립성은 자기 신고다 — 세션 ID · 표지 · 원문 모두 쓰는 쪽이 적는다. 위조 비용이 낮다. 실제 하한은 사람 사인오프(review.high_signoff)와 서버 쪽 필수 승인 */
export function sameAsAuthor(r) {
  if (!r.reviewer || !r.author || r.reviewer !== r.author) return false;
  const rs = sessionIds(r.reviewerLine); const as = sessionIds(r.authorLine);
  if (rs.some((x) => as.includes(x))) return true;
  // 리뷰어 줄의 세션 ID는 그 기록의 리뷰 원문(evidence/review/)에도 나와야 인정한다 — 낱말 하나로 다른 검증자가 되지 않게(#38 리뷰 P2)
  const ev = String(r.evidenceText || '').toLowerCase();
  const inEv = (x) => new RegExp(`(?<![0-9a-z])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9a-z])`).test(ev);   // 낱말 경계로(부분 문자열 아님 — #40 리뷰 P2)
  if (rs.some((x) => !as.includes(x) && inEv(x))) return false;
  if (SUBAGENT.test(markerPart(r.reviewerLine))) return false;   // 서브에이전트는 brief · report 짝(아래 검사)이 하한
  return true;
}

/** ⑧ 판정 뒤 제품 코드 — commits: 오래된 것부터 [{ sha, files, added }](added: 그 커밋이 새로 만든 경로) · showAt(sha, 경로) → 그 커밋의 파일 원문. 판정(판정 줄·리뷰어)이 마지막으로 바뀐 커밋이 기준. np: 제품 경로가 아닌지(nonProductOf) */
export function afterVerdict(commits, reviewPath, std, showAt, roundDir = '', np = NON_PRODUCT) {
  // 기준점 = 판정 줄 · 리뷰어 · 「판정 기준」 줄 중 하나라도 마지막으로 바뀐 커밋. 재리뷰가 판정 기준(커밋)만 고쳐 적어도 그 커밋이 기준이 된다(실증 O25 — 기준이 1차 판정에 머물러 재리뷰 뒤에도 무효였다)
  // 「판정 기준:」은 리뷰 칸(§5 · 06-review.md) 어디든 — 줄 머리든 리뷰어 줄 안의 한 조각이든(O59: 「- 리뷰어(모델): … · 판정 기준: abc123」을 못 읽어 판정 뒤 변경으로 거부)
  const basisOf = (raw) => (([...(parseReview(raw, std).text || '').matchAll(/판정\s*기준[:：][^·\n]*/g)].pop() || [''])[0]).replace(/\s+/g, ' ').trim();   // 마지막 「판정 기준:」(O67)
  //   판정 기준 줄만 바뀐 커밋은 같은 커밋에 리뷰 원문(<기록>/evidence/review/) 변경이 있을 때만 기준점으로 인정한다 — 구현 쪽이 기준 줄만 고쳐 판정을 옮기지 못하게(리뷰 #29 P2)
  const evDir = reviewPath.replace(/[^/]+$/, '') + 'evidence/review/';
  //   첫 판정 뒤의 이동(판정 줄 · 리뷰어 · 판정 기준 줄이 바뀜)은 같은 커밋에 **판정 줄을 담은 리뷰 원문**(evidence/review/ 아래 — 통과 · 조건부 · 재작업 줄)이 있을 때만 인정한다.
  //   그렇지 않으면 판정 줄 글자 하나 · 기준 줄만 고쳐도 기준점이 옮겨진다(리뷰 #29 P2). 판정을 지우면(양식 그대로) 판정 없음으로 돌아간다
  const VERDICT_RAW = /^\s*(?:-\s*)?(?:\*\*)?(?:판정\s*[:：]\s*)?(?:\*\*)?(통과|조건부|재작업)(?![가-힣A-Za-z0-9_])/m;
  const rawReview = (c) => c.files.some((f) => f.startsWith(evDir) && VERDICT_RAW.test(showAt(c.sha, f) || ''));
  let key = ''; let basis = ''; let at = -1;
  commits.forEach((c, i) => { if (!c.files.includes(reviewPath)) return; const raw = showAt(c.sha, reviewPath) || ''; const r = parseReview(raw, std); const k = r.verdictLine && r.reviewer ? `${r.verdictLine}|${r.reviewer}` : ''; const b = basisOf(raw);
    if (!k) { key = ''; basis = ''; at = -1; return; }
    if (at < 0) { key = k; basis = b; at = i; return; }   // 첫 판정
    // 서브에이전트 리뷰(roundDir)는 아래의 「마지막 제품 코드 뒤 새 report」 검사가 하한이다 — 판정 줄이 바뀌면 옮기고, 기준 줄만이면 evidence/review 변경이 있어야
    const move = roundDir ? (k !== key || (b !== basis && c.files.some((f) => f.startsWith(evDir)))) : ((k !== key || b !== basis) && rawReview(c));
    if (move) { key = k; basis = b; at = i; } });
  if (at < 0) return [];
  const product = (fs) => fs.filter((f) => !np.test(f)); const p = [];
  const mixed = product(commits[at].files); if (mixed.length) p.push(`리뷰: 판정과 제품 코드를 한 커밋(${commits[at].sha.slice(0, 7)})에 섞었다: ${mixed.slice(0, 3).join(', ')} — 판정 커밋에는 리뷰 기록만`);
  // 판정 뒤 제품 경로는 **내용**으로 본다(실증 O25 · O48): 판정 커밋과 머리의 그 파일 내용이 같으면(고쳤다 되돌림 · rebase로 해시만 바뀜) 판정 그대로.
  // 내용이 하나라도 다르면 무효 — 판정 뒤 반영(P2 포함)은 다시 판정한다
  const later = commits.slice(at + 1).filter((c) => product(c.files).length);
  const headSha = showAt.head || commits[commits.length - 1].sha;
  const idAt = showAt.blob ?? ((sha, f) => showAt(sha, f));   // 실제 이력: git blob id(없음도 값) · 픽스처: 원문
  let differ;
  if (showAt.treeDiff) {
    // 실제 git(#47 재확인 2 · 3 — PM 결정 · 내용 기준): 판정 커밋 트리와 HEAD 트리가 다른 제품 경로마다, base가 그 경로를 실제로 바꿨고(merge-base blob ≠ base blob) HEAD 내용이 base와 같을 때만 「base에서 온 것」으로 빼고
    //   나머지는 판정 뒤 변경 — 이력 모양(ff · 첫 부모 뒤집기 · evil merge · 옆 브랜치)과 무관. 트리 차이를 못 읽으면 막는다(fail-closed)
    const td = showAt.treeDiff(commits[at].sha, headSha);
    differ = td === null ? ['(트리 차이를 읽지 못함)'] : product(td).filter((f) => !(showAt.fromBase && showAt.fromBase(commits[at].sha, headSha, f)));
  } else {   // 픽스처(커밋 목록만): 판정 뒤 커밋이 건드린 경로의 내용 비교
    const touched = [...new Set(later.flatMap((c) => product(c.files)))];
    differ = touched.filter((f) => idAt(commits[at].sha, f) !== idAt(headSha, f));
  }
  if (differ.length) { const by0 = later.filter((c) => c.files.some((f) => differ.includes(f))); const by = by0.length ? by0 : [{ sha: headSha }]; p.push(`리뷰: 판정 뒤에 제품 코드가 바뀌었다(${by.slice(0, 3).map((c) => c.sha.slice(0, 7)).join(', ')} —${differ.slice(0, 3).join(', ')}) — 판정 무효, 리뷰어(다른 세션 또는 리뷰 서브에이전트)가 다시 판정하고 「판정 기준: <커밋>」을 고쳐 적어 리뷰 원문(evidence/review/)과 한 커밋으로 올린다. 예: 「- 판정: 통과」 · 「- 판정 기준: ${headSha.slice(0, 7)}」(리뷰 칸 어디든 — 리뷰어 줄 안 「· 판정 기준: …」도 읽는다) + evidence/review/<라운드>.md`); }
  if (roundDir) {   // 리뷰 서브에이전트 재판정 — 마지막 제품 코드 커밋 뒤에 새 report 경로가 있어야 한다. 판정 줄만 다시 쓴 재판정을 막는다
    const isReport = (f) => f.startsWith(roundDir + '/') && /^report(-[a-z0-9-]+)?\.md$/i.test(f.slice(roundDir.length + 1));
    let last = -1; commits.forEach((c, i) => { if (i <= at && product(c.files).length) last = i; });
    if (last >= 0) {
      // 새 경로 = base에도, 마지막 제품 코드 커밋까지에도 없던 report. PR 안에서 그 경로를 처음 건드린 커밋이 추가(A)여야 base에 없던 것이다 — 처음이 수정·삭제면 base에 있던 옛 report
      const seen = new Set(commits.slice(0, last + 1).flatMap((c) => c.files.filter(isReport))); let fresh = false;
      for (const c of commits.slice(last + 1)) for (const f of c.files.filter(isReport)) { if (!seen.has(f) && (c.added || []).includes(f)) fresh = true; seen.add(f); }
      if (!fresh) p.push(`리뷰: 서브에이전트 판정에 마지막 제품 코드 커밋(${commits[last].sha.slice(0, 7)}) 뒤의 새 라운드 보고가 없다 — 새 brief-r<N>.md·report-r<N>.md를 남기고 다시 판정`);
    }
  }
  return p;
}

/** PR 판정 — 반환 [문제]. 제품 경로 판정은 코어 루트 파일 + harness.yaml work.root_files. baseYaml(base 쪽 harness.yaml 원문 — 없으면 '')을 주면 root_files를 거기서 읽는다:
 *  PR이 스스로 등재한 루트 파일은 그 PR의 scope·⑧에서 면제되지 않는다(등재는 따로 병합한 뒤에 효력). 주지 않으면(null) root의 harness.yaml */
export function prProblems(root, { base, head, changed, deleted = [], commits = null, showAt = null, baseYaml = null }) {
  const p = []; const np = baseYaml === null ? nonProductOf(root) : nonProductOfYaml(baseYaml);
  const highSignoff = highSignoffOfYaml(baseYaml === null ? rd(join(root, 'harness.yaml')) : baseYaml);
  const scopeId = (head.match(/^fdr\/([A-Z]+-\d{6}-[a-z0-9-]+)$/) || [])[1];
  // 템플릿 저장소의 규칙 변경(REP, HARNESS §9 rep/<slug>) — 기록 ID가 없다. 승인은 PR 리뷰·병합. 면제 조건은 pre-commit과 같다(check-branch-record templateRep)
  if (!templateRep(root, head, changed, np)) for (const x of judge({ branch: head, base, staged: changed, scope: scopeId ? fdrScope(root, scopeId) : [], finishing: false, np })) p.push(`브랜치·scope: ${x}`);
  for (const f of changed.filter((f) => !deleted.includes(f) && isClutter(f))) p.push(`임시 파일: ${f} — .scratch/ 또는 evidence/로`);
  // 병합 대상 — FDR PR의 base는 기록 머리 base:(없으면 work.base)와 같아야 한다. lint ⑭ · finish · pre-commit이 기록의 값으로 판정하므로, 실제 PR이 다른 곳으로 가면 그 판정이 헛것이 된다(#74 리뷰 F1).
  //   다른 FDR 브랜치 위에 쌓은 PR(base가 fdr/*)은 견주지 않는다 — 대상은 그 사슬의 끝이다
  { const pb = String(base || '').replace(/^origin\//, '');
    if (scopeId && /^FDR-/.test(scopeId) && pb && !/^fdr\//.test(pb)) { const want = fdrBase(root, scopeId) || parseWork(baseYaml ?? rd(join(root, 'harness.yaml'))).values.base || 'main';
      if (want !== pb) p.push(`병합 대상: 이 PR은 ${pb}로 가는데 ${scopeId} 기록의 대상은 ${want}다(기록 머리 base: — 없으면 work.base) — PR base를 ${want}로 바꾸거나 기록 머리에 「base: ${pb}」를 적는다`); } }
  return [...p, ...reviewProblems(root, { head, commits, showAt, np, changed, highSignoff, roundCapFrom: roundCapFromOfYaml(baseYaml ?? rd(join(root, 'harness.yaml'))) })];
}

/** 리뷰 판정(⑦·⑧) — fdr/*·plan/* 브랜치만, 반환 [「리뷰:」 문제]. 변경 파일 목록은 쓰지 않는다(⑧은 커밋 이력으로 본다). CI(prProblems)와 work.mjs finish(ff)가 같이 쓴다 */
export function reviewProblems(root, { head, commits = null, showAt = null, np = nonProductOf(root), changed = [], highSignoff = highSignoffOfYaml(rd(join(root, 'harness.yaml'))), roundCapFrom = roundCapFromOfYaml(rd(join(root, 'harness.yaml'))) }) {
  const p = [];
  const m = head.match(/^(fdr|plan)\/([A-Z]+-\d{6}-[a-z0-9-]+)$/);
  if (m && m[1] === 'plan') return planReview(root, m[2], { commits, changed, np });
  if (m) {
    const id = m[2]; const dir = join(root, recordDir(id), id);
    if (!existsSync(dir)) return [`리뷰: 기록 폴더가 없다 — ${recordDir(id)}/${id}`];
    const r = reviewOf(dir);
    const enforceRounds = !/^\d{6}$/.test(roundCapFrom) || id.split('-')[1] >= roundCapFrom;
    if (!r.verdict) p.push(`리뷰: ${id} 판정 없음 — 리뷰어(다른 세션 또는 리뷰 서브에이전트)가 ${existsSync(join(dir, '06-review.md')) ? '06-review.md §1' : 'fdr.md §5'}에 통과·재작업·조건부를 적은 뒤 병합`);
    else if (r.verdict === '재작업') p.push(`리뷰: ${id} 판정 재작업 — 고친 뒤 다시 리뷰`);
    else if (r.verdict === '조건부' && !r.condition) p.push(`리뷰: ${id} 조건부인데 조건이 없다 — "조건부(조건: …)"`);
    // REP review-round-cap(담당 2026-12-03) — 조건부의 조건은 권고를 넘긴 BL(또는 후속 FDR) ID이고 그 기록이 있어야 한다
    else if (r.verdict === '조건부') { const ids = conditionIds(r.condition); const miss = ids.filter((x) => !recordExists(root, x));
      if (!ids.length && enforceRounds) p.push(`리뷰: ${id} 조건부의 조건에 남은 권고를 넘긴 BL(또는 후속 FDR) ID가 없다 — node .harness/scripts/new-doc.mjs bl … 로 만들고 "조건부(조건: BL-…)"`);
      else if (miss.length) p.push(`리뷰: ${id} 조건부의 조건이 가리키는 기록이 없다: ${miss.join(', ')} — BL은 docs/queue/ · FDR은 docs/features/에 있어야 한다`); }
    // 차단 · 권고(REP review-round-cap) — 판정이 통과 · 조건부인데 해소 표시 없는 「차단」 행이 남으면 병합하지 않는다(권고만 조건부로 넘긴다)
    if (r.verdict === '통과' || r.verdict === '조건부') { const ob = openBlocks(r.text); if (ob.length) p.push(`리뷰: ${id} 판정이 ${r.verdict}인데 해소되지 않은 차단이 남았다(${ob.length}건 — ${ob[0].trim().slice(0, 80)}) — 고치고 재리뷰하거나, 해소됐으면 그 행에 「해소」`); }
    // 라운드 상한(REP review-round-cap) — 판정 줄 수와 서브에이전트 보고 라운드 수 중 큰 값. 상한 뒤 「차단 재리뷰」 1회만(그 차단만 고친 재리뷰)
    if (r.verdict && enforceRounds) {
      const ev0 = join(dir, 'evidence', 'review');
      const reportRounds = existsSync(ev0) ? new Set(readdirSync(ev0).map((f) => (f.match(/^report(-[a-z0-9-]+)?\.md$/i) || [null, null])).filter((m) => m[0]).map((m) => (m[1] || '').toLowerCase())).size : 0;
      const rounds = Math.max(r.verdictCount || 0, reportRounds); const cap = roundCapOf(r.risk);
      if (rounds > cap + 1) p.push(`리뷰: ${id} 리뷰 라운드 ${rounds}회 — 상한 ${cap}회(risk ${r.risk}) + 차단 재리뷰 1회를 넘었다. 남은 권고는 BL로 넘기고 조건부로, 차단이 남았으면 사람에게 보고(범위를 나눠 새 FDR)`);
      else if (rounds === cap + 1 && !/차단\s*재리뷰/.test(r.text)) p.push(`리뷰: ${id} 리뷰 라운드 ${rounds}회 — 상한 ${cap}회(risk ${r.risk}) 뒤의 재리뷰는 남은 차단만 고친 「차단 재리뷰」 1회만(판정 칸에 「차단 재리뷰」 · 범위 = 그 차단)`);
    }
    if (r.verdict && !r.reviewer) p.push(`리뷰: ${id} 리뷰어(모델) 칸이 비었다`);
    if (r.verdict && sameAsAuthor(r)) p.push(`리뷰: ${id} 리뷰어(${r.reviewerLine})가 작성자(${r.authorLine})와 같다 — 고친 쪽은 자기 검증자가 될 수 없다. 다른 세션이 리뷰했으면 리뷰어 칸에 그 세션을 적는다. 예: 「- 리뷰어(모델): Claude Code (claude-opus-5-5) · 리뷰 세션 29ad1f · 2026-12-02」(리뷰 서브에이전트면 「· 리뷰 서브에이전트」)`);
    const sub = Boolean(r.verdict) && SUBAGENT.test(markerPart(r.reviewerLine));
    if (sub) {   // 리뷰 서브에이전트(HARNESS §5) — low·medium만, 라운드마다 지시문·보고 원문 짝. 표지는 리뷰어 칸의 자기 신고(표지 없이 쓴 것은 못 잡는다 — catalog)
      if (r.risk === 'high') p.push(`리뷰: ${id} risk high는 리뷰 서브에이전트를 리뷰어로 인정하지 않는다 — 다른 세션 리뷰${highSignoff ? ' + 사람 사인오프' : ''}`);
      const ev = join(dir, 'evidence', 'review');
      const files = existsSync(ev) ? readdirSync(ev, { withFileTypes: true }).filter((e) => e.isFile() && hasText(readFileSync(join(ev, e.name), 'utf8'))).map((e) => e.name) : [];   // 빈 파일·공백·보이지 않는 문자(hasText)만인 파일·폴더는 세지 않는다
      const rounds = (k) => new Set(files.map((f) => { const m = f.match(new RegExp(`^${k}(-[a-z0-9-]+)?\\.md$`, 'i')); return m ? (m[1] || '').toLowerCase() : null; }).filter((x) => x !== null));   // brief.md ↔ report.md · brief-r2.md ↔ report-r2.md(꼬리 대소문자 무시)
      const b = rounds('brief'); const rp = rounds('report');
      if (!b.size || !rp.size) p.push(`리뷰: ${id} 리뷰어가 서브에이전트인데 evidence/review/에 지시문(brief*.md)·보고 원문(report*.md)이 없다(빈 파일·폴더는 세지 않는다)`);
      else { const odd = [...[...b].filter((x) => !rp.has(x)).map((x) => `brief${x}.md`), ...[...rp].filter((x) => !b.has(x)).map((x) => `report${x}.md`)]; if (odd.length) p.push(`리뷰: ${id} 서브에이전트 리뷰의 라운드 짝이 맞지 않는다 — ${odd.join(', ')}의 짝이 없다(라운드마다 brief-<꼬리>.md · report-<꼬리>.md)`); }
    }
    if (r.risk === 'high' && highSignoff && !hasText(r.signoff.replace(/[()（）]/g, ''))) p.push(`리뷰: ${id} risk high — 사람 사인오프(이름·날짜)가 없다`);
    if (r.verdict && commits && showAt) { const std = existsSync(join(dir, '06-review.md')); const rp = `${recordDir(id)}/${id}/${std ? '06-review.md' : 'fdr.md'}`; p.push(...afterVerdict(commits, rp, std, showAt, sub ? `${recordDir(id)}/${id}/evidence/review` : '', np)); }
  }
  return p;
}

/** plan/* PR — PLAN 기록은 파일 한 장(docs/records/PLAN-….md)이고 판정 칸이 없다. plan 통합 브랜치로 들어온 FDR마다 그 기록의 판정(⑦)을 본다.
 *  ⑧(판정 뒤 제품 코드)은 보지 않는다 — 각 FDR이 plan 브랜치에 병합될 때 이미 물었고, 여러 FDR의 커밋이 섞인 이력에서는 남의 코드가 판정 뒤로 잡힌다.
 *  FDR이 하나도 없는 PR(기록·문서만)은 판정을 요구하지 않는다 */
function planReview(root, id, { commits, changed, np }) {
  const file = join(root, recordDir(id), `${id}.md`); const dir = join(root, recordDir(id), id);
  if (!existsSync(file) && !existsSync(dir)) return [`리뷰: PLAN 기록이 없다 — ${recordDir(id)}/${id}.md`];
  const paths = [...changed, ...(commits || []).flatMap((c) => c.files)];
  const fdrs = [...new Set(paths.map((f) => (f.match(/^docs\/features\/(FDR-\d{6}-[a-z0-9-]+)\//) || [])[1]).filter(Boolean))].sort();
  return fdrs.filter((f) => existsSync(join(root, recordDir(f), f))).flatMap((f) => reviewProblems(root, { head: `fdr/${f}`, np }));
}

/** 판정 뒤 제품 코드(⑧)는 커밋 순서로 본다 — ranges 중 처음 되는 범위의 { commits(오래된 것부터 [{sha, files, added}] — added는 그 커밋이 새로 만든 경로), showAt }. CI(PR)와 work.mjs finish(ff)가 같이 쓴다 */
export function commitHistory(root, ranges, bases) {
  // 이력은 범위의 모든 커밋(첫 부모만이 아니다)에서 base(기본: 범위 왼쪽 · 그 이름 · origin/ 짝 — 부를 때 지정 가능)에 닿는 커밋을 뺀 것을 위상 순서로 걷는다.
  //   판정 커밋이 첫 부모 사슬 밖에 있어도(옆 브랜치가 fdr을 merge한 뒤 ff) 기준점을 찾는다(#47 재확인 2 P1). 판정 뒤 제품 변경은 afterVerdict가 **내용**으로 본다(showAt.treeDiff · baseBlobs)
  //   — 이력 모양(ff · 첫 부모 뒤집기 · evil merge · 옆 브랜치 --no-ff)과 무관하게 같은 답. merge 커밋은 --cc(충돌 해소 · evil merge 파일)
  const used = ranges.find((r) => gx(['rev-parse', '-q', '--verify', r.split('..')[0]], root).ok) || ranges[0];
  const left = used.split('..')[0];
  const bs = bases || [...new Set([left, left.replace(/^origin\//, ''), `origin/${left.replace(/^origin\//, '')}`])];
  const okBases = bs.filter((b) => gx(['rev-parse', '-q', '--verify', `${b}^{commit}`], root).ok);
  // -z로 읽는다 — 경로를 다듬지(trim) 않는다: 끝 공백 이름(「x.ts 」)을 잘라 ⑧이 그 파일을 못 보던 판정 우회(#39 리뷰 P2). 꼴: \x01<sha>\0 \n <상태>\0<경로>\0 …
  const logOf = (r) => gx(['log', '-z', '--topo-order', '--reverse', '--no-renames', '--cc', '--format=%x01%H', '--name-status', r, ...okBases.map((b) => `^${b}`)], root);
  const lg = [used, ...ranges.filter((r) => r !== used)].map(logOf).find((x) => x.ok);
  const commits = lg ? lg.out.split('\x01').filter((s) => s.length).map((s) => parseLogZ(s)) : null;
  const showAt = (sha, path) => { const r = gx(['show', `${sha}:${path}`], root); return r.ok ? r.out : ''; };
  // ⑧ 내용 비교는 blob id로 — 글(utf8 · 잘림 · 공백 정리)이 아니라 git 객체 이름. 없는 경로는 「(없음)」
  showAt.blob = (sha, path) => { const r = gx(['rev-parse', '-q', '--verify', `${sha}:${path}`], root); return r.ok && r.out.trim() ? r.out.trim() : '(없음)'; };
  // 두 판의 트리 차이(경로) — 실패하면 null(afterVerdict가 막는다 · fail-closed)
  showAt.treeDiff = (a, b) => { const r = gx(['diff', '-z', '--no-renames', '--name-only', a, b], root); return r.ok ? r.out.split('\0').filter(Boolean) : null; };
  showAt.head = (gx(['rev-parse', 'HEAD'], root).out || '').trim();
  // 「base에서 온 것」(#47 재확인 3 — PM 결정): base가 그 경로를 실제로 바꿨을 때만 — merge-base(판정 커밋, base)의 blob ≠ base blob 이고 HEAD blob == base blob.
  //   base가 안 바꾼 경로를 base 내용으로 되돌린 꼴(git restore --source=main -- <구현 파일>)은 판정 뒤 변경이다. merge-base를 못 구하면 base에서 온 것이 아니다(fail-closed)
  const mbCache = new Map();
  showAt.fromBase = (atSha, headSha, path) => okBases.some((b) => {
    const key = `${atSha} ${b}`; if (!mbCache.has(key)) { const r = gx(['merge-base', atSha, b], root); mbCache.set(key, r.ok ? r.out.trim() : ''); }
    const mb = mbCache.get(key); if (!mb) return false;
    // 판정 커밋도 그 경로를 바꿨으면(판정 blob ≠ merge-base blob) 브랜치와 base가 둘 다 바꾼 경로다 — 결과가 base 쪽이면 리뷰된 변경을 버린 것(충돌을 --theirs로 풂 · #47 리뷰 P2)
    const mbb = showAt.blob(mb, path); const bb = showAt.blob(b, path);
    return mbb !== bb && showAt.blob(headSha, path) === bb && showAt.blob(atSha, path) === mbb;
  });
  return { commits, showAt };
}

/** PR 변경 경로 — 삭제와 이동 전 경로까지(--no-renames: 이동은 삭제+추가). 제품 경로 판정(⑤ 브랜치·scope · ⑧ · rep/ 면제)은 전부, 임시 파일(⑥)은 삭제를 뺀 것만. CI와 work.mjs finish(ff)가 같이 쓴다 */
export function changedFiles(root, range) {
  const all = gx(['diff', '-z', '--name-only', '--no-renames', range], root); if (!all.ok) return all;   // -z(O57)
  const del = gx(['diff', '-z', '--name-only', '--no-renames', '--diff-filter=D', range], root);
  return { ok: true, changed: all.out.split('\0').filter(Boolean), deleted: del.ok ? del.out.split('\0').filter(Boolean) : [] };
}

/** PR 판정 묶음(run이 쓴다) — 변경 파일(origin/<base> 먼저)·base 쪽 harness.yaml(work.root_files — 없으면 코어 기본만)·커밋 이력을 git에서 읽어 prProblems. 반환 { problems, n } | { failed } */
export function prCheck(root, b, head) {
  const d = changedFiles(root, `origin/${b}...HEAD`); const d2 = d.ok ? d : changedFiles(root, `${b}...HEAD`);
  if (!d2.ok) return { failed: d2 };
  const by = [`origin/${b}`, b].map((r) => gx(['show', `${r}:harness.yaml`], root)).find((r) => r.ok);
  return { n: d2.changed.length, problems: prProblems(root, { base: b, head, changed: d2.changed, deleted: d2.deleted, baseYaml: by ? by.out : '', ...commitHistory(root, [`origin/${b}..HEAD`, `${b}..HEAD`]) }) };
}

/** git을 인자 배열로 부른다(셸 없음). PR이 정하는 경로(`src/$(…).ts` 같은 이름)를 셸 문자열에 넣으면 리눅스 CI에서 명령이 된다(리뷰 #29 보안 P1) */
function gx(args, cwd = ROOT) { try { return { ok: true, out: runGit(cwd, args, { raw: true }) }; } catch (e) { return { ok: false, out: String(e.stdout || ''), err: String(e.stderr || e.message || '') }; } }

/** lint 단계에 넘기는 옵션 — PR 머리 브랜치를 HARNESS_CI_HEAD로(⑭: 브랜치 없는 체크아웃에서 자기 FDR · 대상 브랜치를 안다) */
export const lintOpts = (head) => (head ? { env: { HARNESS_CI_HEAD: head } } : {});

export function run(root = ROOT, { base = '', head = '' } = {}) {
  const results = [];
  const step = (name, r) => { results.push({ name, ...r }); console.log(`${r.ok ? '✔' : '✘'} ${name}${r.ok ? '' : '\n  ' + r.out.split('\n').slice(0, 12).join('\n  ')}`); };
  const nd = (args, opts = {}) => { try { return { ok: true, out: String(runNode(root, args, opts)).trim() }; } catch (e) { return { ok: false, out: `${e.stdout || ''}${e.stderr || ''}`.trim() || String(e.message) }; } };   // 인자 배열(셸 없음)
  step('lint', nd(['.harness/scripts/lint.mjs'], lintOpts(head)));   // ⑭ — 브랜치 없는 체크아웃(PR)에서 자기 FDR이 들지 않은 겹침 쌍은 경고
  step('생성 인덱스 최신', nd(['.harness/scripts/build-index.mjs', '--check']));
  step('런타임 입구 최신', nd(['.harness/scripts/harness-build.mjs', '--check']));
  if (existsSync(join(root, 'init.mjs'))) {   // 템플릿 저장소 — 코어 전 self-test
    step('템플릿 무결성 기준 최신', nd(['.harness/scripts/template-integrity.mjs', '--check']));
    const fails = [];
    for (const f of [join(root, 'init.mjs'), ...['.harness/scripts', '.harness/scripts/lib'].flatMap((d) => readdirSync(join(root, d)).filter((n) => n.endsWith('.mjs')).map((n) => join(root, d, n))), ...readdirSync(join(root, '.claude', 'hooks')).filter((n) => /^guard-.*\.mjs$/.test(n)).map((n) => join(root, '.claude', 'hooks', n))]) {
      // ci.mjs 자신도 — 예전엔 건너뛰어 ⑧ 고정물(O67 · O68 · #47)이 PR CI에서 돌지 않았다(#47 재확인 4). self-test는 run()을 부르지 않으니 재귀 없음
      const r = nd([f, '--self-test']); if (!r.ok) fails.push(`${f.replace(root, '').replace(/\\/g, '/')}: ${r.out.split('\n').pop()}`);
    }
    step('코어 self-test', { ok: !fails.length, out: fails.join('\n') });
  }
  if (head) {
    const b = base || 'main'; const r = prCheck(root, b, head);
    if (r.failed) step('PR 변경 파일', r.failed); else step(`PR 판정 (${head} → ${b} · 파일 ${r.n})`, { ok: !r.problems.length, out: r.problems.join('\n') });
  }
  const failed = results.filter((r) => !r.ok);
  if (process.env.GITHUB_STEP_SUMMARY) { try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## harness\n\n${results.map((r) => `- ${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : `\n\n\`\`\`\n${r.out.slice(0, 3000)}\n\`\`\``}`).join('\n')}\n`); } catch { /* */ } }
  return { ok: !failed.length, results };
}

const IS_MAIN = process.argv[1] && /ci\.mjs$/.test(process.argv[1]);
if (IS_MAIN && process.argv.includes('--self-test')) {
  const { execSync, execFileSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
  const t = mkdtempSync(join(tmpdir(), 'ci-st-')); const fails = [];
  const w = (p, s) => { mkdirSync(dirname(join(t, p)), { recursive: true }); writeFileSync(join(t, p), s); };
  const lite = (id, { risk = 'low', verdict = '통과 | 재작업 | 조건부', reviewer = '', author = 'dev(a)', signoff = '' } = {}) => w(`docs/features/${id}/fdr.md`, `---\nid: ${id}\nstatus: shipped\nrisk: ${risk}\nscope: [src/a/**]\n---\n\n# ${id}\n\n- 작성: ${author} · 2026-01-01\n\n## 4. Test\n\n## 5. Review (접점 ②)\n\n- 리뷰어(모델): ${reviewer}\n- 판정: ${verdict}\n- 사람 사인오프(risk high): ${signoff}\n\n## 세션 로그\n`);
  try {
    w('harness.yaml', 'work:\n  base: main\n  root_files: [pyproject.toml, src/b/out.ts]\n');   // 루트 파일 확장(프로젝트) — 코어 기본 + pyproject.toml. 하위 경로(src/b/out.ts)는 버려져야 한다 — 아래 scope 밖·판정 뒤 시험이 그대로 잡는다
    const PR = (id, changed = [`src/a/x.ts`, `docs/features/${id}/fdr.md`]) => prProblems(t, { base: 'main', head: `fdr/${id}`, changed });
    lite('FDR-260101-blank'); if (!PR('FDR-260101-blank').some((x) => /판정 없음/.test(x))) fails.push('양식 그대로 = 판정 없음');
    lite('FDR-260101-ok', { verdict: '통과', reviewer: 'reviewer(b)' }); if (PR('FDR-260101-ok').length) fails.push('통과 오탐: ' + PR('FDR-260101-ok').join(' | '));
    lite('FDR-260101-rework', { verdict: '재작업', reviewer: 'reviewer(b)' }); if (!PR('FDR-260101-rework').some((x) => /재작업/.test(x))) fails.push('재작업 미차단');
    // O67 — §5에 재리뷰 라운드를 누적해 적으면 마지막 판정 줄 · 리뷰어 줄을 읽는다(첫 줄 옛 재작업을 읽던 막힘) · 거꾸로 마지막이 재작업이면 막는다
    { const rounds = (id, a, b) => w(`docs/features/${id}/fdr.md`, `---\nid: ${id}\nstatus: shipped\nrisk: low\nscope: [src/a/**]\n---\n\n# ${id}\n\n- 작성: dev(a) · 2026-01-01\n\n## 5. Review (접점 ②)\n\n### 1차\n- 리뷰어(모델): reviewer(b) · 2026-01-02\n- 판정: ${a}\n\n### 2차(재리뷰)\n- 리뷰어(모델): reviewer(c) · 2026-01-03\n- 판정: ${b}\n- 판정 기준: abc1234\n\n## 세션 로그\n`);
      rounds('FDR-260101-o67a', '재작업 — 오류 처리 없음', '통과'); if (PR('FDR-260101-o67a').length) fails.push('O67 누적 라운드 — 마지막 통과를 인정하지 않음: ' + PR('FDR-260101-o67a').join(' | '));
      rounds('FDR-260101-o67b', '통과', '재작업 — 회귀');
      // #47 리뷰 P1 — 「- 판정: 재작업」 뒤 「- 통과한 시험: …」 목록 줄 → 재작업 / git-safe-all 실제 §5(판정 통과 뒤 「- 재작업 고침: …」 · 라운드 이력) → 통과 / 「판정: 통과한 …」 → 판정 없음
      const s5 = (id, body) => w(`docs/features/${id}/fdr.md`, `---\nid: ${id}\nstatus: shipped\nrisk: low\nscope: [src/a/**]\n---\n\n# ${id}\n\n- 작성: dev(a) · 2026-01-01\n\n## 5. Review (접점 ②)\n\n${body}\n## 6. 다음\n`);
      s5('FDR-260101-p1a', '- 리뷰어(모델): reviewer(b) · 2026-01-02\n- 판정: 재작업 — 오류 처리 없음\n- 통과한 시험: 단위 12\n');
      if (!PR('FDR-260101-p1a').some((x) => /재작업/.test(x))) fails.push('#47 P1 판정 재작업 뒤 「- 통과한 시험」 목록 줄을 판정으로 읽음');
      s5('FDR-260101-p1b', [
        '- 리뷰어(모델): 리뷰 세션 f15e5d66 (claude-opus-5-5) · 메모: 서브에이전트 아님 · 최종 원문 `evidence/review/review-f15e5d66-3.md`',
        '- 독립성 한계(서브에이전트면 필수 — 같은 모델·구현자가 띄움 · 지시문 `evidence/review/brief*.md` · 보고 원문 `report*.md`)',
        '- 판정: 통과', '- 판정 기준: ad99b7d',
        '- 판정 기준 재확인: 리뷰어가 원문 `review-f15e5d66-3.md` 끝 절에 적음(ad99b7d 뒤 브랜치 쪽 제품 변경 0 · main merge만)',
        '- 재리뷰 3 결과: P2-1(서명 검증 · %G · pretty 별칭) 닫힘 · P3(COUNT · 셸 목록) 닫힘',
        '- 라운드 이력(구현자가 형식만 정리 — 내용은 리뷰어 원문 그대로 · 마지막 판정만 위 두 줄):',
        '  - 1차(기준 커밋 8af3846) 재작업 — 원문 `evidence/review/review-f15e5d66.md` · 차단 결함: P1',
        '  - 2차(차분 8af3846..882aaf2 · 기준 커밋 882aaf2) 조건부 — 원문 `evidence/review/review-f15e5d66-2.md` · 조건: 읽기 셸',
        '  - 3차(차분 882aaf2..ad99b7d) 통과 — 위 판정 줄',
        '- 사람 사인오프(risk high): 이 저장소 꺼짐(high_signoff false)',
        '- 재작업 고침: 882aaf2(1차 P1 · P2) · ad99b7d(2차 조건 · P3)',
        '- 종결: shipped(사람 대기: ) | closed(스펙 병합: )', ''].join('\n'));
      if (PR('FDR-260101-p1b').some((x) => /재작업|판정 없음/.test(x))) fails.push('#47 P1 git-safe-all 실제 §5를 통과로 읽지 않음: ' + PR('FDR-260101-p1b').join(' | '));
      s5('FDR-260101-p1d', '- 리뷰어(모델): reviewer(b) · 2026-01-02\n- 판정: 재작업 — 회귀\n- 통과 — 단위 시험 12(목록 줄 · 판정 키 없음)\n');
      if (!PR('FDR-260101-p1d').some((x) => /재작업/.test(x))) fails.push('#47 P1 lite에서 판정 키 없는 「- 통과 — …」 목록 줄을 판정으로 읽음');
      s5('FDR-260101-p1c','- 리뷰어(모델): reviewer(b) · 2026-01-02\n- 판정: 통과한 것 없음\n');
      if (!PR('FDR-260101-p1c').some((x) => /판정 없음/.test(x))) fails.push('#47 P1 「판정: 통과한 …」을 통과로 읽음');
      // #47 재확인 P1 — harnessC-vscode 실제 §5 꼴: 빈 「- 판정:」 + 다음 목록 줄 · 판정 키 없는 옛 기록(첫머리 「- 통과(…)」 · 아래 「- 앞 판정(…)」)
      const RV = '- 리뷰어(모델): Claude Code (claude-opus-5-5) 리뷰 세션 21a748b1 · 2026-12-02\n';
      for (const [id, body, want] of [
        ['FDR-260101-p2a', RV + '- 판정:\n- 통과(차분 재리뷰) — 앞 판정 P1 닫힘(surface.ts:741)\n- 앞 판정(기준 dbec820): 재작업(Stage impl) — P1\n', '통과'],
        ['FDR-260101-p2b', RV + '- 판정:\n\n- 통과\n- 재작업 고침: 882aaf2\n', '통과'],
        ['FDR-260101-p2c', RV + '- 판정:\n- 재작업(Stage impl) — P1(결정 어김)\n- 통과한 시험: 12\n', '재작업'],
        ['FDR-260101-p2d', RV + '- 판정:\n- 통과한 시험: 12\n', '없음'],
        ['FDR-260101-p2e', RV + '- 통과(2단계 정식 — 기준 `5b828dc` · 충돌 해소 0)\n- 앞 판정(093048b · 재작업) — 리뷰어: 리뷰 세션 21a748b1\n- 차단 결함: tools.ts:156\n- 앞 판정(093048b): 재작업 — 재개 Stage: Impl\n', '통과'],
        ['FDR-260101-p2f', RV + '- 판정: 재작업 — P1\n- 판정:\n- 통과(재리뷰)\n', '통과'],
      ]) {
        s5(id, body); const ps = PR(id);
        const got = ps.some((x) => /판정 없음/.test(x)) ? '없음' : ps.some((x) => /재작업/.test(x)) ? '재작업' : '통과';
        if (got !== want) fails.push(`#47 재확인 P1 실제 §5 꼴 ${id}: ${want}이어야 하는데 ${got} — ${ps.join(' | ')}`);
      } if (!PR('FDR-260101-o67b').some((x) => /재작업/.test(x))) fails.push('O67 누적 라운드 — 마지막 재작업을 놓침'); }
    lite('FDR-260101-self', { verdict: '통과', reviewer: 'dev(a)' }); if (!PR('FDR-260101-self').some((x) => /자기 검증자/.test(x))) fails.push('자기 리뷰 미차단');
    // O59 — 같은 모델의 다른 세션 · 서브에이전트는 다른 검증자(줄 전체로) / 같은 세션 ID · 구분 표지 없음은 같다 / 메시지에 예시
    { const M = 'Claude Code (claude-opus-5-5)';
      // [이름, 머리, 리뷰 원문(evidence/review/r.md — 없으면 null), 같은가]
      const same = [
        ['다른 세션 ID + 원문에도 그 ID', { author: `${M} · 담당 kim`, reviewer: `${M} · 리뷰 세션 29ad1f · 2026-12-02` }, '# 리뷰 — 리뷰 세션 29ad1f\n- 통과\n', false],
        ['session_ 꼴 + 원문', { author: `${M} · 세션 aa11bb`, reviewer: `${M} · session_01EjUWPs` }, 'session_01EjUWPs 리뷰 원문\n', false],
        ['서브에이전트 표지', { author: `${M} · 담당 kim`, reviewer: `${M} · 리뷰 서브에이전트` }, null, false],
        ['구분 표지 없음', { author: `${M} · 담당 kim`, reviewer: `${M} · 2026-12-02` }, null, true],
        ['같은 세션 ID', { author: `${M} · 세션 29ad1f`, reviewer: `${M} · 리뷰 세션 29ad1f` }, '리뷰 세션 29ad1f\n', true],
        ['서브에이전트 아님(부정)', { author: `${M} · 담당 kim`, reviewer: `${M} · 서브에이전트 아님` }, null, true],
        // #38 리뷰 P2 — 낱말 하나로 다른 검증자가 되지 않는다
        ['세션 ID가 원문에 없음', { author: `${M} · 담당 kim`, reviewer: `${M} · 세션 zzzz` }, null, true],
        ['세션 ID가 원문에 없음(다른 원문)', { author: `${M} · 담당 kim`, reviewer: `${M} · 세션 zzzz` }, '# 리뷰 원문 — 세션 언급 없음\n', true],
        ['날짜를 세션 ID로', { author: `${M} · 담당 kim`, reviewer: `${M} · 세션 2026-12-02` }, '세션 2026-12-02 리뷰\n', true],
        ['날짜 8자리를 세션 ID로', { author: `${M} · 담당 kim`, reviewer: `${M} · session 20261202` }, 'session 20261202\n', true],
        ['끝에 _ 붙은 같은 세션 ID', { author: `${M} · 세션 29ad1f`, reviewer: `${M} · 리뷰 세션 29ad1f_` }, '리뷰 세션 29ad1f_\n', true],
        ['낱말을 세션 ID로(숫자 없음)', { author: `${M} · 담당 kim`, reviewer: `${M} · 세션 pass` }, '- 통과(pass)\n', true],
        ['원문에 부분 문자열로만', { author: `${M} · 담당 kim`, reviewer: `${M} · 세션 ab12` }, 'xab12y 해시 안\n', true],
      ];
      same.forEach(([label, o, ev, want], n) => { const id = `FDR-260101-o59s${n}`; lite(id, { verdict: '통과', ...o }); if (ev) w(`docs/features/${id}/evidence/review/r.md`, ev); const got = PR(id).some((x) => /자기 검증자/.test(x)); if (got !== want) fails.push(`O59 리뷰어 동일 판정(${label}): ${got} ≠ ${want}`); });
      if (!PR('FDR-260101-o59s3').some((x) => /예: 「- 리뷰어\(모델\):.*리뷰 세션/.test(x))) fails.push('O59 작성자와 같다 메시지에 예시 없음'); }
    lite('FDR-260101-high', { verdict: '통과', reviewer: 'reviewer(b)', risk: 'high' }); if (!PR('FDR-260101-high').some((x) => /사인오프/.test(x))) fails.push('high 사인오프 미차단');
    lite('FDR-260101-high2', { verdict: '통과', reviewer: 'reviewer(b)', risk: 'high', signoff: '김 · 2026-01-02' }); if (PR('FDR-260101-high2').length) fails.push('high 사인오프 오탐');
    // review.high_signoff: false — base 쪽 설정이면 사인오프 없이 통과 · 서브에이전트는 여전히 거부 · PR이 스스로 끈 값(head만)은 효력 없음(baseYaml 기본 true)
    { const off = 'work:\n  base: main\n  root_files: [pyproject.toml]\nreview:\n  high_signoff: false\n';
      if (prProblems(t, { base: 'main', head: 'fdr/FDR-260101-high', changed: ['src/a/x.ts', 'docs/features/FDR-260101-high/fdr.md'], baseYaml: off }).some((x) => /사인오프/.test(x))) fails.push('high_signoff false인데 사인오프 요구');
      if (!prProblems(t, { base: 'main', head: 'fdr/FDR-260101-high', changed: ['src/a/x.ts', 'docs/features/FDR-260101-high/fdr.md'], baseYaml: 'work:\n  base: main\n' }).some((x) => /사인오프/.test(x))) fails.push('high_signoff 기본(true) 미차단');
      if (!reviewProblems(t, { head: 'fdr/FDR-260101-high', highSignoff: true }).some((x) => /사인오프/.test(x)) || reviewProblems(t, { head: 'fdr/FDR-260101-high', highSignoff: false }).some((x) => /사인오프/.test(x))) fails.push('reviewProblems highSignoff 인자'); }
    for (const [k, so] of [['z', '\u200B\u2060'], ['n', '\u0000 \u0001'], ['h', '(ㅤ)']]) { lite(`FDR-260101-highi${k}`, { verdict: '통과', reviewer: 'reviewer(b)', risk: 'high', signoff: so }); if (!PR(`FDR-260101-highi${k}`).some((x) => /사인오프/.test(x))) fails.push(`보이지 않는 문자만인 사인오프 미차단(${[...so].map((x) => 'U+' + x.codePointAt(0).toString(16).toUpperCase()).join(' ')})`); }
    lite('FDR-260101-cond', { verdict: '조건부', reviewer: 'reviewer(b)' }); if (!PR('FDR-260101-cond').some((x) => /조건이 없다/.test(x))) fails.push('조건 없는 조건부');
    // 리뷰 서브에이전트 — 증거 짝·risk high 거부
    const NOEV = (id) => PR(id).some((x) => /서브에이전트인데/.test(x)); const SUBEV = (id, f, s = 'x') => w(`docs/features/${id}/evidence/review/${f}`, s);
    lite('FDR-260101-sub', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); if (!NOEV('FDR-260101-sub')) fails.push('서브에이전트 증거 없음 미차단');
    SUBEV('FDR-260101-sub', 'brief.md'); if (!NOEV('FDR-260101-sub')) fails.push('서브에이전트 보고 원문 없음 미차단');
    lite('FDR-260101-subr', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV('FDR-260101-subr', 'report.md'); if (!NOEV('FDR-260101-subr')) fails.push('서브에이전트 지시문 없음 미차단');
    SUBEV('FDR-260101-sub', 'report.md'); if (PR('FDR-260101-sub').length) fails.push('서브에이전트 증거 짝 오탐: ' + PR('FDR-260101-sub').join(' | '));
    SUBEV('FDR-260101-sub', 'brief-r2.md'); if (!PR('FDR-260101-sub').some((x) => /라운드 짝/.test(x))) fails.push('라운드 r2 보고 없음 미차단');
    SUBEV('FDR-260101-sub', 'report-r2.md'); if (PR('FDR-260101-sub').length) fails.push('라운드 짝 오탐: ' + PR('FDR-260101-sub').join(' | '));
    lite('FDR-260101-sube', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV('FDR-260101-sube', 'brief.md', ''); SUBEV('FDR-260101-sube', 'report.md'); if (!NOEV('FDR-260101-sube')) fails.push('빈 파일을 증거로 셈');
    lite('FDR-260101-subd', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV('FDR-260101-subd', 'brief.md'); SUBEV('FDR-260101-subd', 'report.md/x.txt'); if (!NOEV('FDR-260101-subd')) fails.push('폴더를 증거로 셈');
    for (const [k, rv] of [['a', 'reviewer · 서브에이전트 (m)'], ['b', 'reviewer sub-agent (m)'], ['c', 'reviewer 서브 에이전트 (m)']]) { lite(`FDR-260101-subv${k}`, { verdict: '통과', reviewer: rv }); if (!NOEV(`FDR-260101-subv${k}`)) fails.push(`표지 변형 미탐지: ${rv}`); }
    lite('FDR-260101-subcap', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)', risk: 'High', signoff: '김 · 2026-01-02' }); SUBEV('FDR-260101-subcap', 'brief.md'); SUBEV('FDR-260101-subcap', 'report.md'); if (!PR('FDR-260101-subcap').some((x) => /risk high는 리뷰 서브에이전트/.test(x))) fails.push('risk High(대문자) 미차단');
    lite('FDR-260101-empty', { verdict: '통과', reviewer: '' }); if (!PR('FDR-260101-empty').some((x) => /칸이 비었다/.test(x))) fails.push('리뷰어 빈칸이 다음 줄을 읽음');
    w('docs/features/FDR-260101-substd/manifest.yaml', 'id: FDR-260101-substd\nrisk: medium\nscope: [src/a/**]\n'); w('docs/features/FDR-260101-substd/01-spec.md', '- 작성: dev(a) · 2026-01-01\n');
    w('docs/features/FDR-260101-substd/06-review.md', '# r\n\n- 리뷰어(모델): reviewer 서브에이전트 (m) · 일자: 2026-01-02\n\n## 1. 판정\n\n- 통과\n');
    if (!NOEV('FDR-260101-substd')) fails.push('standard 서브에이전트 증거 없음 미차단');
    SUBEV('FDR-260101-substd', 'brief.md'); SUBEV('FDR-260101-substd', 'report.md'); if (PR('FDR-260101-substd').length) fails.push('standard 서브에이전트 짝 오탐: ' + PR('FDR-260101-substd').join(' | '));
    if (!prProblems(t, { base: 'main', head: 'rep/x', changed: ['.harness/HARNESS.md'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('템플릿 아닌 저장소의 rep/ 브랜치 미차단');
    w('init.mjs', '//'); w('.harness/tiers/S/harness.yaml', 'x');
    if (prProblems(t, { base: 'main', head: 'rep/x', changed: ['.harness/HARNESS.md', 'init.mjs', '.harness/tiers/S/harness.yaml'] }).length) fails.push('템플릿 REP 브랜치 오탐');
    if (!prProblems(t, { base: 'main', head: 'rep/x', changed: ['.harness/HARNESS.md', 'src/a/x.ts'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('init.mjs·tiers가 있어도 rep/ 브랜치의 제품 코드 미차단');
    if (!prProblems(t, { base: 'main', head: 'rep/Bad_Slug', changed: ['.harness/HARNESS.md'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('rep/ 슬러그 형식 밖 미차단');
    // M1 — 루트 파일은 코어 기본 목록 + work.root_files만 제품 경로가 아니다(package.json·main.py는 제품)
    if (!prProblems(t, { base: 'main', head: 'rep/x', changed: ['.harness/HARNESS.md', 'package.json'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('rep/ 브랜치의 루트 제품 파일 미차단');
    if (prProblems(t, { base: 'main', head: 'rep/x', changed: ['README.md', 'harness.yaml', 'pyproject.toml'] }).length) fails.push('rep/ 브랜치의 코어·확장 루트 파일 오탐');
    rmSync(join(t, '.harness', 'tiers'), { recursive: true, force: true });   // 보조 표지 하나씩 — 둘 다 있어야 면제
    if (!prProblems(t, { base: 'main', head: 'rep/x', changed: ['.harness/HARNESS.md'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('init.mjs만 있는 저장소의 rep/ 브랜치 미차단');
    rmSync(join(t, 'init.mjs')); w('.harness/tiers/S/harness.yaml', 'x');
    if (!prProblems(t, { base: 'main', head: 'rep/x', changed: ['.harness/HARNESS.md'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('tiers만 있는 저장소의 rep/ 브랜치 미차단');
    rmSync(join(t, '.harness', 'tiers'), { recursive: true, force: true });
    // N3 — 리뷰어 줄 메모 조각의 표지는 보지 않는다 · D5 — 영폭 문자만 든 파일은 증거가 아니다
    lite('FDR-260101-subn', { verdict: '통과', reviewer: 'codex (다른 세션) · 메모: 서브에이전트 아님' }); if (PR('FDR-260101-subn').length) fails.push('메모 속 표지 오탐: ' + PR('FDR-260101-subn').join(' | '));
    // 라벨 없는 부정문 조각도 표지가 아니다(harnessC-vscode 조각 9) · 부정이 아닌 조각은 그대로 표지
    for (const [rv, want] of [['claude (다른 세션) · 서브에이전트 아님 · 2026-01-02', false], ['claude · 서브에이전트가 아닙니다', false], ['codex · not a subagent', false], ['codex · non-subagent review', false], ['reviewer · 서브에이전트 (haiku)', true], ['reviewer 서브에이전트 (haiku) · 메모: 아님 아님', true], ['리뷰 서브에이전트(haiku) — 하위 서브에이전트 아님', true], ['codex · 서브에이전트 아님 · 리뷰 서브에이전트 보고', true]]) {
      if (SUBAGENT.test(markerPart(rv)) !== want) fails.push(`서브에이전트 표지 판별 「${rv}」: 기대 ${want}`);
    }
    lite('FDR-260101-subz', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV('FDR-260101-subz', 'brief.md', '\u200B\u200C\u2060\uFEFF\n'); SUBEV('FDR-260101-subz', 'report.md'); if (!NOEV('FDR-260101-subz')) fails.push('영폭 문자만인 파일을 증거로 셈');
    for (const [k, ch] of [['h', '\u3164'], ['p', '\u2800']]) { lite(`FDR-260101-subf${k}`, { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV(`FDR-260101-subf${k}`, 'brief.md', ch.repeat(3) + '\n'); SUBEV(`FDR-260101-subf${k}`, 'report.md'); if (!NOEV(`FDR-260101-subf${k}`)) fails.push(`채움 문자(U+${ch.codePointAt(0).toString(16).toUpperCase()})만인 파일을 증거로 셈`); }
    lite('FDR-260101-subw', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV('FDR-260101-subw', 'brief.md', ' \n\t\n'); SUBEV('FDR-260101-subw', 'report.md'); if (!NOEV('FDR-260101-subw')) fails.push('공백만인 파일을 증거로 셈');
    lite('FDR-260101-subu', { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV('FDR-260101-subu', 'brief-R2.md'); SUBEV('FDR-260101-subu', 'report-r2.md'); if (PR('FDR-260101-subu').length) fails.push('꼬리 대소문자 짝 오탐: ' + PR('FDR-260101-subu').join(' | '));
    lite('FDR-260101-subhi', { verdict: '통과', reviewer: 'reviewer subagent (m)', risk: 'high', signoff: '김 · 2026-01-02' }); w('docs/features/FDR-260101-subhi/evidence/review/brief-r1.md', 'b'); w('docs/features/FDR-260101-subhi/evidence/review/report-r1.md', 'r');
    if (!PR('FDR-260101-subhi').some((x) => /risk high는 리뷰 서브에이전트/.test(x))) fails.push('high 서브에이전트 미차단');
    if (!PR('FDR-260101-ok', ['src/b/out.ts']).some((x) => /scope 밖/.test(x))) fails.push('scope 밖 미차단');
    if (!PR('FDR-260101-ok', ['main.py']).some((x) => /scope 밖/.test(x))) fails.push('scope 밖 루트 제품 파일 미차단');
    if (PR('FDR-260101-ok', ['pyproject.toml', 'AGENTS.md']).length) fails.push('work.root_files·코어 루트 파일 오탐: ' + PR('FDR-260101-ok', ['pyproject.toml', 'AGENTS.md']).join(' | '));
    // N1 — root_files는 base 쪽에서 읽는다: head만 등재한 pyproject.toml은 이 PR에서 제품 경로(scope 밖·판정 뒤), base가 등재했으면 면제
    const PRb = (baseYaml, changed, commits = null) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-ok', changed, baseYaml, commits, showAt: commits ? (sha) => (sha[0] === 'v' ? readFileSync(join(t, 'docs/features/FDR-260101-ok/fdr.md'), 'utf8') : '') : null });
    if (!PRb('', ['pyproject.toml']).some((x) => /scope 밖/.test(x))) fails.push('head만 등재한 루트 파일(base에 없음)을 scope에서 면제');
    if (!PRb('work:\n  root_files: [other.cfg]\n', ['pyproject.toml']).some((x) => /scope 밖/.test(x))) fails.push('base에 없는 루트 파일을 head 등재로 면제');
    if (PRb('work:\r\n  root_files:\r\n    - pyproject.toml\r\n', ['pyproject.toml']).length) fails.push('base가 등재한 루트 파일 오탐');
    if (!PRb('work:\n  root_files: [src/b/out.ts]\n', ['src/b/out.ts']).some((x) => /scope 밖/.test(x))) fails.push('base의 root_files 하위 경로를 버리지 않음');
    if (!PRb('', ['docs/features/FDR-260101-ok/fdr.md'], [{ sha: 'v1', files: ['docs/features/FDR-260101-ok/fdr.md'], added: [] }, { sha: 'a2', files: ['pyproject.toml'], added: [] }]).some((x) => /판정 뒤/.test(x))) fails.push('판정 뒤 head만 등재한 루트 파일 미차단');
    // N2 — 제어(Cc)·서식(Cf)·사용 영역(Co) 문자만인 파일도 증거가 아니다
    for (const [k, s] of [['c', '\u0000\u0001\u007F\u0085'], ['f', '؀￹\u{13430}'], ['o', '\u{F0000}']]) { lite(`FDR-260101-subc${k}`, { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV(`FDR-260101-subc${k}`, 'brief.md', s + '\n'); SUBEV(`FDR-260101-subc${k}`, 'report.md'); if (!NOEV(`FDR-260101-subc${k}`)) fails.push(`${{ c: '제어', f: '서식', o: '사용 영역' }[k]} 문자만인 파일을 증거로 셈`); }
    // D3 — 미할당 Cn·비문자·결합 문자만인 파일도 증거가 아니다 / 한 글자(문자·숫자·부호·기호)면 글이다
    for (const [k, s] of [['n', '\u0378\u0379'], ['x', '\uFFFE\uFFFF\u{10FFFF}'], ['m', '\u0300\u0301\u20DD']]) { lite(`FDR-260101-subq${k}`, { verdict: '통과', reviewer: 'reviewer 서브에이전트 (m)' }); SUBEV(`FDR-260101-subq${k}`, 'brief.md', s + '\n'); SUBEV(`FDR-260101-subq${k}`, 'report.md'); if (!NOEV(`FDR-260101-subq${k}`)) fails.push(`${{ n: '미할당', x: '비문자', m: '결합 문자' }[k]} 문자만인 파일을 증거로 셈`); }
    for (const s of ['가', '7', '-', '→', '\uFFFD']) if (!hasText(s)) fails.push(`보이는 한 글자를 빈 값으로 봄(U+${s.codePointAt(0).toString(16).toUpperCase()})`);
    if (!PR('FDR-260101-ok', ['src/a/.tmp-probe.mjs']).some((x) => /임시 파일/.test(x))) fails.push('임시 파일 미차단');
    if (!prProblems(t, { base: 'main', head: 'feature/x', changed: ['src/a.ts'] }).some((x) => /기록 ID 형식/.test(x))) fails.push('기록 아닌 브랜치 미차단');
    // 병합 대상 — PR base ≠ 기록의 대상(base: · 없으면 work.base)이면 거부 · 같으면 통과 · fdr/* 위에 쌓은 PR은 견주지 않는다 · lint에는 머리 브랜치를 넘긴다
    { const T = (base, yaml) => prProblems(t, { base, head: 'fdr/FDR-260101-ok', changed: ['src/a/x.ts', 'docs/features/FDR-260101-ok/fdr.md'], ...(yaml === undefined ? {} : { baseYaml: yaml }) }).filter((x) => /^병합 대상/.test(x));
      const okP = join(t, 'docs/features/FDR-260101-ok/fdr.md'); const ok0 = readFileSync(okP, 'utf8'); const setB = (b) => w('docs/features/FDR-260101-ok/fdr.md', ok0.replace(/^---\r?\n/, (m) => `${m}base: ${b}\n`));
      if (T('main').length || T('origin/main').length || !T('hold/x').length || T('fdr/FDR-260101-high').length || !T('main', 'work:\n  base: dev\n').length || T('dev', 'work:\n  base: dev\n').length) fails.push('병합 대상: base 칸 없는 기록(work.base) 판정');
      setB('hold/x'); if (T('hold/x').length || T('origin/hold/x').length || !T('main').some((x) => x.includes('hold/x'))) fails.push('병합 대상: base: hold/x 기록 판정');
      setB('fdr/FDR-260101-high'); if (T('main').length || !T('hold/x').length) fails.push('병합 대상: fdr/*를 적은 기록은 work.base로');
      w('docs/features/FDR-260101-ok/fdr.md', ok0);
      if (lintOpts('fdr/FDR-260101-ok').env?.HARNESS_CI_HEAD !== 'fdr/FDR-260101-ok' || lintOpts('').env) fails.push('lint에 PR 머리 브랜치를 넘기지 않음'); }
    if (prProblems(t, { base: 'main', head: 'rfc/RFC-260101-q', changed: ['src/any.ts'] }).some((x) => /리뷰/.test(x))) fails.push('rfc PR에 리뷰 요구');
    // plan/* — PLAN은 파일 한 장. 기록·문서만이면 판정을 요구하지 않고, 들어온 FDR은 그 기록의 판정을 본다
    const PLP = (changed, commits = null) => reviewProblems(t, { head: 'plan/PLAN-260101-p', changed, commits });
    if (!PLP(['docs/decisions/ADR-260101-a.md']).some((x) => /PLAN 기록이 없다/.test(x))) fails.push('plan: 기록 없음 미차단');
    w('docs/records/PLAN-260101-p.md', '# PLAN-260101-p\n\n- 작성: dev(a) · 담당 a · 2026-01-01\n');
    if (PLP(['docs/decisions/ADR-260101-a.md', 'docs/records/PLAN-260101-p.md']).length) fails.push('plan: 문서만인 PR에 판정 요구 — ' + PLP(['docs/decisions/ADR-260101-a.md']).join(' | '));
    if (!PLP(['docs/features/FDR-260101-blank/fdr.md', 'src/a/x.ts']).some((x) => /FDR-260101-blank 판정 없음/.test(x))) fails.push('plan: 들어온 FDR의 판정 없음 미차단');
    if (PLP([], [{ sha: 'a1', files: ['docs/features/FDR-260101-ok/fdr.md'], added: [] }, { sha: 'a2', files: ['src/a/x.ts'], added: [] }]).length) fails.push('plan: 판정 있는 FDR 오탐(⑧은 plan에서 보지 않는다)');
    // standard 06-review.md
    w('docs/features/FDR-260101-std/manifest.yaml', 'id: FDR-260101-std\nrisk: medium\nscope: [src/a/**]\n'); w('docs/features/FDR-260101-std/01-spec.md', '- 작성: dev(a) · 2026-01-01\n');
    w('docs/features/FDR-260101-std/06-review.md', '# r\n\n- 리뷰어(모델): reviewer(b) · 일자: 2026-01-02\n\n## 1. 판정\n\n- 통과 | 재작업(재개 Stage: ) | 조건부(조건: )\n');
    if (!PR('FDR-260101-std').some((x) => /06-review\.md §1/.test(x))) fails.push('standard 양식 = 판정 없음');
    w('docs/features/FDR-260101-std/06-review.md', '# r\n\n- 리뷰어(모델): reviewer(b) · 일자: 2026-01-02\n\n## 1. 판정\n\n- 조건부(조건: 로그 레벨 낮춤 BL-260101-loglevel)\n');
    w('docs/queue/BL-260101-loglevel.md', '# BL\n');
    if (PR('FDR-260101-std').length) fails.push('standard 조건부(조건 있음) 오탐: ' + PR('FDR-260101-std').join(' | '));
    // REP review-round-cap(담당 2026-12-03) — 조건부 = 권고를 BL로 · 차단이 남으면 막힘 · 라운드 상한(low · medium 2 · high 5) + 차단 재리뷰 1회
    { const cap = (id, body, risk = 'low') => w(`docs/features/${id}/fdr.md`, `---\nid: ${id}\nstatus: shipped\nrisk: ${risk}\nscope: [src/a/**]\n---\n\n# ${id}\n\n- 작성: dev(a) · 2026-01-01\n\n## 5. Review (접점 ②)\n\n${body}\n## 세션 로그\n`);
      const has = (id, re) => PR(id).some((x) => re.test(x)); const none = (id) => PR(id).filter((x) => /라운드|차단|BL|조건부/.test(x));
      cap('FDR-260101-cnoid', '- 리뷰어(모델): reviewer(b)\n- 판정: 조건부(조건: 로그 레벨은 나중에)\n'); if (!has('FDR-260101-cnoid', /BL\(또는 후속 FDR\) ID가 없다/)) fails.push('조건부 — BL ID 없는 조건 미차단');
      cap('FDR-260101-cmiss', '- 리뷰어(모델): reviewer(b)\n- 판정: 조건부(조건: BL-260101-ghost)\n'); if (!has('FDR-260101-cmiss', /가리키는 기록이 없다: BL-260101-ghost/)) fails.push('조건부 — 없는 BL 미차단');
      cap('FDR-260101-cfdr', '- 리뷰어(모델): reviewer(b)\n- 판정: 조건부(조건: 후속 FDR-260101-std)\n'); if (none('FDR-260101-cfdr').length) fails.push('조건부 — 있는 후속 FDR 오탐: ' + none('FDR-260101-cfdr').join(' | '));
      cap('FDR-260101-blk', '| # | 등급 | 지적 |\n|---|---|---|\n| B1 | 차단 | 게이트 우회 |\n| B2 | 권고 | 이름 |\n\n- 리뷰어(모델): reviewer(b)\n- 판정: 조건부(조건: BL-260101-loglevel)\n'); if (!has('FDR-260101-blk', /해소되지 않은 차단이 남았다\(1건/)) fails.push('차단 남은 조건부 미차단');
      cap('FDR-260101-blkok', '| # | 등급 | 지적 |\n|---|---|---|\n| B1 | 차단 | 게이트 우회 — 해소(r2) |\n| B2 | 권고 | 이름 |\n\n- 리뷰어(모델): reviewer(b)\n- 판정: 조건부(조건: BL-260101-loglevel)\n'); if (none('FDR-260101-blkok').length) fails.push('해소된 차단 오탐: ' + none('FDR-260101-blkok').join(' | '));
      cap('FDR-260101-blkrw', '| B1 | 차단 | 게이트 우회 |\n\n- 리뷰어(모델): reviewer(b)\n- 판정: 재작업\n'); if (has('FDR-260101-blkrw', /해소되지 않은 차단/)) fails.push('재작업 판정에 차단 검사 오탐');
      const r = (n, last = '통과') => Array.from({ length: n }, (_, i) => `### r${i + 1}\n- 리뷰어(모델): reviewer(b)\n- 판정: ${i === n - 1 ? last : '재작업'}\n`).join('\n');
      cap('FDR-260101-r2', r(2)); if (none('FDR-260101-r2').length) fails.push('2라운드(low) 오탐: ' + none('FDR-260101-r2').join(' | '));
      cap('FDR-260101-r3', r(3)); if (!has('FDR-260101-r3', /라운드 3회 — 상한 2회.*차단 재리뷰/)) fails.push('low 3라운드(차단 재리뷰 표시 없음) 미차단');
      cap('FDR-260101-r3b', r(3, '통과 — 차단 재리뷰(B1만)')); if (none('FDR-260101-r3b').length) fails.push('low 상한 뒤 차단 재리뷰 1회 오탐: ' + none('FDR-260101-r3b').join(' | '));
      cap('FDR-260101-r4', r(4, '통과 — 차단 재리뷰')); if (!has('FDR-260101-r4', /라운드 4회 — 상한 2회.*넘었다/)) fails.push('low 4라운드 미차단');
      const old = 'FDR-260101-old-review';
      cap(old, r(5, '조건부(조건: 옛 기록 정정)'));
      const oldCheck = () => reviewProblems(t, { head: `fdr/${old}`, roundCapFrom: '260102' });
      if (oldCheck().length) fails.push('전환일 이전 FDR에 새 상한이나 조건 형식 소급');
      cap(old, r(5, '조건부(조건: 옛 기록 정정)') + '| B1 | 차단 | 미해소 · AC-1 위반 |\n');
      if (!oldCheck().some((x) => /해소되지 않은 차단/.test(x))) fails.push('전환일 이전 기록의 미해소 차단 미검출');
      cap(old, r(5, '조건부(조건: BL-260101-ghost)'));
      if (!oldCheck().some((x) => /가리키는 기록이 없다/.test(x))) fails.push('전환일 이전 명시한 BL 누락 미검출');
      cap('FDR-260101-rh5', r(5), 'high'); if (PR('FDR-260101-rh5').some((x) => /라운드/.test(x))) fails.push('high 5라운드 오탐');
      cap('FDR-260101-rh7', r(7, '통과 — 차단 재리뷰'), 'high'); if (!has('FDR-260101-rh7', /라운드 7회 — 상한 5회/)) fails.push('high 7라운드 미차단');
      cap('FDR-260101-rsub', '- 리뷰어(모델): reviewer 서브에이전트 (m)\n- 판정: 통과\n'); for (const n of ['1', '2', '3']) { w(`docs/features/FDR-260101-rsub/evidence/review/brief-r${n}.md`, 'b'); w(`docs/features/FDR-260101-rsub/evidence/review/report-r${n}.md`, 'r'); }
      if (!has('FDR-260101-rsub', /라운드 3회/)) fails.push('서브에이전트 보고 3라운드(판정 줄 하나) 미차단');
    }
    // ⑧ 판정 뒤 제품 코드 — 커밋 순서를 픽스처로. sha 첫 글자 v = 판정이 적힌 원문, a = 양식 그대로
    const RP = 'docs/features/FDR-260101-ok/fdr.md'; const judged = readFileSync(join(t, RP), 'utf8'); const blank = judged.replace('- 판정: 통과', '- 판정: 통과 | 재작업 | 조건부');
    const showAt = (sha) => (sha[0] === 'v' ? judged : blank);
    const PRc = (commits) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-ok', changed: ['src/a/x.ts', RP], commits, showAt });
    const c = (sha, ...files) => ({ sha, files: files.map((x) => x.replace(/^[+]/, '')), added: files.filter((x) => x.startsWith('+')).map((x) => x.slice(1)) });   // '+경로' = 그 커밋이 새로 만든 경로(A)
    if (PRc([c('a1', 'src/a/x.ts', RP), c('v1', RP)]).length) fails.push('판정 전 코드 오탐: ' + PRc([c('a1', 'src/a/x.ts', RP), c('v1', RP)]).join(' | '));
    if (!PRc([c('v1', RP), c('a2', 'src/a/x.ts')]).some((x) => /판정 뒤/.test(x))) fails.push('판정 뒤 코드 미차단');
    if (!PRc([c('v1', RP, 'src/a/x.ts')]).some((x) => /섞었다/.test(x))) fails.push('판정·코드 한 커밋 미차단');
    if (PRc([c('v1', RP), c('a3', 'docs/features/FDR-260101-ok/evidence/r.txt')]).length) fails.push('판정 뒤 기록만 오탐');
    if (!PRc([c('v1', RP), c('a3', 'package.json')]).some((x) => /판정 뒤/.test(x))) fails.push('판정 뒤 루트 제품 파일 미차단');
    if (!PRc([c('v1', RP), c('a3', 'harness.yaml', 'src/b/out.ts')]).some((x) => /판정 뒤/.test(x))) fails.push('work.root_files에 넣은 하위 경로가 판정 뒤 검사에서 빠짐');
    if (PRc([c('v1', RP), c('a3', 'pyproject.toml', 'README.md')]).length) fails.push('판정 뒤 코어·확장 루트 파일 오탐');
    if (PRc([c('v1', RP), c('a4', RP), c('a5', 'src/a/x.ts'), c('v2', RP)]).length) fails.push('재판정 뒤 오탐');
    // O25 · O48 — 판정 뒤 제품 경로는 내용으로. 경로별 원문 픽스처: k = 판정 기준 줄만 더한 재리뷰
    { const src = { v1: 'A', a2: 'B', a3: 'A', k3: 'B', b4: 'C' };
      const show2 = (sha, path) => (path === RP ? (sha[0] === 'v' ? judged : sha[0] === 'k' || sha[0] === 'j' ? judged.replace('- 판정: 통과', sha[0] === 'k' ? '- 판정: 통과\n- 판정 기준: 1234abc (재리뷰 — 반영 뒤)' : '- 판정: 통과.') : blank) : path.includes('/evidence/review/') ? (sha.endsWith('n') ? '메모만 — 판정 없음\n' : '# 재리뷰 원문\n- 통과 — 반영 확인\n') : src[sha] ?? '');
      const PRd = (commits) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-ok', changed: ['src/a/x.ts', RP], commits, showAt: show2 });
      if (PRd([c('v1', RP), c('a2', 'src/a/x.ts'), c('a3', 'src/a/x.ts')]).length) fails.push('O25 판정 뒤 고쳤다 되돌림(내용 같음) 오탐');
      if (!PRd([c('v1', RP), c('a2', 'src/a/x.ts')]).some((x) => /판정 뒤.*src\/a\/x\.ts/.test(x))) fails.push('O48 판정 뒤 반영(내용 다름) 미차단');
      const EV = 'docs/features/FDR-260101-ok/evidence/review/re-review.md';
      if (PRd([c('v1', RP), c('a2', 'src/a/x.ts'), c('k3', RP, EV)]).length) fails.push('O25 재리뷰(판정 기준 줄 + 리뷰 원문)면 기준이 옮겨져야');
      if (!PRd([c('v1', RP), c('a2', 'src/a/x.ts'), c('k3', RP)]).some((x) => /판정 뒤/.test(x))) fails.push('#29 P2 리뷰 원문 없이 판정 기준 줄만 고친 커밋이 기준점을 옮김');
      if (!PRd([c('v1', RP), c('a2', 'src/a/x.ts'), c('k3n', RP, EV)]).some((x) => /판정 뒤/.test(x))) fails.push('#29 P2 판정 줄 없는 evidence 파일로 기준점이 옮겨짐');
      if (!PRd([c('v1', RP), c('a2', 'src/a/x.ts'), c('j3', RP)]).some((x) => /판정 뒤/.test(x))) fails.push('#29 P2 판정 줄 글자 하나(마침표)로 기준점이 옮겨짐');
      if (!PRd([c('v1', RP), c('a2', 'src/a/x.ts'), c('k3', RP, EV), c('b4', 'src/a/x.ts')]).some((x) => /판정 뒤/.test(x))) fails.push('재리뷰 뒤 다시 바꾼 코드 미차단');
      // O67 — 판정 줄을 라운드마다 덧붙인 재리뷰(첫 줄은 그대로 · 마지막 줄 · 판정 기준이 새것) + 리뷰 원문이면 기준이 옮겨진다
      { const show4 = (sha, path) => (path === RP && sha[0] === 'm' ? judged.replace('- 판정: 통과', '- 판정: 통과\n\n### 2차\n- 리뷰어(모델): reviewer(c)\n- 판정: 통과 — 반영 확인\n- 판정 기준: 1234abc') : show2(sha, path));
        const PRm = (commits) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-ok', changed: ['src/a/x.ts', RP], commits, showAt: show4 });
        { const rr = PRm([c('v1', RP), c('a2', 'src/a/x.ts'), c('m3', RP, EV)]); if (rr.length) fails.push('O67 누적 재리뷰 + 원문이면 기준이 옮겨져야: ' + rr.join(' | ')); }
        if (!PRm([c('v1', RP), c('a2', 'src/a/x.ts'), c('m3', RP)]).some((x) => /판정 뒤/.test(x))) fails.push('O67 원문 없이 누적 라운드만 더한 커밋이 기준점을 옮김'); }
      // O67 — 판정 줄 · 리뷰어는 그대로 두고 「판정 기준:」만 새로 덧붙인 재리뷰(+ 원문) — 마지막 기준을 읽어야 기준점이 옮겨진다
      { const show5 = (sha, path) => (path === RP && sha[0] === 'q' ? judged.replace('- 판정: 통과', '- 판정: 통과\n- 판정 기준: 1111aaa') : path === RP && sha[0] === 'n' ? judged.replace('- 판정: 통과', '- 판정: 통과\n- 판정 기준: 1111aaa\n- 판정: 통과\n- 판정 기준: 2222bbb') : path === 'src/a/x.ts' ? (sha === 'q1' ? 'A' : 'B') : show2(sha, path));   /* 제품 파일은 판정 뒤 바뀜(q1 A → B) */
        const PRn = (commits) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-ok', changed: ['src/a/x.ts', RP], commits, showAt: show5 });
        { const rr = PRn([c('q1', RP), c('a2', 'src/a/x.ts'), c('n3', RP, EV)]); if (rr.length) fails.push('O67 마지막 판정 기준을 읽지 않음: ' + rr.join(' | ')); } }
      // O59 — 「판정 기준:」이 리뷰어 줄 안의 한 조각이어도 읽는다(i = 리뷰어 줄 끝에 「· 판정 기준: …」) · 메시지에 예시
      const show3 = (sha, path) => (path === RP && sha[0] === 'i' ? judged.replace(/(- 리뷰어\(모델\):[^\n]*)/, '$1 · 판정 기준: 1234abc (재리뷰)') : show2(sha, path));
      const PRi = (commits) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-ok', changed: ['src/a/x.ts', RP], commits, showAt: show3 });
      { const r = PRi([c('v1', RP), c('a2', 'src/a/x.ts'), c('i3', RP, EV)]); if (r.length) fails.push('O59 리뷰어 줄 안 「판정 기준:」 + 리뷰 원문이면 기준이 옮겨져야: ' + r.join(' | ')); }
      if (!PRi([c('v1', RP), c('a2', 'src/a/x.ts'), c('i3', RP)]).some((x) => /판정 뒤/.test(x))) fails.push('O59 리뷰 원문 없이 리뷰어 줄 안 기준만 고친 커밋이 기준점을 옮김');
      if (!PRd([c('v1', RP), c('a2', 'src/a/x.ts')]).some((x) => /예: 「- 판정: 통과」/.test(x))) fails.push('O59 판정 뒤 메시지에 예시 없음'); }
    { const src = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n'); const st0 = src.findIndex((l) => l.startsWith("if (IS_MAIN && process.argv.includes('--self-test')")); const st1 = src.findIndex((l) => l.startsWith("if (IS_MAIN && !process.argv.includes('--self-test')")); const head = [...src.slice(0, st0), ...src.slice(st1)];   // self-test 블록(임시 저장소 도우미)은 뺀다
      const bad = head.filter((l) => /\b(sh|execSync)\(`git [^`]*\$\{/.test(l));
      if (bad.length) fails.push('셸 문자열 git 호출에 ${…}(PR이 정한 값이 셸로 들어간다): ' + bad.map((l) => l.trim().slice(0, 60)).join(' | ')); }
    // #29 P1 ① · ② — 실제 이력(commitHistory): 내용 비교는 blob id · 병합 커밋의 충돌 해소/evil 변경도 본다 · main 받기만은 통과
    { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
      const r = mkdtempSync(join(tmpdir(), 'ci-o25-')); const G = (x) => execSync(`git ${x}`, { cwd: r, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
      const W = (p, b) => { mkdirSync(dirname(join(r, p)), { recursive: true }); writeFileSync(join(r, p), b); };
      const AV = (from) => { const h = commitHistory(r, [`${from}..HEAD`]); return afterVerdict(h.commits, RP, false, h.showAt); };
      try {
        G('init -q -b main'); G('config user.email t@t'); G('config user.name t'); G('config core.autocrlf false');
        W('src/a.ts', 'x'); W('src/m.ts', 'm'); W('src/big.bin', Buffer.alloc(1100000, 1)); G('add -A'); G('commit -q -m base'); const base = G('rev-parse HEAD');
        G('switch -q -c fdr/x'); W('src/a.ts', 'x1'); W('src/b.ts', 'b'); G('add -A'); G('commit -q -m impl'); W(RP, judged); G('add -A'); G('commit -q -m verdict');
        W('src/a.ts', 'x1 '); G('add -A'); G('commit -q -m ws');   // 끝 공백 하나
        if (!AV('main').some((x) => /판정 뒤.*src\/a\.ts/.test(x))) fails.push('#29 P1 앞뒤 공백 변경을 같음으로 봄');
        W('src/a.ts', 'x1'); G('add -A'); G('commit -q -m revert'); if (AV('main').length) fails.push('#29 되돌림(같은 blob) 오탐: ' + AV('main').join(' | '));
        const big = Buffer.alloc(1100000, 1); big[1099999] = 2; W('src/big.bin', big); G('add -A'); G('commit -q -m big');
        if (!AV('main').some((x) => /src\/big\.bin/.test(x))) fails.push('#29 P1 1MB 넘는 · 바이너리 변경을 같음으로 봄');
        W('src/big.bin', Buffer.alloc(1100000, 1)); G('add -A'); G('commit -q -m big-revert');
        W('src/e.ts', ''); G('add -A'); G('commit -q -m empty'); if (!AV('main').some((x) => /src\/e\.ts/.test(x))) fails.push('#29 P1 빈 파일 생성을 같음으로 봄');
        G('rm -q src/e.ts'); G('commit -q -m rm-empty');
        // main 받기(충돌 없음) — 통과 / evil merge(병합하며 제품 파일을 고침) — 무효
        G('switch -q main'); W('src/m.ts', 'm2'); G('add -A'); G('commit -q -m main2'); G('switch -q fdr/x'); G('merge -q --no-edit main');
        if (AV('main').length) fails.push('#29 main 받기(깨끗한 병합) 오탐: ' + AV('main').join(' | '));
        G('switch -q main'); W('src/m.ts', 'm3'); G('add -A'); G('commit -q -m main3'); G('switch -q fdr/x'); G('merge -q --no-commit main'); W('src/b.ts', 'evil'); G('add -A'); G('commit -q -m evil-merge');   // b.ts는 판정 뒤 다른 커밋이 건드리지 않았다 — 병합 커밋만 본다
        if (!AV('main').some((x) => /판정 뒤.*src\/b\.ts/.test(x))) fails.push('#29 P1 evil merge(병합하며 바꾼 제품 코드) 미차단');
        // 보안 P1 — PR이 정한 파일 이름이 셸로 해석되지 않는다: 실행되면 표식 폴더(pwn*)가 생긴다(무해한 mkdir · R21)
        const names = ['src/n $(mkdir pwn1).ts', 'src/n `mkdir pwn2`.ts', 'src/n;mkdir pwn3;.ts', "src/n'q' x.ts", ...(process.platform === 'win32' ? [] : ['src/n"$(mkdir pwn4)".ts'])];
        for (const n of names) W(n, 'n'); G('add -A'); G('commit -q -m names');
        const out = AV('main').join(' '); const pwn = ['pwn1', 'pwn2', 'pwn3', 'pwn4'].filter((d) => existsSync(join(r, d)) || existsSync(join(ROOT, d)));
        if (pwn.length || !names.every((n) => out.includes(n) || out.includes('판정 뒤'))) fails.push('#29 보안 P1 파일 이름이 셸로 해석됨: ' + pwn.join(',') + ' · ' + out.slice(0, 120));
        for (const d of pwn) rmSync(existsSync(join(r, d)) ? join(r, d) : join(ROOT, d), { recursive: true, force: true });
      } catch (e) { fails.push('#29 이력 시험 예외 ' + String(e.message).split('\n')[0]); }
      rmSync(r, { recursive: true, force: true }); }
    // #7 서브에이전트 재판정 — 마지막 제품 코드 커밋 뒤에 새 report 경로. sha 첫 글자 w = 다시 쓴 판정 줄
    const SP = 'docs/features/FDR-260101-sub/fdr.md'; const EVD = 'docs/features/FDR-260101-sub/evidence/review'; const sj = readFileSync(join(t, SP), 'utf8');
    const sShow = (sha) => (sha[0] === 'v' ? sj : sha[0] === 'w' ? sj.replace('- 판정: 통과', '- 판정: 통과 (재판정)') : sj.replace('- 판정: 통과', '- 판정: 통과 | 재작업 | 조건부'));
    const PRs = (commits) => prProblems(t, { base: 'main', head: 'fdr/FDR-260101-sub', changed: ['src/a/x.ts', SP], commits, showAt: sShow });
    const NR = (commits) => PRs(commits).some((x) => /새 라운드 보고가 없다/.test(x));
    { const first = [c('a1', 'src/a/x.ts'), c('v1', SP, `+${EVD}/brief.md`, `+${EVD}/report.md`)]; if (PRs(first).length) fails.push('서브에이전트 첫 판정 오탐: ' + PRs(first).join(' | ')); }
    if (!NR([c('a0', `+${EVD}/brief.md`, `+${EVD}/report.md`), c('v1', SP), c('a2', 'src/a/x.ts'), c('w2', SP)])) fails.push('새 라운드 없는 재판정 미차단');
    if (!NR([c('a0', `+${EVD}/brief.md`, `+${EVD}/report.md`), c('v1', SP), c('a2', 'src/a/x.ts'), c('a3', `${EVD}/report.md`), c('w2', SP)])) fails.push('옛 report를 고친 재판정 미차단');
    if (PRs([c('a0', `+${EVD}/brief.md`, `+${EVD}/report.md`), c('v1', SP), c('a2', 'src/a/x.ts'), c('a3', `+${EVD}/brief-r2.md`, `+${EVD}/report-r2.md`), c('w2', SP)]).length) fails.push('새 라운드 재판정 오탐');
    // L3 — base에 이미 있던 report(PR 안에서 처음 건드린 것이 수정)는 새 라운드가 아니다 · report가 아닌 .md(brief-r2.md)만 새로 둔 것도 새 라운드가 아니다
    if (!NR([c('v1', SP), c('a2', 'src/a/x.ts'), c('a3', `${EVD}/report-r2.md`), c('w2', SP)])) fails.push('base에 있던 report를 고친 재판정 미차단');
    if (!NR([c('a0', `+${EVD}/brief.md`, `+${EVD}/report.md`), c('v1', SP), c('a2', 'src/a/x.ts'), c('a3', `+${EVD}/brief-r2.md`), c('w2', SP)])) fails.push('brief만 새로 둔 재판정 미차단');
    if (!NR([c('v1', SP), c('a2', 'src/a/x.ts'), c('a3', `${EVD}/report-r2.md`), c('a4', `+${EVD}/report-r2.md`), c('w2', SP)])) fails.push('base의 report를 지웠다 다시 둔 재판정 미차단');
    if (PRs([c('v1', SP), c('a2', 'src/a/x.ts'), c('a3', `+${EVD}/brief-r3.md`, `+${EVD}/report-r3.md`), c('w2', SP)]).length) fails.push('base에 report가 있는 FDR의 새 라운드 오탐');
    // D4 — 삭제·이동 전 경로도 changed(제품 경로 판정), 임시 파일 검사는 삭제 제외 · 커밋 이력도 --no-renames
    const g = mkdtempSync(join(tmpdir(), 'ci-git-')); const gx = (cmd) => execSync(`git -c user.name=t -c user.email=t@t ${cmd}`, { cwd: g, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });   // shell-ok: self-test 임시 저장소 · 고정 값
    try {
      gx('init -q -b main'); mkdirSync(join(g, 'src'), { recursive: true }); mkdirSync(join(g, 'docs'), { recursive: true });
      writeFileSync(join(g, 'src', 'a.ts'), 'a\n'); writeFileSync(join(g, 'src', 'b.ts'), 'b\nb\nb\n'); writeFileSync(join(g, 'docs', '.tmp-probe.mjs'), 'x\n'); writeFileSync(join(g, 'docs', 'x.md'), 'x\n'); writeFileSync(join(g, 'init.mjs'), '//\n'); mkdirSync(join(g, '.harness', 'tiers', 'S'), { recursive: true }); writeFileSync(join(g, '.harness', 'tiers', 'S', 'h.yaml'), 'x\n');
      gx('add -A'); gx('commit -q -m base'); gx('switch -q -c rep/x'); gx('rm -q src/a.ts docs/.tmp-probe.mjs'); gx('mv src/b.ts docs/b.md'); writeFileSync(join(g, 'docs', 'x.md'), 'x2\n'); gx('add docs/x.md'); gx('commit -q -m move');
      const cf = changedFiles(g, 'main...HEAD');
      for (const f of ['src/a.ts', 'src/b.ts', 'docs/b.md']) if (!cf.ok || !cf.changed.includes(f)) fails.push(`삭제·이동 경로 누락: ${f} (${cf.ok ? cf.changed.join(',') : cf.out})`);
      const gp = prProblems(g, { base: 'main', head: 'rep/x', changed: cf.changed || [], deleted: cf.deleted || [] });
      if (!gp.some((x) => /기록 ID 형식/.test(x))) fails.push('rep/ 브랜치의 제품 파일 삭제·이동 미차단');
      if (gp.some((x) => /임시 파일/.test(x))) fails.push('임시 파일 삭제를 임시 파일로 셈');
      // #39 리뷰 P2 — commitHistory는 -z로 읽고 경로를 다듬지 않는다(끝 공백 · 따옴표 · 한글이 ⑧에서 빠지지 않게)
      { const pz = parseLogZ('abc123\0\nM\0src/x.ts \0A\0src/q"q.ts\0MM\0src/m.ts\0D\0 lead.ts\0');
        if (pz.sha !== 'abc123' || JSON.stringify(pz.files) !== JSON.stringify(['src/x.ts ', 'src/q"q.ts', 'src/m.ts', ' lead.ts']) || JSON.stringify(pz.added) !== JSON.stringify(['src/q"q.ts'])) fails.push('#39 P2 parseLogZ ' + JSON.stringify(pz));
        writeFileSync(join(g, 'src', '한글 이름.ts'), 'k\n'); gx('add -A'); gx('commit -q -m kor');
        const ch = commitHistory(g, ['main..HEAD']); const last = ch.commits?.[ch.commits.length - 1];
        if (!last || !last.files.includes('src/한글 이름.ts') || !last.added.includes('src/한글 이름.ts')) fails.push('#39 P2 commitHistory 실제 git(한글 · quotepath 기본) ' + JSON.stringify(last)); }
      const hist = commitHistory(g, ['main..HEAD']);
      if (!(hist.commits || []).some((x) => x.files.includes('src/b.ts'))) fails.push('커밋 이력에 이동 전 경로 누락');
      if (!(hist.commits || []).some((x) => x.added.includes('docs/b.md') && !x.added.includes('src/a.ts') && x.files.includes('src/a.ts') && !x.added.includes('docs/x.md') && x.files.includes('docs/x.md'))) fails.push('커밋 이력의 추가(A) 경로 판별 틀림(삭제·수정은 추가가 아니다): ' + JSON.stringify(hist.commits));
    } finally { rmSync(g, { recursive: true, force: true }); }
    // O68 — 판정 → main merge(제품 파일 바뀜) → 통과 / 판정 → 브랜치 커밋 → 거부 / merge 충돌 해소로 브랜치 쪽 내용 바뀜 → 거부(실제 git · base 참조는 옛 main)
    { const g3 = mkdtempSync(join(tmpdir(), 'ci-o68-')); const G3 = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: g3, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const RP3 = 'docs/features/FDR-260101-ok/fdr.md'; const W3 = (p, c) => { mkdirSync(dirname(join(g3, p)), { recursive: true }); writeFileSync(join(g3, p), c); };
      const AV3 = () => { const h = commitHistory(g3, ['old-main..HEAD'], ['old-main', 'main']); return afterVerdict(h.commits, RP3, false, h.showAt); };   // base 참조(old-main)는 옛판 · 받은 main은 base 이름(main)
      try {
        G3(['init', '-q', '-b', 'main']); W3('src/a/x.ts', '1\n'); W3('src/a/y.ts', '1\n'); W3(RP3, readFileSync(join(t, RP), 'utf8').replace('- 판정: 통과', '- 판정: 통과 | 재작업 | 조건부')); G3(['add', '-A']); G3(['commit', '-q', '-m', 'base']); G3(['branch', 'old-main']);
        G3(['switch', '-q', '-c', 'fdr/FDR-260101-ok']); W3('src/a/x.ts', '2\n'); G3(['commit', '-q', '-am', 'impl']);
        W3(RP3, readFileSync(join(t, RP), 'utf8')); W3('docs/features/FDR-260101-ok/evidence/review/r1.md', '- 통과\n'); G3(['add', '-A']); G3(['commit', '-q', '-m', 'verdict']);
        G3(['switch', '-q', 'main']); W3('src/a/y.ts', '2\n'); G3(['commit', '-q', '-am', 'main-y']); G3(['switch', '-q', 'fdr/FDR-260101-ok']); G3(['merge', '-q', '--no-edit', 'main']);
        if (AV3().some((x) => /판정 뒤/.test(x))) fails.push('O68 판정 뒤 main merge(깨끗한 제품 변경)를 판정 뒤 변경으로 봄: ' + AV3().join(' | '));
        // #47 재확인 P2 — 판정 뒤 옆 브랜치(base에 없음)를 --no-ff merge로 들여온 제품 변경은 판정 뒤 변경 · 기본 bases(범위 왼쪽에서)로도 같게
        G3(['switch', '-q', '-c', 'side', 'old-main']); W3('src/a/z.ts', 'side\n'); G3(['add', '-A']); G3(['commit', '-q', '-m', 'side-z']); G3(['switch', '-q', 'fdr/FDR-260101-ok']); G3(['merge', '-q', '--no-ff', '--no-edit', 'side']);
        if (!AV3().some((x) => /판정 뒤/.test(x))) fails.push('#47 P2 판정 뒤 옆 브랜치 --no-ff merge의 제품 변경을 숨김');
        { const h = commitHistory(g3, ['main..HEAD']); if (!afterVerdict(h.commits, RP3, false, h.showAt).some((x) => /판정 뒤/.test(x))) fails.push('#47 P2 기본 bases(main · origin/main)로 옆 브랜치 merge를 base 받기로 봄'); }
        G3(['reset', '-q', '--hard', 'HEAD~1']);
        G3(['switch', '-q', 'main']); W3('src/a/x.ts', 'main\n'); G3(['commit', '-q', '-am', 'main-x']); G3(['switch', '-q', 'fdr/FDR-260101-ok']);
        try { G3(['merge', '-q', '--no-edit', 'main']); } catch { /* 충돌 */ } W3('src/a/x.ts', 'resolved-by-branch\n'); G3(['add', '-A']); G3(['commit', '-q', '--no-edit']);
        if (!AV3().some((x) => /판정 뒤/.test(x))) fails.push('O68 merge 충돌 해소로 브랜치 쪽 제품 내용이 바뀌었는데 통과');
        G3(['reset', '-q', '--hard', 'HEAD~1']); W3('src/a/y.ts', 'branch\n'); G3(['commit', '-q', '-am', 'after-verdict']);
        if (!AV3().some((x) => /판정 뒤/.test(x))) fails.push('O68 판정 뒤 브랜치 커밋이 통과');
        // #47 재확인 2 P1 — 판정 뒤 옆 브랜치에서 제품 고침 → 옆 브랜치가 fdr을 merge(옆이 첫 부모) → fdr을 ff로 옮김: 판정 커밋이 첫 부모 사슬 밖이어도 내용 기준으로 잡는다
        G3(['reset', '-q', '--hard', 'HEAD~1']); const before = G3(['rev-parse', 'HEAD']).trim();
        if (AV3().some((x) => /판정 뒤/.test(x))) fails.push('#47 재확인 2 시험 준비: 되돌린 상태가 통과가 아님 ' + AV3().join(' | '));
        G3(['switch', '-q', '-c', 'side2', 'old-main']); W3('src/a/w.ts', 'fix-on-side\n'); G3(['add', '-A']); G3(['commit', '-q', '-m', 'side2-fix']);
        G3(['merge', '-q', '--no-edit', 'fdr/FDR-260101-ok']); G3(['switch', '-q', 'fdr/FDR-260101-ok']); G3(['merge', '-q', '--ff-only', 'side2']);
        if (!AV3().some((x) => /판정 뒤/.test(x))) fails.push('#47 재확인 2 P1 옆 브랜치가 fdr을 merge한 뒤 ff — 판정 커밋이 첫 부모 사슬 밖이라 판정 뒤 제품 변경을 놓침');
        { const h = commitHistory(g3, ['main..HEAD']); if (!afterVerdict(h.commits, RP3, false, h.showAt).some((x) => /판정 뒤/.test(x))) fails.push('#47 재확인 2 P1 기본 bases로 첫 부모 뒤집기를 놓침'); }
        // 같은 꼴인데 옆 브랜치 내용이 main에 이미 있음(main에서 온 것) → 통과
        G3(['reset', '-q', '--hard', before]); G3(['switch', '-q', 'main']); G3(['merge', '-q', '--no-edit', 'side2~1']); G3(['switch', '-q', 'fdr/FDR-260101-ok']); G3(['merge', '-q', '--ff-only', 'side2']);
        if (AV3().some((x) => /판정 뒤/.test(x))) fails.push('#47 재확인 2 P1 main에 이미 있는 내용(같은 blob)을 판정 뒤 변경으로 봄: ' + AV3().join(' | '));
      } catch (e) { fails.push('O68 시험 예외 ' + String(e.stderr || e.message).split('\n')[0]); } finally { rmSync(g3, { recursive: true, force: true }); } }
    // #47 재확인 3 — 판정 뒤 git restore --source=main -- <구현 파일>로 리뷰된 변경을 base 내용으로 되돌림 → 거부(base가 그 경로를 안 바꿈) · 진짜 main 변경 받기 → 통과
    { const g4 = mkdtempSync(join(tmpdir(), 'ci-47r3-')); const G4 = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: g4, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const RP4 = 'docs/features/FDR-260101-ok/fdr.md'; const W4 = (p, c) => { mkdirSync(dirname(join(g4, p)), { recursive: true }); writeFileSync(join(g4, p), c); };
      const AV4 = () => { const h = commitHistory(g4, ['main..HEAD']); return afterVerdict(h.commits, RP4, false, h.showAt).some((x) => /판정 뒤/.test(x)); };
      try {
        G4(['init', '-q', '-b', 'main']); W4('src/a/a.ts', '1\n'); W4('src/a/c.ts', '1\n'); W4(RP4, readFileSync(join(t, RP), 'utf8').replace('- 판정: 통과', '- 판정: 통과 | 재작업 | 조건부')); G4(['add', '-A']); G4(['commit', '-q', '-m', 'base']);
        G4(['switch', '-q', '-c', 'fdr/FDR-260101-ok']); W4('src/a/a.ts', 'reviewed\n'); W4('src/a/b.ts', 'new\n'); G4(['add', '-A']); G4(['commit', '-q', '-m', 'impl']);
        W4(RP4, readFileSync(join(t, RP), 'utf8')); W4('docs/features/FDR-260101-ok/evidence/review/r1.md', '- 통과\n'); G4(['add', '-A']); G4(['commit', '-q', '-m', 'verdict']); const v = G4(['rev-parse', 'HEAD']).trim();
        G4(['restore', '--source=main', '--', 'src/a/a.ts']); G4(['commit', '-q', '-am', 'restore-from-main']);
        if (!AV4()) fails.push('#47 재확인 3 판정 뒤 restore --source=main으로 구현 파일을 되돌렸는데 통과(base가 안 바꾼 경로)');
        { // base 참조가 이 이력과 무관(merge-base 없음 — 고아 판)이면 내용이 같아도 base에서 온 것이 아니다(fail-closed)
          const cur = G4(['rev-parse', 'HEAD']).trim(); G4(['switch', '-q', '--orphan', 'orphan']); W4('src/a/a.ts', '1\n'); G4(['add', '--', 'src/a/a.ts']); G4(['commit', '-q', '-m', 'orphan']); G4(['clean', '-fdq']); G4(['switch', '-q', '-f', 'fdr/FDR-260101-ok']);
          const h = commitHistory(g4, [`${v}~2..HEAD`], ['orphan']); if (!afterVerdict(h.commits, RP4, false, h.showAt).some((x) => /판정 뒤/.test(x))) fails.push('#47 재확인 3 merge-base 없는 base 참조의 같은 내용을 base에서 온 것으로 봄');
          if (G4(['rev-parse', 'HEAD']).trim() !== cur) fails.push('#47 재확인 3 시험 준비: HEAD가 바뀜'); }
        G4(['reset', '-q', '--hard', v]); G4(['rm', '-q', 'src/a/b.ts']); G4(['commit', '-q', '-m', 'drop-new-file']);
        if (!AV4()) fails.push('#47 재확인 3 판정 뒤 새 파일을 지워 base 상태(없음)로 만들었는데 통과');
        G4(['reset', '-q', '--hard', v]); G4(['switch', '-q', 'main']); W4('src/a/c.ts', 'main-change\n'); G4(['commit', '-q', '-am', 'main-c']); G4(['switch', '-q', 'fdr/FDR-260101-ok']); G4(['merge', '-q', '--no-edit', 'main']);
        if (AV4()) fails.push('#47 재확인 3 진짜 main 변경(merge-base 뒤 base가 바꾼 경로)을 받았는데 판정 뒤 변경으로 봄');
        // #47 리뷰 P2 — main이 리뷰된 파일(a.ts)의 같은 줄을 바꾸고, 판정 뒤 merge 충돌을 --theirs(main 쪽)로 풀어 리뷰된 변경을 버림 → 판정 뒤 변경
        G4(['reset', '-q', '--hard', v]); G4(['switch', '-q', 'main']); W4('src/a/a.ts', 'main-a\n'); G4(['commit', '-q', '-am', 'main-a']); G4(['switch', '-q', 'fdr/FDR-260101-ok']);
        try { G4(['merge', '-q', '--no-edit', 'main']); } catch { G4(['checkout', '--theirs', '--', 'src/a/a.ts']); G4(['add', '--', 'src/a/a.ts']); G4(['commit', '-q', '--no-edit']); }
        if (readFileSync(join(g4, 'src/a/a.ts'), 'utf8').trim() !== 'main-a') fails.push('#47 P2 시험 준비: --theirs로 풀리지 않음');
        if (!AV4()) fails.push('#47 P2 판정 뒤 merge 충돌을 --theirs로 풀어 리뷰된 변경(a.ts)을 버렸는데 통과');
      } catch (e) { fails.push('#47 재확인 3 시험 예외 ' + String(e.stderr || e.message).split('\n')[0]); } finally { rmSync(g4, { recursive: true, force: true }); } }
    // N1·r3 R3-2 — run의 연결부(prCheck)가 base 쪽 harness.yaml을 읽는다: head만 등재한 pyproject.toml은 scope 밖, base에 등재된 뒤에는 면제
    const g2 = mkdtempSync(join(tmpdir(), 'ci-git2-')); const g2x = (cmd) => execSync(`git -c user.name=t -c user.email=t@t ${cmd}`, { cwd: g2, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });   // shell-ok: self-test 임시 저장소 · 고정 값
    try {
      const FD = 'docs/features/FDR-260101-gb'; mkdirSync(join(g2, FD), { recursive: true });
      writeFileSync(join(g2, FD, 'fdr.md'), readFileSync(join(t, 'docs/features/FDR-260101-ok/fdr.md'), 'utf8').replace(/FDR-260101-ok/g, 'FDR-260101-gb'));
      writeFileSync(join(g2, 'harness.yaml'), 'work:\n  base: main\n  root_files: []\n');
      g2x('init -q -b main'); g2x('add -A'); g2x('commit -q -m base'); g2x('switch -q -c fdr/FDR-260101-gb');
      writeFileSync(join(g2, 'harness.yaml'), 'work:\n  base: main\n  root_files: [pyproject.toml]\n'); writeFileSync(join(g2, 'pyproject.toml'), 'x\n'); g2x('add -A'); g2x('commit -q -m head');
      const SC = (r) => (r.problems || []).some((x) => /scope 밖.*pyproject|pyproject.*scope 밖/.test(x));
      const r1 = prCheck(g2, 'main', 'fdr/FDR-260101-gb'); if (r1.failed || !SC(r1)) fails.push('run 연결부가 head의 root_files로 판정(head만 등재한 pyproject.toml 면제): ' + JSON.stringify(r1));
      g2x('switch -q main'); g2x('checkout -q fdr/FDR-260101-gb -- harness.yaml'); g2x('commit -q -m reg'); g2x('switch -q fdr/FDR-260101-gb'); g2x('merge -q main -m m');
      const r2 = prCheck(g2, 'main', 'fdr/FDR-260101-gb'); if (r2.failed || SC(r2)) fails.push('run 연결부가 base에 등재된 루트 파일을 막음: ' + JSON.stringify(r2));
    } finally { rmSync(g2, { recursive: true, force: true }); }
  } catch (e) { fails.push('예외: ' + e.message); }
  rmSync(t, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (리뷰 판정: 미기입·통과·재작업·자기 리뷰·high 사인오프 2·high_signoff 설정 3·보이지 않는 사인오프 3·조건부 · 서브에이전트 25(짝·라운드·빈 파일·공백 파일·영폭 파일·채움 문자 2(U+3164·U+2800)·제어·서식·사용 영역 문자 3·미할당·비문자·결합 문자 3·폴더·꼬리 대소문자·표지 변형 3·메모 속 표지·High·standard 2) · 리뷰어 빈칸 · 템플릿 REP 브랜치 8(제품 코드 차단·슬러그·보조 표지 2·루트 파일 2) · standard 2 · 보이는 한 글자 5 · scope 밖 3(루트 파일 2) · base 쪽 root_files 5(scope 3·하위 경로 1·판정 뒤 1) · run 연결부 prCheck git 2 · 임시 파일 · 기록 아닌 브랜치 · rfc 면제 · 판정 뒤 코드 8(루트 파일 2·root_files 하위 경로 1) · 서브에이전트 재판정 새 라운드 8(base의 report 3·brief만 1) · 삭제·이동 경로 git 5(추가 판별))');
  process.exit(fails.length ? 1 : 0);
}
if (IS_MAIN && !process.argv.includes('--self-test')) {
  const a = process.argv.slice(2); const opt = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : undefined);
  const r = run(ROOT, { base: opt('--base') || process.env.HARNESS_CI_BASE || '', head: opt('--head') || process.env.HARNESS_CI_HEAD || '' });
  console.log(r.ok ? '\nharness CI OK' : `\nharness CI 실패 ${r.results.filter((x) => !x.ok).length}건`);
  process.exit(r.ok ? 0 : 1);
}
