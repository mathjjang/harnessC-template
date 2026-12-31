#!/usr/bin/env node
// check-branch-record.mjs — pre-commit 게이트. 브랜치 이름(<type>/<ID>)과 스테이징된 경로를 대조한다.
//   main(base)       : 제품 경로(src app tests lib packages tools …)를 직접 커밋하지 않는다 — work.mjs finish(HARNESS_WORK_FINISH=1)의 병합만 통과. 문서·규칙은 허용
//   fdr/<ID>         : 제품 경로는 그 FDR의 scope: glob 안에서만. scope가 비어 있으면 제품 경로 거부(먼저 선언). 다른 기록(docs/<자리>/<다른 ID>) 거부
//   rfc/<ID>         : spike — 제품 경로 자유. 다른 기록 거부 (이 브랜치는 main에 병합되지 않으므로 코드가 새지 않는다)
//   ho/ mtg/ inc/    : 자기 기록 폴더만
//   plan/<ID>        : 통합 브랜치 — FDR 병합을 받는 자리. 직접 커밋은 자기 기록과 병합 커밋만
//   rep/<slug>       : 템플릿 저장소의 규칙 변경(HARNESS §9) — 스테이징에 제품 경로가 없을 때만 통과(ci.mjs와 같은 조건 templateRep)
// harness.yaml work.product(소스 위치 glob · 설정 질문 Q8 · 바꾸면 ADR)가 있으면 그 경로만 제품 경로다 — 나머지는 폴더를 새로 만들어도 제품 경로가 아니다. 없으면 아래 기본 판정
// 제품 경로가 아닌 것(nonProductOf · 기본 판정): 문서·규칙·목업·장치 폴더와, 루트 파일 중 코어 기본 목록(CORE_ROOT_FILES) + harness.yaml work.root_files(프로젝트 확장 · 등재는 ADR). 그 밖의 루트 파일(package.json·main.py …)은 제품 경로다
// 기록 자리는 lib/records.mjs(ADR→docs/decisions · RFC→research · FDR→features · HO→handoffs · 그 밖→records)
// 선언은 없다 — 브랜치 이름이 곧 기록이다. 우회 플래그 없음. 자기 검사: --self-test
import { git as runGit, gitPaths } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORD_PATH_RE, recordDir, recordRel } from './lib/records.mjs';
import { recordBase } from './lib/refs.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NON_PRODUCT_DIR = /^(docs|rules|mockups|\.harness|\.claude|\.agents|\.gemini|\.github|\.kilo|\.harnessc|\.scratch|\.worktrees|collab)\//;   // 문서·규칙·목업(embedded)·장치(런타임 입구 포함 · .kilo는 코어 입구가 아니어도 런타임 로컬 파일 자리 — ADR-261130-remove-kilo-entry · .harnessc는 익스텐션 장치 폴더 — 에이전트 정의 .harnessc/agents/)
/** 제품이 아닌 루트 파일 — 코어 기본은 템플릿 루트의 규칙·설정 파일과 런타임·편집기 설정(.mcp.json — .claude/와 같은 성격 · .editorconfig). 그 밖의 프로젝트 루트 설정 파일은 harness.yaml work.root_files에 */
export const CORE_ROOT_FILES = ['.gitattributes', '.gitignore', '.editorconfig', '.mcp.json', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'LICENSE', 'README.md', 'harness.yaml', 'init.mjs'];
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
/** 줄 끝 주석을 뗀다 — 따옴표 안의 #은 남긴다(YAML: 주석 # 앞은 공백이거나 줄 처음) */
const uncomment = (s) => { let q = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i); } return s; };
/** YAML 스칼라 따옴표 풀기 — "…"는 \\·\" 이스케이프, '…'는 '' */
const unquote = (s) => { s = s.trim(); if (s.length > 1 && s[0] === '"' && s.endsWith('"')) return s.slice(1, -1).replace(/\\(["\\])/g, '$1'); if (s.length > 1 && s[0] === "'" && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'"); return s; };
/** 흐름 목록 [a, "b,c"] 항목 — 따옴표 안 쉼표는 나누지 않는다 */
const flowItems = (s) => { const out = []; let cur = ''; let q = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { cur += c; if (c === '\\' && q === '"') cur +=s[++i] ?? ''; else if (c === q) q = ''; } else if (c === '"' || c === "'") { q = c; cur += c; } else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out.map(unquote).filter(Boolean); };
/** harness.yaml 원문의 work 절 — { base, rootFiles(원문 항목), values(키→스칼라), lists(키→목록), errors }. pre-commit·ci·lint·work.mjs config가 같이 쓴다.
 *  CRLF·BOM, 절 안의 빈 줄·0열 주석, 흐름 목록([a, b] — 더 깊이 들여쓴 줄로 이어 쓰기 포함)·블록 목록(- x)·따옴표 스칼라를 읽는다.
 *  읽지 못한 줄(키 형식 아님·들여쓰기 다름·탭·닫히지 않은 [·] 뒤 글·목록 아닌 root_files·같은 키 두 번·블록 스칼라(| > — 값으로 쓰지 않고 본문은 건너뛴다)·work 절 둘)은 버리지 않고 errors로 알린다(lint ⑲ 실패 · work.mjs config는 멈춘다) — 경고 없이 []가 되면 막힌 원인을 찾기 어렵다. YAML 전체가 아니라 work 절에 쓰는 형식만 */
export function parseWork(text) {
  const out = { base: '', rootFiles: [], product: [], errors: [], values: {}, lists: {} };
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const heads = lines.flatMap((l, i) => (/^work:/.test(l) ? [i] : []));
  if (heads.length > 1) out.errors.push(`work: 절이 ${heads.length}개다 — 하나로 합친다(앞 절만 읽는다)`);
  if (!heads.length) return out;
  const at = heads[0];
  if (!/^work:\s*$/.test(uncomment(lines[at]))) { out.errors.push('work: 뒤에 값이 있다 — 들여쓴 키 블록으로 쓴다'); return out; }
  const body = []; for (let i = at + 1; i < lines.length && !/^[^\s#]/.test(lines[i]); i++) body.push(uncomment(lines[i]).replace(/\s+$/, ''));
  const ind = (l) => l.match(/^ */)[0].length;
  const first = body.find((l) => l.trim()); if (!first) return out;
  const keyInd = ind(first);
  let owner = false;   // 앞 키가 블록 스칼라(| >)면 더 깊은 줄은 그 값이다(읽지 않고 건너뛴다 — 탭이 들어 있어도)
  const seen = new Set();
  for (let i = 0; i < body.length; i++) {
    const l = body[i]; if (!l.trim()) continue;
    if (owner && /^ +/.test(l) && ind(l) > keyInd) continue;
    if (/^ *\t/.test(l)) { out.errors.push(`work 절 들여쓰기에 탭이 있다(${l.trim()}) — 공백만`); continue; }
    if (ind(l) !== keyInd) { out.errors.push(`work 절 들여쓰기가 맞지 않는 줄(${l.trim()}) — 키는 ${keyInd}칸`); continue; }
    owner = false;
    const m = l.match(/^\s*([A-Za-z_][\w-]*):(?:\s+(.*))?$/);
    if (!m) { out.errors.push(`work 절 키로 읽지 못한 줄(${l.trim()}) — "키: 값"(따옴표 없는 키 · 콜론 바로 뒤 공백)`); continue; }
    const [, key, v = ''] = m;
    if (seen.has(key)) out.errors.push(`work.${key} 키가 두 번 나온다 — 뒤의 값만 남는다`); seen.add(key);
    if (v.startsWith('[')) {
      let s = v; let j = i; while (!s.includes(']') && j + 1 < body.length && (!body[j + 1].trim() || ind(body[j + 1]) > keyInd)) s += ' ' + body[++j].trim();
      const close = s.indexOf(']');
      if (close < 0) out.errors.push(`work.${key} [ … ]가 닫히지 않았다`);
      else { out.lists[key] = flowItems(s.slice(1, close)); if (s.slice(close + 1).trim()) out.errors.push(`work.${key} ] 뒤에 글이 있다(${s.slice(close + 1).trim()})`); }
      i = j;
    } else if (!v.trim()) {
      const items = []; let j = i + 1;
      for (; j < body.length; j++) {
        const b = body[j]; if (!b.trim()) continue; if (ind(b) <= keyInd && !/^\s*-(\s|$)/.test(b)) break;
        const li = b.match(/^\s*-(?:\s+(.*))?$/); if (li) { if (unquote(li[1] || '')) items.push(unquote(li[1] || '')); } else out.errors.push(`work.${key} 목록 항목이 아니다(${b.trim()}) — "- 값" 또는 [a, b]`);
      }
      out.lists[key] = items; i = j - 1;
    } else if (/^[|>][-+0-9]*$/.test(v.trim())) { out.errors.push(`work.${key} 블록 스칼라(${v.trim()})는 읽지 않는다 — 한 줄 값으로 쓴다`); owner = true; }
    else out.values[key] = unquote(v);
  }
  out.base = out.values.base || '';
  out.rootFiles = out.lists.root_files || [];
  out.product = out.lists.product || [];
  if ('product' in out.values) out.errors.push(`work.product가 목록이 아니다(${out.values.product}) — [src/**, app/**] 또는 "- 경로"`);
  if ('root_files' in out.values) out.errors.push(`work.root_files가 목록이 아니다(${out.values.root_files}) — [a, b] 또는 "- 파일"`);
  if ('max_open' in out.lists || ('max_open' in out.values && (!/^[1-9]\d*$/.test(out.values.max_open) || !Number.isSafeInteger(Number(out.values.max_open))))) out.errors.push('work.max_open은 양의 정수여야 한다');
  if ('maintenance_tests' in out.values) out.errors.push('work.maintenance_tests는 목록이어야 한다');
  if ((out.lists.maintenance_tests || []).some((p) => !maintenanceTestGlob(p))) out.errors.push('work.maintenance_tests에는 test/ 또는 tests/ 아래의 테스트 파일 glob만 넣는다');
  return out;
}
const workOf = (root) => parseWork(rd(join(root, 'harness.yaml')));
/** harness.yaml work 절 해석 실패 — lint ⑲ */
export const workErrors = (root) => workOf(root).errors;
/** harness.yaml work.root_files 원문 항목 — lint ⑲가 루트가 아닌 항목을 거부한다 */
export const rootFileEntries = (root) => workOf(root).rootFiles;
/** 루트 파일이 아닌 항목(경로 구분자 / \ 가 든 것) — 하위 경로를 등재해 제품 경로 판정(scope·⑧)을 끄지 못하게 버린다 */
export const notRootEntry = (s) => /[/\\]/.test(s);
/** 제품이 아닌 루트 파일(프로젝트 확장) — 루트가 아닌 항목은 버린다 */
export const rootFiles = (root) => rootFileEntries(root).filter((s) => !notRootEntry(s));
/** harness.yaml work.product 원문 항목 — 제품 경로 선언(glob). lint ⑲가 쓸 수 없는 항목을 거부한다 */
export const productEntries = (root) => workOf(root).product;
/** 쓸 수 없는 work.product 항목 — 빈 값·절대 경로·드라이브·~·역슬래시·..·문서/규칙/장치 폴더. 버린다(남는 항목이 없으면 기본 판정으로 돌아간다 — 닫힌 쪽으로 실패) */
export const badProductEntry = (s) => !s || s !== s.trim() || /^[/~]|^[A-Za-z]:|\\|(^|\/)\.\.(\/|$)/.test(s) || NON_PRODUCT_DIR.test(s.replace(/\/*$/, '/'));
const productRes = (entries) => { const ok = entries.filter((s) => !badProductEntry(s)); return ok.length ? ok.map((g) => globRe(g)) : []; };
export function declaredProductMatcher(text) {
  const matchers = productRes(parseWork(text).product);
  return matchers.length ? (p) => matchers.some((re) => re.test(p)) : null;
}
const maintenanceTestGlob = (p) => !badProductEntry(p) && /(?:^|\/)tests?\//.test(p) && /\.(?:test|spec)\.[a-z0-9]+$/i.test(p);
export function maintenanceTestAdds(text, stagedAdds) {
  const paths = (parseWork(text).lists.maintenance_tests || []).filter(maintenanceTestGlob).map(globRe);
  return stagedAdds.filter((p) => paths.some((re) => re.test(p)));
}
/** 제품 경로가 아닌지 — { test(경로) }. extra: 더 허용할 루트 파일 · product: 제품 경로 선언(있으면 그 경로만 제품이고 extra·기본 목록은 쓰지 않는다) */
export const nonProduct = (extra = [], product = []) => { const res = productRes(product); if (res.length) return { test: (p) => !res.some((re) => re.test(p)) }; const files = new Set([...CORE_ROOT_FILES, ...extra]); return { test: (p) => NON_PRODUCT_DIR.test(p) || files.has(p) }; };
/** 코어 기본만(프로젝트 확장 없음). 프로젝트 판정은 nonProductOf(root) */
export const NON_PRODUCT = nonProduct();
export const nonProductOf = (root) => nonProduct(rootFiles(root), productEntries(root));
/** harness.yaml 원문(ci는 base 쪽)으로 — PR이 스스로 등재한 루트 파일은 그 PR의 판정에서 면제되지 않는다 */
export const nonProductOfYaml = (text) => { const w = parseWork(text); return nonProduct(w.rootFiles.filter((s) => !notRootEntry(s)), w.product); };
/** 템플릿 저장소의 REP 브랜치(HARNESS §9 rep/<slug>) — 브랜치=기록 검사 면제. init.mjs·.harness/tiers는 보조 표지(prune 안 한 프로젝트에도 남는다)이고 실질 방어는 바뀐 경로에 제품 경로가 없다는 것(main 직접 커밋 허용 범위와 같다). ci(PR 전체)·pre-commit(스테이징)이 같이 쓴다 */
export const templateRep = (root, branch, paths, np = nonProductOf(root)) => existsSync(join(root, 'init.mjs')) && existsSync(join(root, '.harness', 'tiers')) && /^rep\/[a-z0-9-]+$/.test(branch) && paths.every((f) => np.test(f));
const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
const globRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*') + '(?:/.*)?$');

export function fdrScope(root, id) {
  const dir = join(root, recordDir(id), id);
  const head = existsSync(join(dir, 'manifest.yaml')) ? readFileSync(join(dir, 'manifest.yaml'), 'utf8') : existsSync(join(dir, 'fdr.md')) ? readFileSync(join(dir, 'fdr.md'), 'utf8') : '';
  const m = head.match(/^scope:\s*\[([^\]]*)\]/m);
  return m ? m[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : [];
}

/** 반환 [] = 통과, 문자열[] = 거부 사유 */
export function judge({ branch, base = 'main', staged, scope = [], finishing = false, np = NON_PRODUCT }) {
  const problems = [];
  const product = staged.filter((p) => !np.test(p));
  const m = branch.match(/^(fdr|rfc|ho|mtg|inc|retro|plan)\/([A-Z]+-\d{6}-[a-z0-9-]+)$/);
  if (branch === base || branch === 'main') {
    if (product.length && !finishing) problems.push(`${branch}에 제품 코드를 직접 커밋하지 않는다: ${product.slice(0, 3).join(', ')}${product.length > 3 ? ' …' : ''} — node .harness/scripts/work.mjs start <ID>로 브랜치를 열어 작업하고 finish로 병합`);
    return problems;
  }
  if (!m) return [`브랜치 이름이 기록 ID 형식이 아니다: ${branch} — <type>/<TYPE-YYMMDD-slug> (work.mjs start가 만든다)`];
  const [, type, id] = m;
  const other = staged.filter((p) => { const r = p.match(RECORD_PATH_RE); return r && r[2].replace(/\.md$/, '') !== id && !/\.generated\.md$/.test(p); });
  if (other.length && type !== 'plan') problems.push(`${branch}에서 다른 기록을 고치지 않는다: ${other.slice(0, 3).join(', ')} — 그 기록의 브랜치에서`);
  if (type === 'fdr' && product.length) {
    if (!scope.length) problems.push(`${id}의 scope:가 비어 있다 — fdr.md/manifest.yaml 머리말에 이 FDR이 고치는 제품 경로 glob을 선언한 뒤 커밋 (예: scope: [src/customs/**, src/config/weights.yaml])`);
    else { const res = scope.map(globRe); const out = product.filter((p) => !res.some((re) => re.test(p))); if (out.length) problems.push(`${id} scope 밖 제품 경로: ${out.slice(0, 3).join(', ')} — scope를 넓히거나(겹침은 lint ⑭) 공유 변경은 별도 lite FDR로 먼저`); }
  }
  if (['ho', 'mtg', 'inc', 'retro'].includes(type) && product.length) problems.push(`${branch}에는 제품 코드를 두지 않는다 — 재현물은 ${recordRel(id)}/evidence/`);
  if (type === 'plan' && product.length && !finishing) problems.push(`${branch}는 통합 브랜치다 — 제품 코드는 fdr/* 브랜치에서 만들어 병합한다`);
  return problems;
}

/** 스테이징된 경로 — 삭제·이동 전 경로까지(--no-renames: 이동은 삭제+추가). 제품 파일을 지우거나 docs/로 옮기는 것도 제품 변경이다(ci.mjs changedFiles와 같은 기준).
 *  base는 이름 하나 또는 목록 — 격리 브랜치로 가는 FDR(기록 머리 base:)은 그 브랜치를 merge로 받는다 */
export function stagedPaths(cwd, base = 'main') {
  const list = (extra = []) => gitPaths(cwd, ['diff', '--cached', '--name-only', '--no-renames', ...extra], { quiet: true });   // -z(O57 — " \ 줄바꿈 든 이름)   // 인자 배열(셸 없음)
  const all = list();
  // 병합 커밋(MERGE_HEAD) 중이고 들어오는 쪽이 기준 브랜치(base · origin/base)면, 그 판과 같은 파일(main에서 그대로 들어온 남의 기록 · 코드)은
  // 이 브랜치의 변경이 아니다 — 들어오는 판 대비로 달라진 것(이 브랜치 몫 · 충돌 해소 · 들어온 것을 되돌리거나 뺀 것)을 판정한다(실증 O27: 쌓은 브랜치가 main을 merge로 받는 길이 막혔다).
  // HEAD 대비와 교집합을 내면 「들어온 남의 기록을 되돌림 · 인덱스에서 뺌」이 HEAD와 같아져 빠졌다(리뷰 P2) — 들어온 판 대비 전부를 본다
  let mh = ''; try { mh = runGit(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { quiet: true }); } catch { return all; }
  const fromBase = [base].flat().filter(Boolean).flatMap((b) => [b, `origin/${b}`]).some((b) => { try { runGit(cwd, ['merge-base', '--is-ancestor', mh, b], { quiet: true }); return true; } catch { return false; } });
  if (!fromBase) return all;   // 기준 브랜치가 아닌 것을 병합 — 들어오는 변경 전부가 이 브랜치 몫(지금처럼)
  return list([mh]);
}

/** FDR 기록 머리의 병합 대상(base:) — 없으면 ''. fdr.md는 머리말만 읽는다. HEAD · fdr/* · rfc/*는 대상이 아니다(lib/refs.mjs recordBase).
 *  committed: true면 HEAD에 커밋된 기록에서 읽는다 — pre-commit이 쓴다: 작업 트리 · 스테이징에만 적은 base:로 그 브랜치 merge의 scope 판정을 비켜 가지 못하게(#74 리뷰 F6) */
export function fdrBase(root, id, { committed = false } = {}) {
  if (!id) return '';
  const rel = `${recordDir(id)}/${id}`; const fm = (t) => (String(t).match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1];
  if (committed) { const show = (f) => { try { return runGit(root, ['show', `HEAD:${rel}/${f}`], { raw: true, quiet: true }); } catch { return null; } }; const m = show('manifest.yaml'); return recordBase(m ?? fm(show('fdr.md') ?? '')); }
  const dir = join(root, rel);
  return recordBase(existsSync(join(dir, 'manifest.yaml')) ? rd(join(dir, 'manifest.yaml')) : fm(rd(join(dir, 'fdr.md'))));
}

/** pre-commit 판정 — 반환 [거부 사유]. root의 harness.yaml(work.base·work.root_files)과 FDR scope를 읽는다 */
export function precommit(root, { branch, staged, finishing = false }) {
  let np = nonProductOf(root);
  if (templateRep(root, branch, staged, np)) return [];
  const base = workOf(root).base || 'main';
  if (branch === base || branch === 'main') {
    let baseYaml = '';
    try { baseYaml = runGit(root, ['show', 'HEAD:harness.yaml'], { raw: true }); } catch { /* 첫 커밋은 별도 허용 없음 */ }
    if (parseWork(baseYaml).lists.maintenance_tests?.length) {
      const productPaths = np;
      const added = gitPaths(root, ['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=A']);
      const allowed = new Set(maintenanceTestAdds(baseYaml, added));
      np = { test: (p) => productPaths.test(p) || allowed.has(p) };
    }
  }
  const id = (branch.match(/^fdr\/([A-Z]+-\d{6}-[a-z0-9-]+)$/) || [])[1];
  return judge({ branch, base, staged, scope: id ? fdrScope(root, id) : [], finishing, np });
}

const IS_MAIN = Boolean(process.argv[1]) && /check-branch-record\.mjs$/.test(process.argv[1]);
if (IS_MAIN) {
if (process.argv.includes('--self-test')) {
  const { execSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const cases = [
    [{ branch: 'main', staged: ['docs/decisions/ADR-260101-x.md', 'rules/product.md'] }, 0],
    [{ branch: 'main', staged: ['src/a.ts'] }, 1],
    [{ branch: 'main', staged: ['.agents/skills/x/SKILL.md', '.gemini/commands/x.toml', '.claude/skills/x/SKILL.md', '.github/hooks/harness.json'] }, 0],
    [{ branch: 'main', staged: ['.harnessc/agents/developer.md'] }, 0],   // 익스텐션 장치 폴더 — 에이전트 정의(git 공유)는 제품 경로가 아니다
    [{ branch: 'main', staged: ['.harnessc2/x'] }, 1], [{ branch: 'main', staged: ['.harnessd/x'] }, 1], [{ branch: 'main', staged: ['.harnessc'] }, 1],   // 이웃 이름 · 폴더 아닌 같은 이름은 제품 경로(리뷰 지적)
    [{ branch: 'main', staged: ['mockups/screens/ds/list/01-default.html', 'mockups/screens/ds/list/rev.yaml'] }, 0],
    [{ branch: 'main', staged: ['src/a.ts'], finishing: true }, 0],
    [{ branch: 'fdr/FDR-260101-x', staged: ['src/customs/api.ts', 'docs/features/FDR-260101-x/fdr.md'], scope: ['src/customs/**'] }, 0],
    [{ branch: 'fdr/FDR-260101-x', staged: ['src/other/b.ts'], scope: ['src/customs/**'] }, 1],
    [{ branch: 'fdr/FDR-260101-x', staged: ['src/customs/api.ts'], scope: [] }, 1],
    [{ branch: 'fdr/FDR-260101-x', staged: ['docs/features/FDR-260101-y/fdr.md'], scope: ['src/**'] }, 1],
    [{ branch: 'fdr/FDR-260101-x', staged: ['docs/records/INC-260101-z.md'], scope: ['src/**'] }, 1],
    [{ branch: 'fdr/FDR-260101-x', staged: ['src/config/weights.yaml'], scope: ['src/config/*.yaml'] }, 0],
    [{ branch: 'rfc/RFC-260101-q', staged: ['src/anything/x.ts', 'docs/research/RFC-260101-q/rfc.md'] }, 0],
    [{ branch: 'rfc/RFC-260101-q', staged: ['docs/decisions/ADR-260101-z.md'] }, 1],
    [{ branch: 'ho/HO-260101-h', staged: ['src/x.ts'] }, 1],
    [{ branch: 'ho/HO-260101-h', staged: ['docs/handoffs/HO-260101-h/01-codex.md', 'docs/INDEX.generated.md'] }, 0],
    [{ branch: 'plan/PLAN-260101-p', staged: ['src/x.ts'] }, 1],
    [{ branch: 'plan/PLAN-260101-p', staged: ['docs/features/FDR-260101-x/fdr.md'] }, 0],
    [{ branch: 'feature/random', staged: ['docs/x.md'] }, 1],
    [{ branch: 'main', staged: ['README.md', 'harness.yaml', '.gitignore', 'AGENTS.md'] }, 0],
    [{ branch: 'main', staged: ['package.json'] }, 1],
    [{ branch: 'main', staged: ['main.py'] }, 1],
    [{ branch: 'ho/HO-260101-h', staged: ['main.py'] }, 1],
    [{ branch: 'fdr/FDR-260101-x', staged: ['package.json'], scope: ['src/customs/**'] }, 1],
  ];
  let fail = 0;
  for (const [inp, want] of cases) { const got = judge(inp).length; if ((got > 0) !== (want > 0)) { fail++; console.error('FAIL', JSON.stringify(inp), judge(inp)); } }
  const re = globRe('src/customs/**'); if (!re.test('src/customs/a/b.ts') || re.test('src/other/a.ts')) { fail++; console.error('FAIL glob'); }
  // ? = 한 글자(/ 제외) — lint ⑭ scopeOverlap과 같은 뜻(리뷰 #22 P2 — 정규식 수량자였다: a?.ts가 .ts · a.ts에 맞음)
  { const q = globRe('src/a?.ts'); if (!q.test('src/ab.ts') || q.test('src/a.ts') || q.test('src/.ts') || q.test('src/abc.ts') || q.test('src/a/.ts')) { fail++; console.error('FAIL glob ?'); } }
  // 스테이징 경로 — 삭제·이동 전 경로까지(임시 git 저장소)
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
  const t = mkdtempSync(join(tmpdir(), 'cbr-st-')); const gx = (c) => execSync(`git -c user.name=t -c user.email=t@t ${c}`, { cwd: t, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });   // shell-ok: self-test 임시 저장소 · 고정 값
  try {
    gx('init -q -b main'); mkdirSync(join(t, 'src')); mkdirSync(join(t, 'docs')); writeFileSync(join(t, 'src', 'a.ts'), 'a\n'); writeFileSync(join(t, 'src', 'b.ts'), 'b\nb\nb\n'); writeFileSync(join(t, 'docs', 'x.md'), 'x\n');
    gx('add -A'); gx('commit -q -m base'); gx('rm -q src/a.ts'); gx('mv src/b.ts docs/b.md');
    const sp = stagedPaths(t); for (const f of ['src/a.ts', 'src/b.ts', 'docs/b.md']) if (!sp.includes(f)) { fail++; console.error('FAIL 스테이징 경로 누락', f, sp); }
    if (!judge({ branch: 'main', staged: sp }).length) { fail++; console.error('FAIL main에서 제품 파일 삭제·이동 미차단'); }
    // pre-commit 판정(precommit) — 루트 파일 확장(work.root_files) · 템플릿 rep/ 면제(ci와 같은 조건)
    const P = (branch, staged) => precommit(t, { branch, staged }).length;
    writeFileSync(join(t, 'harness.yaml'), 'mockup:\n  root_files: [package.json]\n\nwork:\n  base: main\n  root_files: [pyproject.toml, ".npmrc", src/a.ts, "lib\\\\x.ts"]   # x\n');
    if (P('main', ['pyproject.toml', '.npmrc']) || P('main', ['README.md', '.mcp.json', '.editorconfig'])) { fail++; console.error('FAIL work.root_files·코어 루트 파일 오탐'); }
    // 'lib\x.ts'는 POSIX에서 루트 파일 이름이 될 수 있다 — 항목이 버려져야 그 경로가 제품으로 막힌다(역슬래시 판별을 빼는 변이에서 실패)
    if (!P('main', ['src/a.ts']) || !P('main', ['lib\\x.ts'])) { fail++; console.error('FAIL work.root_files의 하위 경로(src/a.ts·lib\\x.ts)를 제품 경로에서 뺌'); }
    if (rootFiles(t).join() !== 'pyproject.toml,.npmrc' || rootFileEntries(t).join('|') !== 'pyproject.toml|.npmrc|src/a.ts|lib\\x.ts') { fail++; console.error('FAIL rootFiles 하위 경로 버림', rootFiles(t), rootFileEntries(t)); }
    // work 절 해석(parseWork) — CRLF·BOM·절 안 빈 줄·0열 주석·블록 목록·여러 줄 흐름 목록·따옴표 안 #·쉼표 / 해석 실패는 errors
    const pw = [
      ['\uFEFFwork:\r\n  base: dev\r\n  root_files: [a.toml, b.cfg]\r\n', 'dev', 'a.toml|b.cfg', 0],
      ['work:\n  base: main\n\n# 주석\n  root_files: [a.toml]\nother:\n  root_files: [z]\n', 'main', 'a.toml', 0],
      ['work:   # 절 주석\n  root_files:\n    - a.toml\n\n    - "b # c"   # 끝 주석\n  base: dev\n', 'dev', 'a.toml|b # c', 0],
      ['work:\n  root_files:\n  - a.toml\n  - b.cfg\n', '', 'a.toml|b.cfg', 0],
      ['work:\n  root_files: [a.toml,\n    "b,c"]\n  base: x\n', 'x', 'a.toml|b,c', 0],
      ["work:\n  root_files: ['it''s', \"q\\\"\"]\n", '', "it's|q\"", 0],
      ['work:\n  root_files: a.toml\n', '', '', 1],
      ['work:\n  root_files: [a.toml\n', '', '', 1],
      ['work:\n  root_files:\n    a.toml\n', '', '', 1],
      ['work: {root_files: [a]}\n', '', '', 1],
      ['mockup:\n  root_files: [a]\n', '', '', 0],
      // r3 R3-1 — 경고 없이 []가 되던 형식은 errors / 블록 스칼라 안의 가짜 키는 오인하지 않는다
      ['work:\n  root_files : [a.toml]\n', '', '', 1],
      ['work:\n  "root_files": [a.toml]\n', '', '', 1],
      ['work:\n  root_files:[a.toml]\n', '', '', 1],
      ['work:\n  base: main\n    root_files: [a.toml]\n', 'main', '', 1],
      ['work:\n  base: main\n \troot_files: [a.toml]\n', 'main', '', 1],
      ['work:\n  base: main\nwork:\n  root_files: [a.toml]\n', 'main', '', 1],
      ['work:\n  root_files: [a.toml] x\n', '', 'a.toml', 1],
      ['work:\n  root_files: [a.toml\n  base: dev\n  link: [x]\n', 'dev', '', 1],
      ['work:\n  setup: |\n    echo root_files: [z]\n  root_files: [a.toml]\n', '', 'a.toml', 1],
      // r4 R4-1 — 같은 키가 두 번이면 errors(뒤 값만 남는 것을 숨기지 않는다)
      ['work:\n  root_files: [a.toml]\n  root_files: [b.toml]\n', '', 'b.toml', 1],
      ['work:\n  merge: ff\n  merge: pr\n', '', '', 1],
      ['work:\n  setup: |2\n', '', '', 1],   // r5 R5-1 — 들여쓰기 표시가 붙은 블록 스칼라(본문 없음)도 errors
    ];
    // r4 R4-2·R4-3 — 블록 스칼라는 값으로 쓰지 않고(errors 1건) 본문(탭 포함)은 건너뛴다 · 다음 키에서 건너뛰기를 끝낸다(그 뒤 깊은 줄은 들여쓰기 오류)
    { const r = parseWork('work:\n  setup: |\n    pnpm i\n    \tmake\n  dir: a\n    merge: pr\n');
      if ('setup' in r.values || r.values.dir !== 'a' || r.errors.length !== 2 || !r.errors.some((e) => /블록 스칼라/.test(e)) || !r.errors.some((e) => /맞지 않는 줄\(merge: pr\)/.test(e))) { fail++; console.error('FAIL parseWork 블록 스칼라·건너뛰기 끝', r); } }
    for (const [s, base, rf, ne] of pw) { const r = parseWork(s); if (r.base !== base || r.rootFiles.join('|') !== rf || (r.errors.length > 0) !== (ne > 0)) { fail++; console.error('FAIL parseWork', JSON.stringify(s), r); } }
    { const r = parseWork('work:\n  dir: ../wt   # x\n  merge: "pr"\n  link: [.env.local, "a b"]\n  setup: ""\n'); if (r.values.dir !== '../wt' || r.values.merge !== 'pr' || r.lists.link.join('|') !== '.env.local|a b' || r.values.setup !== '' || r.errors.length) { fail++; console.error('FAIL parseWork values·lists', r); } }
    writeFileSync(join(t, 'harness.yaml'), 'work:\r\n  base: main\r\n\r\n  root_files:\r\n    - pyproject.toml\r\n');
    if (P('main', ['pyproject.toml'])) { fail++; console.error('FAIL CRLF·빈 줄·블록 목록 root_files를 pre-commit이 못 읽음'); }
    writeFileSync(join(t, 'harness.yaml'), 'work:\n  base: dev\n');
    if (!P('dev', ['src/a.ts']) || P('dev', ['docs/x.md'])) { fail++; console.error('FAIL pre-commit이 work.base(dev)를 읽지 않음 — base의 문서 커밋을 기록 아닌 브랜치로 거부'); }
    writeFileSync(join(t, 'harness.yaml'), 'mockup:\n  root_files: [package.json]\n\nwork:\n  base: main\n  root_files: [pyproject.toml, ".npmrc", src/a.ts, "lib\\\\x.ts"]   # x\n');
    if (!P('main', ['package.json'])) { fail++; console.error('FAIL 다른 절의 root_files를 읽음(package.json 미차단)'); }
    if (!P('rep/x', ['.harness/HARNESS.md'])) { fail++; console.error('FAIL 템플릿 아닌 저장소의 rep/ 커밋 미차단'); }
    // work.product — 선언한 경로만 제품 경로. 나머지(새 루트 폴더·루트 파일)는 main에 바로. 쓸 수 없는 항목은 버리고, 남는 것이 없으면 기본 판정
    writeFileSync(join(t, 'harness.yaml'), 'work:\n  base: main\n  product: ["legacy/**", app]\n');
    if (P('main', ['notes/a.md', 'package.json', 'tools/x.mjs', 'legacyx/a.cs'])) { fail++; console.error('FAIL work.product 밖 경로를 제품으로 막음'); }
    if (!P('main', ['legacy/a.cs']) || !P('main', ['legacy/sub/b.cs']) || !P('main', ['app/x.ts']) || !P('main', ['notes/a.md', 'app/x.ts'])) { fail++; console.error('FAIL work.product 안 경로를 main에서 미차단'); }
    if (precommit(t, { branch: 'main', staged: ['legacy/a.cs'], finishing: true }).length) { fail++; console.error('FAIL work.product 경로의 finish 병합 오탐'); }
    writeFileSync(join(t, 'harness.yaml'), 'work:\n  base: main\n  product: [docs/x, "../y", "/abs", ".harness", ""]\n');
    if (!P('main', ['src/a.ts']) || P('main', ['docs/x/a.md'])) { fail++; console.error('FAIL 쓸 수 없는 work.product 항목뿐일 때 기본 판정으로 돌아가지 않음'); }
    if (['docs/x', '../y', 'a/../b', '/abs', 'C:/x', '~/x', 'a\\b', '.harness', 'rules', '', ' src'].some((s) => !badProductEntry(s)) || ['src', 'src/**', 'legacy/app/*.cs', 'package.json'].some((s) => badProductEntry(s))) { fail++; console.error('FAIL badProductEntry'); }
    writeFileSync(join(t, 'harness.yaml'), 'work:\n  base: main\n  product: src/**\n');
    if (!workErrors(t).some((e) => /work\.product/.test(e)) || !P('main', ['src/a.ts'])) { fail++; console.error('FAIL 목록 아닌 work.product'); }
    if (nonProductOfYaml('work:\n  product: [legacy]\n').test('legacy/a.cs') || !nonProductOfYaml('work:\n  product: [legacy]\n').test('newdir/a.md') || !nonProductOfYaml('work:\n  base: main\n').test('docs/a.md') || nonProductOfYaml('work:\n  base: main\n').test('newdir/a.md')) { fail++; console.error('FAIL nonProductOfYaml work.product'); }
    writeFileSync(join(t, 'harness.yaml'), 'mockup:\n  root_files: [package.json]\n\nwork:\n  base: main\n  root_files: [pyproject.toml, ".npmrc", src/a.ts, "lib\\\\x.ts"]   # x\n');
    writeFileSync(join(t, 'init.mjs'), '//\n'); if (!P('rep/x', ['.harness/HARNESS.md'])) { fail++; console.error('FAIL init.mjs만 있는 저장소의 rep/ 커밋 미차단'); }
    mkdirSync(join(t, '.harness', 'tiers'), { recursive: true });
    if (P('rep/x', ['.harness/HARNESS.md', 'init.mjs', 'pyproject.toml'])) { fail++; console.error('FAIL 템플릿 rep/ 커밋 오탐', precommit(t, { branch: 'rep/x', staged: ['.harness/HARNESS.md'] })); }
    if (!P('rep/x', ['.harness/HARNESS.md', 'src/a.ts']) || !P('rep/x', ['package.json'])) { fail++; console.error('FAIL rep/ 커밋의 제품 경로(루트 package.json 포함) 미차단'); }
    if (!P('rep/Bad_Slug', ['.harness/HARNESS.md'])) { fail++; console.error('FAIL rep/ 슬러그 형식 밖 미차단'); }
    rmSync(join(t, 'init.mjs')); if (!P('rep/x', ['.harness/HARNESS.md'])) { fail++; console.error('FAIL tiers만 있는 저장소의 rep/ 커밋 미차단'); }
  } catch (e) { fail++; console.error('FAIL 예외', e.message); } finally { rmSync(t, { recursive: true, force: true }); }
  // 실증 O27 — 쌓은 fdr 브랜치가 main을 merge로 받을 때: main에서 그대로 들어온 남의 파일은 판정하지 않고(통과), 다른 브랜치를 병합하면 지금처럼 그 변경도 판정
  { const { mkdtempSync, rmSync: rm, writeFileSync: wf, mkdirSync: md } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'cbr-merge-')); const G = (c) => execSync(`git ${c}`, { cwd: t, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
    const put = (p, b) => { md(dirname(join(t, p)), { recursive: true }); wf(join(t, p), b); };
    try {
      G('init -q -b main'); G('config user.email t@t'); G('config user.name t'); G('config core.autocrlf false');
      put('src/base.ts', 'b'); G('add -A'); G('commit -q -m base');
      G('switch -q -c fdr/FDR-260101-mine'); put('src/mine/a.ts', 'm'); G('add -A'); G('commit -q -m mine');
      G('switch -q main'); put('src/other/x.ts', 'o'); put('docs/features/FDR-260101-other/fdr.md', '# o'); G('add -A'); G('commit -q -m other');
      G('switch -q -c fdr/FDR-260101-side main~1'); put('src/side/s.ts', 's'); G('add -A'); G('commit -q -m side');
      G('switch -q fdr/FDR-260101-mine'); try { G('merge --no-ff --no-commit main'); } catch { /* 충돌 없음 기대 */ }
      const J = () => judge({ branch: 'fdr/FDR-260101-mine', base: 'main', staged: stagedPaths(t, 'main'), scope: ['src/mine/**'] });
      const sm = stagedPaths(t, 'main'); const pm = J();
      if (sm.some((p) => /other/.test(p)) || pm.length) { fail++; console.error('FAIL O27 main을 merge로 받기 — 들어온 남의 파일이 판정됨', sm, pm); }
      // 받으며 남의 기록을 고침 · 들어온 남의 변경을 되돌림(HEAD 판) · 들어온 남의 파일을 인덱스에서 뺌 — 셋 다 여전히 거부(리뷰 P2 · P3)
      put('docs/features/FDR-260101-other/fdr.md', '# 고침'); G('add -A'); if (!J().some((x) => /다른 기록|FDR-260101-other/.test(x))) { fail++; console.error('FAIL O27 받으며 남의 기록 고침이 통과'); }
      G('rm -q -f docs/features/FDR-260101-other/fdr.md');   // HEAD 판으로 되돌림 = 이 브랜치엔 없던 남의 기록을 뺌
      if (!J().length) { fail++; console.error('FAIL O27 들어온 남의 기록을 되돌리거나 뺀 병합이 통과'); }
      G('merge --abort'); try { G('merge --no-ff --no-commit main'); } catch { /* */ }
      G('rm -q -f src/other/x.ts');
      if (!J().length) { fail++; console.error('FAIL O27 들어온 남의 코드를 인덱스에서 뺀 병합이 통과'); }
      G('merge --abort'); try { G('merge --no-ff --no-commit fdr/FDR-260101-side'); } catch { /* */ }
      const ss = stagedPaths(t, 'main');
      if (!ss.includes('src/side/s.ts')) { fail++; console.error('FAIL O27 기준 아닌 브랜치 병합은 그 변경도 판정해야', ss); }
      G('merge --abort');
      // 격리 브랜치로 가는 FDR(기록 머리 base:)은 그 브랜치를 merge로 받는다 — 대상 목록에 든 브랜치도 기준 브랜치(빈 이름은 버린다)
      G('branch -q -f hold/x fdr/FDR-260101-side'); try { G('merge --no-ff --no-commit hold/x'); } catch { /* */ }
      if (stagedPaths(t, ['main', 'hold/x']).includes('src/side/s.ts') || !stagedPaths(t, ['main', '']).includes('src/side/s.ts')) { fail++; console.error('FAIL 대상 브랜치(base:) merge로 받기', stagedPaths(t, ['main', 'hold/x']), stagedPaths(t, ['main', ''])); }
      G('merge --abort');
      put('docs/features/FDR-260101-mine/fdr.md', '---\nid: FDR-260101-mine\nscope: []\nbase: origin/hold/x   # 대상\n---\nbase: other\n'); put('docs/features/FDR-260101-std/manifest.yaml', 'id: FDR-260101-std\nbase: null   # 비면 work.base\n'); put('docs/features/FDR-260101-body/fdr.md', '---\nid: FDR-260101-body\n---\nbase: hold/x\n');
      if (fdrBase(t, 'FDR-260101-mine') !== 'hold/x' || fdrBase(t, 'FDR-260101-std') !== '' || fdrBase(t, 'FDR-260101-body') !== '' || fdrBase(t, 'FDR-260101-none') !== '' || fdrBase(t, '') !== '') { fail++; console.error('FAIL fdrBase — 머리말의 base:만 · 없으면 빈 값'); }
      // 커밋된 기록에서만(pre-commit) — 작업 트리 · 스테이징에만 있는 base:는 읽지 않는다 · fdr/*는 대상이 아니다
      G('add -A'); if (fdrBase(t, 'FDR-260101-mine', { committed: true }) !== '') { fail++; console.error('FAIL fdrBase committed — 스테이징만 한 base:를 읽음'); }
      G('commit -q -m base'); if (fdrBase(t, 'FDR-260101-mine', { committed: true }) !== 'hold/x') { fail++; console.error('FAIL fdrBase committed — 커밋된 base:를 읽지 못함'); }
      put('docs/features/FDR-260101-mine/fdr.md', '---\nid: FDR-260101-mine\nbase: fdr/FDR-260101-side\n---\n'); if (fdrBase(t, 'FDR-260101-mine') !== '') { fail++; console.error('FAIL fdrBase — fdr/*를 대상으로 읽음'); }
    } catch (e) { fail++; console.error('FAIL O27 예외', e.message.split(String.fromCharCode(10))[0]); }
    rm(t, { recursive: true, force: true }); }
  console.log(fail ? `self-test FAIL (${fail})` : `self-test OK (브랜치·경로 ${cases.length}건 · glob · 삭제·이동 스테이징 2 · 병합 커밋(main 받기 · 다른 브랜치) 2 · pre-commit 루트 파일 확장 5(하위 경로 버림 2·CRLF 블록 목록 1) · work 절 해석 23(해석 실패 16) · 블록 스칼라 1 · values·lists 1 · work.base 1 · rep/ 면제 6 · 병합 대상(base:) 5)`);
  process.exit(fail ? 1 : 0);
}

const g = (args) => runGit(ROOT, args, { quiet: true });
let branch = ''; try { branch = g(['branch', '--show-current']); } catch { process.exit(0); }
if (!branch) process.exit(0);   // detached — 병합·리베이스 중간 상태는 판정하지 않는다
const problems = precommit(ROOT, { branch, staged: stagedPaths(ROOT, [workOf(ROOT).base || 'main', fdrBase(ROOT, (branch.match(/^fdr\/([A-Z]+-\d{6}-[a-z0-9-]+)$/) || [])[1] || '', { committed: true })]), finishing: process.env.HARNESS_WORK_FINISH === '1' });
if (problems.length) { console.log('[check-branch-record] ' + problems.join('\n[check-branch-record] ')); process.exit(1); }
}
