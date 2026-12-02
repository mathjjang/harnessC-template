#!/usr/bin/env node
// sync-core.mjs — 템플릿의 코어(모든 프로젝트 동일 부분)를 이 프로젝트에 내려받는다. lint ⑫가 막은 차이를 푸는 유일한 길.
// 사용: node .harness/scripts/sync-core.mjs [--from <경로 | 주소@태그 | owner/repo@태그>] [--dry-run] [--allow-older] [--help]
//   --from이 없으면 harness.yaml `upstream.repo`@`upstream.ref`(릴리스 태그)에서 받는다 — 로컬 clone 없이 정해진 버전을 내려받는 길. 받은 출처·SHA는 manifest에 남는다.
//   CORE_PATHS(lib/core-files.mjs)를 복사하고 {{PROJECT_NAME}}·{{TIER}}를 harness.yaml 값으로 치환한 뒤 .harness/init-manifest.json의 core 해시를 갱신한다.
//   프로젝트 고유 파일(rules/ · docs/ · harness.yaml · README.md)은 건드리지 않는다. --self-test: 임시 모형에서 복사·치환·해시 갱신 확인.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { localDate } from './lib/dates.mjs';   // 날짜는 로컬로 한 곳에서(실증 O53)
import { node as runNode, runResult } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corePathsOf, hashCore, sha } from './lib/core-files.mjs';
import { fetchSource, readUpstream } from './lib/upstream.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();

/** 'a.b.c' 비교(-1 · 0 · 1) — 숫자 아닌 칸은 0 */
export function cmpVersion(a, b) { const p = (v) => String(v || '').replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0); const x = p(a), y = p(b); for (let k = 0; k < 3; k++) if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) < (y[k] || 0) ? -1 : 1; return 0; }
/** 이 프로젝트가 지금 가진 코어 버전 — manifest coreVersion(sync가 남김) */
export function currentCoreVersion(root) { try { return JSON.parse(readFileSync(join(root, '.harness', 'init-manifest.json'), 'utf8')).coreVersion || ''; } catch { return ''; } }

