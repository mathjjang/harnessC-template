// spec-merge.mjs — FDR §1 델타의 스펙 병합 판정(O72). lint ⑩(shipped · closed)과 work.mjs finish(shipped로 올리기 전)가 같이 쓴다.
// 런북은 「스펙 병합 → 07-close → finish」인데 ⑩이 closed만 보고 finish는 shipped로 올려, 아무도 스펙 병합을 묻지 않았다(harnessC-vscode shipped 70 · 스펙 0).
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { localYymmdd } from './dates.mjs';

const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const yamlScalar = (t, k) => ((String(t).match(new RegExp(`^[ \\t]*${k}:[ \\t]*([^#\\n]*?)[ \\t]*(#.*)?$`, 'm')) || [])[1] || '').trim();   // [ \t] — 빈 값이 다음 줄을 읽지 않게
/** 요구 이름 정규화(#56 리뷰 P1) — 괄호 앞 머리 이름 · NFKC · 연속 공백 하나 · 앞뒤 공백과 끝 구두점 뗌. 스펙이 괄호 주석을 다듬거나 공백이 하나 다른 것은 같은 요구 */
export const normName = (s) => String(s).split(/[(（]/)[0].normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/[\s.,;:·—–-]+$/u, '').trim();
/** 이름의 마디 — ` · ` · ` — `로 나눈 조각(정규화). 첫 마디가 요구의 머리 이름이다 */
export const nameParts = (s) => normName(s).split(/\s*[·—–]\s*/u).map((x) => x.trim()).filter(Boolean);
/** 스펙의 요구 이름(### Requirement: <이름>)들의 마디 집합 — 델타의 첫 마디가 여기 있으면 병합된 것으로 본다.
 *  실제 병합 관행(#56 리뷰 P1 · 한 프로젝트 shipped 82건 전수): 여러 델타를 한 요구로 합치며 이름 뒤에 덧붙이고(… · 추적 → … · 추적 · 표시),
 *  MODIFIED는 「요구 이름 — 바뀐 부분」으로 부제를 단다(루프 안전 — 잘린 응답 → 루프 안전). 정확히 같은 이름만 받으면 이것이 다 막혔다 */
