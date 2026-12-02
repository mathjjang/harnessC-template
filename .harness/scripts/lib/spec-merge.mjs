// spec-merge.mjs — FDR §1 델타의 스펙 병합 판정(O72). lint ⑩(shipped · closed)과 work.mjs finish(shipped로 올리기 전)가 같이 쓴다.
// 런북은 「스펙 병합 → 07-close → finish」인데 ⑩이 closed만 보고 finish는 shipped로 올려, 아무도 스펙 병합을 묻지 않았다(harnessC-vscode shipped 70 · 스펙 0).
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { localYymmdd } from './dates.mjs';

const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const yamlScalar = (t, k) => ((String(t).match(new RegExp(`^\\s*${k}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** §1 본문 */
const section1 = (specText) => (String(specText).split(/^## 1\.[^\n]*$/m)[1] || '').split(/^## /m)[0];
/** §1의 이름 있는 델타 요구 — [{ kind: ADDED|MODIFIED|REMOVED, name }] · 양식의 빈 머리(이름 없음)는 델타가 아니다 */
export function deltas(specText) {
  return [...section1(specText).matchAll(/^###\s+(ADDED|MODIFIED|REMOVED)\s+Requirement[:：][ \t]*(\S[^\n]*?)\s*$/gm)].map((m) => ({ kind: m[1], name: m[2] }));
}
export const hasDelta = (specText) => deltas(specText).length > 0;
/** 「- 스펙 영향 없음: <사유>」 — 사유 5자 이상 · 코드 블록(```) 밖 줄만(#53 리뷰 P3 — 「.」 한 글자 · 코드 예시 안의 줄이 통과하던 것) */
export function noSpecImpact(text) {
  let inFence = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = line.match(/^\s*-\s*스펙 영향 없음\s*[:：][ \t]*(.*)$/);
    if (m && [...m[1].trim()].length >= 5) return true;
  }
  return false;
}

/** 기록 폴더(dir)의 스펙 병합 문제 — 없으면 '' · 있으면 문장. root: docs/specs를 찾을 저장소 · id: 기록 ID(정본은 폴더 이름) */
export function specMergeProblem(root, dir, id = basename(dir)) {
  const isStd = existsSync(join(dir, 'manifest.yaml'));
  const main = isStd ? rd(join(dir, '01-spec.md')) : rd(join(dir, 'fdr.md'));
  const all = isStd ? [main, rd(join(dir, '07-close.md')), rd(join(dir, 'manifest.yaml'))].join('\n') : main;
  const ds = deltas(main);
  if (!ds.length || noSpecImpact(all)) return '';
  const head = isStd ? rd(join(dir, 'manifest.yaml')) : ((main.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '');
  const cap = yamlScalar(head, 'capability').replace(/^["']|["']$/g, '').replace(/^(null|~)$/, '');
  const spec = cap ? rd(join(root, 'docs', 'specs', cap, 'spec.md')) : '';
  const hint = '스펙에 닿지 않으면 「- 스펙 영향 없음: <사유 5자 이상>」';
  if (!cap) return `${id}: §1 델타가 있는데 capability가 비었다 — 머리말 capability를 적고 docs/specs/<capability>/spec.md에 델타를 병합하거나(병합 흔적 ${id}), ${hint}`;
  if (!spec) return `${id}: docs/specs/${cap}/spec.md가 없다 — §1 델타를 병합해 만든다(병합 흔적 ${id}) · ${hint}`;
  if (!spec.includes(id)) return `${id}: docs/specs/${cap}/spec.md에 병합 흔적(${id})이 없다 — §1 델타를 스펙에 병합한다 · ${hint}`;
  // 흔적(ID 글자)만으로는 병합이 아니다 — ADDED · MODIFIED 이름은 스펙에 「### Requirement: <이름>」으로 있고, REMOVED 이름은 없어야 한다(#53 리뷰 P2)
  const reqHead = (name) => new RegExp(`^###\\s+Requirement[:：][ \\t]*${esc(name)}\\s*$`, 'm');
  const missing = ds.filter((d) => d.kind !== 'REMOVED' && !reqHead(d.name).test(spec)).map((d) => `${d.kind} 「${d.name}」`);
  const left = ds.filter((d) => d.kind === 'REMOVED' && reqHead(d.name).test(spec)).map((d) => `REMOVED 「${d.name}」`);
  if (missing.length) return `${id}: docs/specs/${cap}/spec.md에 ${missing.join(' · ')}의 「### Requirement: <이름>」이 없다 — 병합 흔적만 있고 델타가 병합되지 않았다 · ${hint}`;
  if (left.length) return `${id}: docs/specs/${cap}/spec.md에 ${left.join(' · ')}이 아직 있다 — 지운 요구를 스펙에서 뺀다`;
  return '';
}

/** harness.yaml specs.enforce_from(YYMMDD) — 없으면 '' (전부 적용) */
export const enforceFromOf = (yamlText) => yamlScalar(yamlText, 'enforce_from').replace(/["']/g, '');
/** enforce_from이 오늘보다 뒤인가 — 브랜치에서 미래 날짜 한 줄로 gate를 끄지 못하게(#53 리뷰 P2) */
export const futureEnforce = (from, today = localYymmdd()) => !!(from && /^\d{6}$/.test(from) && from > today);
/** 이 기록(폴더 이름의 날짜)이 enforce_from보다 앞섰는가(앞서면 ⑩이 경고로만 센다). 날짜는 폴더 이름(기록 ID 정본)에서 — 머리말 id만 옛 날짜로 고쳐 면제받지 못하게(#53 리뷰 P2).
 *  enforce_from이 오늘보다 뒤면 오늘로 본다 */
export const beforeEnforce = (id, from, today = localYymmdd()) => {
  const d = (String(id).match(/^[A-Z]+-(\d{6})-/) || [])[1]; if (!from || !d) return false;
  return d < (futureEnforce(from, today) ? today : from);
};
