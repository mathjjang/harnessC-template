// spec-merge.mjs — FDR §1 델타의 스펙 병합 판정(O72). lint ⑩(shipped · closed)과 work.mjs finish(shipped로 올리기 전)가 같이 쓴다.
// 런북은 「스펙 병합 → 07-close → finish」인데 ⑩이 closed만 보고 finish는 shipped로 올려, 아무도 스펙 병합을 묻지 않았다(harnessC-vscode shipped 70 · 스펙 0).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const yamlScalar = (t, k) => ((String(t).match(new RegExp(`^\\s*${k}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();

/** 이름 있는 델타 요구(### ADDED · MODIFIED · REMOVED Requirement: <이름>)가 §1에 있는가 — 양식의 빈 머리(이름 없음)는 델타가 아니다 */
export function hasDelta(specText) {
  const sec = (String(specText).split(/^## 1\.[^\n]*$/m)[1] || '').split(/^## /m)[0];
  return /^###\s+(ADDED|MODIFIED|REMOVED)\s+Requirement[:：][ \t]*\S/m.test(sec);
}
/** 「- 스펙 영향 없음: <사유>」 — 사유가 있어야 인정 */
export const noSpecImpact = (text) => /^\s*-\s*스펙 영향 없음\s*[:：][ \t]*\S/m.test(String(text));

/** 기록 폴더(dir)의 스펙 병합 문제 — 없으면 '' · 있으면 문장. root: docs/specs를 찾을 저장소 */
export function specMergeProblem(root, dir, id) {
  const isStd = existsSync(join(dir, 'manifest.yaml'));
  const main = isStd ? rd(join(dir, '01-spec.md')) : rd(join(dir, 'fdr.md'));
  const all = isStd ? [main, rd(join(dir, '07-close.md')), rd(join(dir, 'manifest.yaml'))].join('\n') : main;
  if (!hasDelta(main) || noSpecImpact(all)) return '';
  const head = isStd ? rd(join(dir, 'manifest.yaml')) : ((main.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '');
  const cap = yamlScalar(head, 'capability').replace(/^["']|["']$/g, '').replace(/^(null|~)$/, '');
  const spec = cap ? rd(join(root, 'docs', 'specs', cap, 'spec.md')) : '';
  if (!cap) return `${id}: §1 델타가 있는데 capability가 비었다 — 머리말 capability를 적고 docs/specs/<capability>/spec.md에 델타를 병합하거나(병합 흔적 ${id}), 스펙에 닿지 않으면 「- 스펙 영향 없음: <사유>」`;
  if (!spec) return `${id}: docs/specs/${cap}/spec.md가 없다 — §1 델타를 병합해 만든다(병합 흔적 ${id}) · 스펙에 닿지 않으면 「- 스펙 영향 없음: <사유>」`;
  if (!spec.includes(id)) return `${id}: docs/specs/${cap}/spec.md에 병합 흔적(${id})이 없다 — §1 델타를 스펙에 병합한다 · 스펙에 닿지 않으면 「- 스펙 영향 없음: <사유>」`;
  return '';
}

/** harness.yaml specs.enforce_from(YYMMDD) — 없으면 '' (전부 적용) */
export const enforceFromOf = (yamlText) => yamlScalar(yamlText, 'enforce_from').replace(/["']/g, '');
/** 이 ID가 enforce_from보다 앞선 날짜인가(앞서면 ⑩이 경고로만 센다) */
export const beforeEnforce = (id, from) => { const d = (String(id).match(/^[A-Z]+-(\d{6})-/) || [])[1]; return !!(from && d && d < from); };