export function sync(root, from, { dryRun = false, source = null, allowOlder = false } = {}) {
  if (!existsSync(join(from, '.harness', 'HARNESS.md'))) throw new Error(`템플릿이 아니다: ${from}`);
  // 옛 출처로 덮지 않는다(O55 — upstream.ref가 옛 태그로 남아 있으면 무인자 실행이 새 코어를 옛판으로 되돌렸다)
  const have = currentCoreVersion(root), got = yamlScalar(readFileSync(join(from, 'harness.yaml'), 'utf8'), 'harness');
  if (have && got && cmpVersion(got, have) < 0 && !allowOlder) throw new Error(`출처 코어 ${got}가 지금 코어 ${have}보다 옛판이다 — 덮지 않는다. harness.yaml upstream.ref를 새 태그로 고치거나 --from으로 출처를 주고, 정말 되돌리려면 --allow-older`);
  const hy = readFileSync(join(root, 'harness.yaml'), 'utf8');
  const vars = { PROJECT_NAME: yamlScalar(hy, 'project').replace(/^"|"$/g, ''), TIER: yamlScalar(hy, 'tier') };
  const before = hashCore(root, corePathsOf(root));
  const paths = corePathsOf(from);   // 새 버전의 코어 목록 — 이번 릴리스에서 코어가 된 파일도 한 번에 내려온다
  if (!dryRun) {
    for (const rel of paths) {
      const src = join(from, rel); if (!existsSync(src)) continue;
      const dst = join(root, rel);
      if (statSync(src).isDirectory()) { rmSync(dst, { recursive: true, force: true }); cpSync(src, dst, { recursive: true, filter: (s) => !/init-manifest\.json$|[\\/]tiers([\\/]|$)/.test(s) }); }
      else { mkdirSync(dirname(dst), { recursive: true }); cpSync(src, dst); }
    }
    // 티어 오버레이(.harness 아래만 — 예: L의 templates/FDR-full) — 위에서 templates를 통째로 바꿨으므로 다시 얹는다. 안 하면 L 프로젝트가 FDR-full을 잃는다
    const ov = join(from, '.harness', 'tiers', vars.TIER || 'M', '.harness');
    if (existsSync(ov)) cpSync(ov, join(root, '.harness'), { recursive: true });
    // 치환은 프로젝트명이 들어가는 입구 파일 셋만 — 스크립트·템플릿·런북의 {{…}}는 원본 그대로여야 한다
    for (const f of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) { const p = join(root, f); if (!existsSync(p)) continue; const t = readFileSync(p, 'utf8'); const u = t.replace(/\{\{(PROJECT_NAME|TIER)\}\}/g, (m, k) => vars[k] || m); if (u !== t) writeFileSync(p, u); }
  }
  let after;
  if (dryRun) {
    after = hashCore(from, paths);
    // 티어 오버레이도 센다 — 실제 동기화가 얹는 것과 같게
    const ov = join(from, '.harness', 'tiers', vars.TIER || 'M', '.harness');
    const walk = (d, rel) => { if (!existsSync(d)) return; for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name), r2 = `${rel}/${e.name}`; if (e.isDirectory()) walk(f, r2); else if (!/\.gitkeep$/.test(e.name)) after[`.harness${r2}`] = sha(readFileSync(f, 'utf8').replace(/\r\n/g, '\n')); } };
    walk(ov, '');
    for (const f of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) if (existsSync(join(from, f))) after[f] = sha(readFileSync(join(from, f), 'utf8').replace(/\r\n/g, '\n').replace(/\{\{(PROJECT_NAME|TIER)\}\}/g, (m, k) => vars[k] || m)); }
  else after = hashCore(root, paths);
  const changed = Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]);
  if (!dryRun) {
    const mp = join(root, '.harness', 'init-manifest.json');
    const m = existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : { schema: 'harnessC.init-manifest', version: 2 };
    m.core = after; m.coreVersion = yamlScalar(readFileSync(join(from, 'harness.yaml'), 'utf8'), 'harness'); m.syncedAt = localDate();
    if (source) m.upstream = { source: source.label, sha: source.sha };   // 어디서 어떤 커밋을 받았나 — 재현 근거
    writeFileSync(mp, JSON.stringify(m, null, 2) + '\n');
    // 런타임 입구(.claude/skills 등)는 코어가 아니라 생성물 — 내려받은 런북으로 다시 만든다
    const hb = join(root, '.harness', 'scripts', 'harness-build.mjs');
    if (existsSync(hb)) { try { runNode(root, [hb], { quiet: true }); } catch { /* pre-commit --check가 알린다 */ } }
  }
  return { changed, vars };
}