const specNames = (spec) => new Set([...String(spec).matchAll(/^###\s+Requirement[:：][ \t]*(\S[^\n]*?)\s*$/gm)].flatMap((m) => nameParts(m[1])));
const headName = (name) => nameParts(name)[0] || normName(name);

/** YAML 머리말과 Markdown의 주석·코드 예문을 제외한 행을 읽는다. */
function* bodyLines(text) {
  let inComment = false;
  let fence = '';
  let rawBlock = '';
  const lines = String(text).split(/\r?\n/);
  if (/^\uFEFF?---[ \t]*$/.test(lines[0])) {
    const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)[ \t]*$/.test(line));
    if (end < 0) return;
    lines.splice(0, end + 1);
  }
  for (const line of lines) {
    if (fence) {
      const closing = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
      if (closing?.[0] === fence[0] && closing.length >= fence.length) fence = '';
      continue;
    }
    if (rawBlock) {
      if (new RegExp(`</${rawBlock}[ \t]*>`, 'i').test(line)) rawBlock = '';
      continue;
    }
    if (!inComment && /^( {4}| {0,3}\t)/.test(line)) continue;
    const rawOpening = !inComment && line.match(/^ {0,3}<(pre|script|style|textarea)(?=[\s>])/i)?.[1];
    if (rawOpening) {
      if (!new RegExp(`</${rawOpening}[ \t]*>`, 'i').test(line)) rawBlock = rawOpening;
      continue;
    }
    const parts = line.split(/(`+|<!--|-->)/);
    let visible = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (inComment) {
        if (part === '-->') inComment = false;
      } else if (part === '<!--') {
        inComment = true;
      } else if (/^`+$/.test(part)) {
        const end = parts.indexOf(part, i + 1);
        if (end < 0) visible += part;
        else {
          visible += parts.slice(i, end + 1).join('');
          i = end;
        }
      } else {
        visible += part;
      }
    }
    const opening = visible.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (opening && (opening[1][0] === '~' || !opening[2].includes('`'))) {
      fence = opening[1];
      continue;
    }
    yield visible;
  }
}

/** §1 본문 */
function section1(specText) {
  const lines = [...bodyLines(specText)];
  const start = lines.findIndex((line) => /^ {0,3}##[ \t]+1\./.test(line));
  if (start < 0) return '';
  const after = lines.slice(start + 1);
  const end = after.findIndex((line) => /^ {0,3}##[ \t]+/.test(line));
  return after.slice(0, end < 0 ? undefined : end).join('\n');
}
/** §1의 이름 있는 델타 요구 — [{ kind: ADDED|MODIFIED|REMOVED, name }] · 양식의 빈 머리(이름 없음)는 델타가 아니다 */
export function deltas(specText) {
  return [...section1(specText).matchAll(/^ {0,3}###[ \t]+(ADDED|MODIFIED|REMOVED)[ \t]+Requirement[:：][ \t]*(\S[^\n]*?)[ \t]*$/gm)].map((m) => ({ kind: m[1], name: m[2] }));
}
export const hasDelta = (specText) => deltas(specText).length > 0;
/** 「- 스펙 영향 없음: <사유>」 — Markdown 본문에 사유 5자 이상 */
export function noSpecImpact(text) {
  for (const line of bodyLines(text)) {
    const m = line.match(/^ {0,3}-[ \t]+스펙 영향 없음[ \t]*[:：][ \t]*(.*)$/);
    if (m && [...m[1].trim()].length >= 5) return true;
  }
  return false;
}

/** 기록 폴더(dir)의 스펙 병합 문제 — 없으면 '' · 있으면 문장. root: docs/specs를 찾을 저장소 · id: 기록 ID(정본은 폴더 이름) */
export function specMergeProblem(root, dir, id = basename(dir)) {
  const isStd = existsSync(join(dir, 'manifest.yaml'));
  const main = isStd ? rd(join(dir, '01-spec.md')) : rd(join(dir, 'fdr.md'));
  const close = isStd ? rd(join(dir, '07-close.md')) : '';
  const ds = deltas(main);
  if (!ds.length || noSpecImpact(main) || noSpecImpact(close)) return '';
  const head = isStd ? rd(join(dir, 'manifest.yaml')) : ((main.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '');
  const cap = yamlScalar(head, 'capability').replace(/^["']|["']$/g, '').replace(/^(null|~)$/, '');
  const spec = cap ? rd(join(root, 'docs', 'specs', cap, 'spec.md')) : '';
  const hint = '스펙에 닿지 않으면 「- 스펙 영향 없음: <사유 5자 이상>」';
  if (!cap) return `${id}: §1 델타가 있는데 capability가 비었다 — 머리말 capability를 적고 docs/specs/<capability>/spec.md에 델타를 병합하거나(병합 흔적 ${id}), ${hint}`;
  if (!spec) return `${id}: docs/specs/${cap}/spec.md가 없다 — §1 델타를 병합해 만든다(병합 흔적 ${id}) · ${hint}`;
  if (!spec.includes(id)) return `${id}: docs/specs/${cap}/spec.md에 병합 흔적(${id})이 없다 — §1 델타를 스펙에 병합한다 · ${hint}`;
  return '';
}

/** 이름 불일치 경고(#56 — PM 결정 C: 이름 일치는 리뷰 몫 · 기계는 경고) — 없으면 '' · gate 문제가 있으면 ''(그쪽이 먼저).
 *  실제 병합은 요구를 합치고 · 시나리오로 내리고 · 다른 capability로 옮기고 · 말을 바꾼다 — 그래서 막지 않고 보이게 한다 */
export function specMergeWarning(root, dir, id = basename(dir)) {
  if (specMergeProblem(root, dir, id)) return '';
  const isStd = existsSync(join(dir, 'manifest.yaml'));
  const main = isStd ? rd(join(dir, '01-spec.md')) : rd(join(dir, 'fdr.md'));
  const close = isStd ? rd(join(dir, '07-close.md')) : '';
  const ds = deltas(main); if (!ds.length || noSpecImpact(main) || noSpecImpact(close)) return '';
  const head = isStd ? rd(join(dir, 'manifest.yaml')) : ((main.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '');
  const cap = yamlScalar(head, 'capability').replace(/^["']|["']$/g, '').replace(/^(null|~)$/, '');
  const spec = rd(join(root, 'docs', 'specs', cap, 'spec.md'));
  const hint = '이름을 맞추거나 리뷰에서 병합 내용을 확인한다';
  // ADDED · MODIFIED의 머리 이름이 스펙 요구 이름의 마디에 있는가 · REMOVED 이름 전체가 남았는가
  const names = specNames(spec);
  const missing = ds.filter((d) => d.kind !== 'REMOVED' && !names.has(headName(d.name))).map((d) => `${d.kind} 「${headName(d.name)}」`);
  const left = ds.filter((d) => d.kind === 'REMOVED' && [...String(spec).matchAll(/^###\s+Requirement[:：][ \t]*(\S[^\n]*?)\s*$/gm)].some((m) => normName(m[1]) === normName(d.name))).map((d) => `REMOVED 「${normName(d.name)}」`);   // 지운 요구는 이름 전체가 같을 때만 「남음」
  if (missing.length) return `${id}: docs/specs/${cap}/spec.md에 ${missing.join(' · ')}의 「### Requirement: <이름>」이 없다 — 병합 흔적은 있으나 요구 이름이 다르다(합침 · 시나리오 · 다른 capability · 말 바꿈일 수 있음) · ${hint}`;
  if (left.length) return `${id}: docs/specs/${cap}/spec.md에 ${left.join(' · ')}이 아직 있다 — 지운 요구가 스펙에 남았는지 본다`;
  return '';
}

/** harness.yaml specs.enforce_from(YYMMDD) — 없으면 '' (전부 적용) */
export const enforceFromOf = (yamlText) => yamlScalar(yamlText, 'enforce_from').replace(/["']/g, '');
/** enforce_from이 오늘보다 뒤인가 — 브랜치에서 미래 날짜 한 줄로 gate를 끄지 못하게(#53 리뷰 P2) */
const nextDay = (yymmdd) => { const d = new Date(2000 + Number(yymmdd.slice(0, 2)), Number(yymmdd.slice(2, 4)) - 1, Number(yymmdd.slice(4, 6)) + 1); return localYymmdd(d); };
/** 허용 폭은 내일까지 — 이행 값 「내일부터 gate」를 오늘 적을 수 있게(#56 리뷰 P2) · 그보다 먼 미래만 위반 */
export const futureEnforce = (from, today = localYymmdd()) => !!(from && /^\d{6}$/.test(from) && from > nextDay(today));
/** 이 기록(폴더 이름의 날짜)이 enforce_from보다 앞섰는가(앞서면 ⑩이 경고로만 센다). 날짜는 폴더 이름(기록 ID 정본)에서 — 머리말 id만 옛 날짜로 고쳐 면제받지 못하게(#53 리뷰 P2).
 *  enforce_from이 오늘보다 뒤면 오늘로 본다 */
export const beforeEnforce = (id, from, today = localYymmdd()) => {
  const d = (String(id).match(/^[A-Z]+-(\d{6})-/) || [])[1]; if (!from || !d) return false;
  return d < (futureEnforce(from, today) ? today : from);
};