if (process.argv.includes('--self-test')) {
  const tmp = join(HERE, '..', '.sync-selftest'); rmSync(tmp, { recursive: true, force: true });
  const tpl = join(tmp, 'tpl'), proj = join(tmp, 'proj');
  for (const d of ['.harness/scripts/lib', '.claude/hooks']) { mkdirSync(join(tpl, d), { recursive: true }); mkdirSync(join(proj, d), { recursive: true }); }
  writeFileSync(join(tpl, '.harness', 'HARNESS.md'), '# core v2\n'); writeFileSync(join(tpl, 'AGENTS.md'), '# AGENTS — {{PROJECT_NAME}}\n'); writeFileSync(join(tpl, 'harness.yaml'), 'harness: 0.2.0\n');
  writeFileSync(join(tpl, '.claude', 'hooks', 'g.mjs'), 'v2'); writeFileSync(join(tpl, '.harness', 'scripts', 'x.mjs'), 'v2');
  writeFileSync(join(proj, '.harness', 'HARNESS.md'), '# core v1\n'); writeFileSync(join(proj, 'AGENTS.md'), '# AGENTS — old\n'); writeFileSync(join(proj, 'harness.yaml'), 'harness: 0.1.0\nproject: "p1"\ntier: S\n');
  writeFileSync(join(proj, 'rules-keep.md'), 'mine'); writeFileSync(join(proj, '.harness', 'scripts', 'stale.mjs'), 'old');
  const fails = [];
  try {
    const r = sync(proj, tpl);
    if (!/core v2/.test(readFileSync(join(proj, '.harness', 'HARNESS.md'), 'utf8'))) fails.push('코어 미복사');
    if (!/AGENTS — p1/.test(readFileSync(join(proj, 'AGENTS.md'), 'utf8'))) fails.push('치환 누락');
    if (!/v2/.test(readFileSync(join(proj, '.harness', 'scripts', 'x.mjs'), 'utf8'))) fails.push('스크립트 미복사');
    if (existsSync(join(proj, '.harness', 'scripts', 'stale.mjs'))) fails.push('낡은 코어 파일 잔존');
    if (!existsSync(join(proj, 'rules-keep.md'))) fails.push('프로젝트 파일 손상');
    const m = JSON.parse(readFileSync(join(proj, '.harness', 'init-manifest.json'), 'utf8'));
    if (m.coreVersion !== '0.2.0' || !m.core['.harness/HARNESS.md'] || !r.changed.length) fails.push('manifest 미갱신');
    if (JSON.stringify(hashCore(proj)) !== JSON.stringify(m.core)) fails.push('해시 불일치');
    // 티어 L 오버레이 — templates 통째 교체 뒤에도 FDR-full이 남는다 · dry-run이 오버레이를 셈
    mkdirSync(join(tpl, '.harness', 'tiers', 'L', '.harness', 'templates', 'FDR-full'), { recursive: true }); writeFileSync(join(tpl, '.harness', 'tiers', 'L', '.harness', 'templates', 'FDR-full', '01-spec.md'), 'full');
    // 먼저 S로 동기화 직후 dry-run = 변경 0 (오버레이 추가 전 상태)
    if (sync(proj, tpl, { dryRun: true }).changed.length) fails.push('동기화 직후 dry-run이 변경을 보고');
    writeFileSync(join(proj, 'harness.yaml'), 'harness: 0.1.0\nproject: "p1"\ntier: L\n'); sync(proj, tpl);
    if (!existsSync(join(proj, '.harness', 'templates', 'FDR-full', '01-spec.md'))) fails.push('L 오버레이 유실');
    if (sync(proj, tpl, { dryRun: true }).changed.length) fails.push('L dry-run이 오버레이를 변경으로 봄');
    // 새 버전에서 코어가 된 파일 — 템플릿의 core-files.mjs가 목록을 늘리면 한 번의 동기화로 내려와야 한다(받는 쪽 옛 목록이 아니라)
    writeFileSync(join(tpl, '.harness', 'scripts', 'lib', 'core-files.mjs'), "export const CORE_PATHS = [\n  '.harness/HARNESS.md', '.harness/NEWCORE', // 주석 'x'\n  '.harness/scripts', '.claude/hooks', 'AGENTS.md',\n];\n");
    writeFileSync(join(tpl, '.harness', 'NEWCORE'), 'new');
    sync(proj, tpl);
    if (!existsSync(join(proj, '.harness', 'NEWCORE'))) fails.push('새 코어 파일이 한 번에 안 내려옴');
    if (!JSON.parse(readFileSync(join(proj, '.harness', 'init-manifest.json'), 'utf8')).core['.harness/NEWCORE']) fails.push('새 코어 파일이 manifest에 없음');
    if (corePathsOf(tpl).includes('x')) fails.push('주석 안 문자열을 경로로 읽음');
    // O55 — 옛 출처는 거부(--allow-older만) · 버전 비교
    writeFileSync(join(tpl, 'harness.yaml'), 'harness: 0.1.9\n'); const keep = readFileSync(join(proj, '.harness', 'HARNESS.md'), 'utf8');
    let old = ''; try { sync(proj, tpl); } catch (e) { old = e.message; }
    if (!/옛판/.test(old) || readFileSync(join(proj, '.harness', 'HARNESS.md'), 'utf8') !== keep) fails.push('옛 출처로 덮음');
    try { sync(proj, tpl, { allowOlder: true }); } catch (e) { fails.push('--allow-older도 거부: ' + e.message); }
    for (const [a, b, w] of [['0.4.19', '0.4.20', -1], ['v0.5.0', '0.4.99', 1], ['0.4.2', '0.4.10', -1], ['1.0', '1.0.0', 0]]) if (cmpVersion(a, b) !== w) fails.push(`cmpVersion ${a} ${b}`);
    // O55 — --help · 모르는 인자는 내려받지 않는다(CLI 자식 프로세스)
    const cli = (args) => runResult(process.execPath, [fileURLToPath(import.meta.url), ...args], { cwd: proj, env: { HARNESS_SYNC_DRY_PARSE: '1' } });   // 인자 배열(lint ㉔)
    for (const a of [['--help'], ['-h']]) { const r = cli(a); if (r.status !== 0 || !/사용:/.test(r.stdout) || /출처 /.test(r.stdout)) fails.push(`${a[0]}가 사용법만 내지 않음`); }
    for (const a of [['--form', 'x'], ['--dryrun'], ['extra']]) { const r = cli(a); if (r.status !== 2 || !/모르는 인자/.test(r.stderr)) fails.push(`모르는 인자 ${a[0]}를 받음`); }
    { const r = cli(['--from']); if (r.status !== 2) fails.push('--from 값 없음을 받음'); }
  } catch (e) { fails.push('예외: ' + e.message); }
  rmSync(tmp, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (복사·치환·낡은 파일 제거·프로젝트 파일 보존·manifest · 티어 L 오버레이 보존·dry-run · 새 코어 경로 한 번에 · 옛 출처 거부(--allow-older) · --help · 모르는 인자 거부)');
  process.exit(fails.length ? 1 : 0);
}

const USAGE = '사용: node .harness/scripts/sync-core.mjs [--from <경로 | 주소@태그 | owner/repo@태그>] [--dry-run] [--allow-older]\n--from이 없으면 harness.yaml upstream.repo / upstream.ref 를 쓴다. 지금 코어보다 옛 출처는 거부한다(--allow-older로만).';
// 인자 — 아는 것만(O55: --help가 실행으로 처리돼 옛 태그로 덮을 뻔했다)
const argv = process.argv.slice(2); const opt = { from: null, dryRun: false, allowOlder: false };
if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); process.exit(0); }
for (let k = 0; k < argv.length; k++) {
  const a = argv[k];
  if (a === '--from') { const v = argv[++k]; if (!v || v.startsWith('-')) { console.error('--from 값이 없다\n' + USAGE); process.exit(2); } opt.from = v; }
  else if (a.startsWith('--from=')) opt.from = a.slice(7);
  else if (a === '--dry-run') opt.dryRun = true;
  else if (a === '--allow-older') opt.allowOlder = true;
  else { console.error(`모르는 인자: ${a}\n${USAGE}`); process.exit(2); }
}
if (process.env.HARNESS_SYNC_DRY_PARSE) { console.log('인자 OK'); process.exit(0); }   // self-test — 인자 해석까지만
const ROOT = join(HERE, '..', '..');
const up = readUpstream(ROOT);
const spec = opt.from ?? (up.repo ? `${up.repo}${up.ref ? '@' + up.ref : ''}` : '');
if (!spec) { console.error(USAGE + '\n— harness.yaml upstream.repo / upstream.ref 가 둘 다 비어 있다'); process.exit(2); }
let src;
try { src = fetchSource(spec, { cwd: ROOT }); } catch (e) { console.error(e.message); process.exit(1); }
try {
  const r = sync(ROOT, src.dir, { dryRun: opt.dryRun, source: src, allowOlder: opt.allowOlder });
  console.log(`${opt.dryRun ? '[dry-run] ' : ''}출처 ${src.label}${src.sha ? ` (${src.sha.slice(0, 7)})` : ''} · 코어 ${r.changed.length}개 파일 갱신${r.changed.length ? ':\n  ' + r.changed.join('\n  ') : ''}`);
} catch (e) { console.error(e.message); process.exit(1); } finally { src.cleanup(); }
