#!/usr/bin/env node
// init.mjs — 하네스C 템플릿을 새 프로젝트에 적용한다 (결정론 복사 · {{VAR}} 치환 · 코어 해시 매니페스트).
//
// 사용:  node init.mjs --interactive [--prune] [--remote]                질문으로 정한다(권장) — 사람이 터미널에서
//        node init.mjs --answers <answers.json> [--prune] [--remote]     질문으로 정한다 — 에이전트가 자기 런타임의 질문 도구로 물은 답을 파일로
//        node init.mjs --name <프로젝트명> [--tier S|M|L] [--dry-run] [--prune]   티어를 직접(질문 없이)
//        node init.mjs --self-test
//        질문 모드는 답에서 티어를 판정해 적용한 뒤 .harness/scripts/setup.mjs가 harness.yaml 근거 주석·setup 블록·첫 ADR(project-setup)·후속 동작을 맡는다
// 동작:  ① .harness/tiers/<T>/ 오버레이를 루트에 복사(오버레이는 덮어쓴다 — 저작된 변형이므로)
//        ② 루트 텍스트 파일의 {{PROJECT_NAME}} {{DATE}} {{TIER}} 치환 (템플릿 원본인 .harness/templates/·tiers/는 제외)
//        ③ harness.yaml의 tier·project 갱신
//        ④ .harness/init-manifest.json 에 코어 파일(lib/core-files.mjs CORE_PATHS)의 sha256 기록 — lint ⑫가 "프로젝트에서 코어를 고쳤는지" 검사한다
//        ⑤ --prune 이면 템플릿 전용(.harness/tiers/, init.mjs, README-tier.md, docs/methodology/)을 제거
// 템플릿에는 모든 프로젝트에서 동일하게 동작하는 것만 있다. 도메인 규칙은 프로젝트의 rules/domain/에 직접 쓴다(예시: docs/methodology/domain-rules/).
// 원칙:  의존성 0 · 루트 밖 쓰기 금지 · 비파괴(오버레이 외 기존 파일 보존) · 같은 입력 → 같은 출력.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { localDate } from './.harness/scripts/lib/dates.mjs';   // 날짜는 로컬로 한 곳에서(실증 O53)
import { node as runNode } from './.harness/scripts/lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hashCore } from './.harness/scripts/lib/core-files.mjs';
import { DOCS_DIRS } from './.harness/scripts/lib/records.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const TEXT_EXT = /\.(md|yaml|yml|json|mjs|js|ts|txt|html|css)$/i;
const SKIP_REL = new Set(['.git', 'node_modules', '.scratch', '.harness/tiers', '.harness/templates', '.harness/scripts', '.harness/runbooks', '.claude', '.agents', '.gemini']); // 루트 기준 — 템플릿 원본·스크립트의 {{…}}는 치환하지 않는다 (sync-core와 같은 범위)

function parseArgs(argv) {
  const a = { tier: 'M', name: null, dryRun: false, prune: false, selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--name') a.name = argv[++i];
    else if (k === '--tier') a.tier = String(argv[++i] || '').toUpperCase();
    else if (k === '--dry-run') a.dryRun = true;
    else if (k === '--prune') a.prune = true;
    else if (k === '--self-test') a.selfTest = true;
    else if (k === '--interactive') a.interactive = true;
    else if (k === '--answers') a.answers = argv[++i];
    else if (k === '--remote') a.remote = true;
    else if (k === '--no-actions') a.noActions = true;
    else if (k === '--agent') a.agent = argv[++i];
    else if (k === '--json') a.json = true;
    else if (k === '--owner') a.owner = argv[++i];
  }
  return a;
}

const walk = (dir, out = [], base = dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_REL.has(relative(base, p).split(sep).join('/')) && !(p !== base && existsSync(join(p, '.git')))) walk(p, out, base); }   // 자기 .git을 가진 중첩 체크아웃(다른 저장소)은 건드리지 않는다
    else out.push(p);
  }
  return out;
};
const inside = (root, p) => { const r = relative(root, p); return r && !r.startsWith('..') && !r.includes(`..${sep}`); };

function copyTree(src, dst, log) {
  if (!existsSync(src)) return;
  for (const f of walk(src, [], src)) {
    const rel = relative(src, f);
    const target = join(dst, rel);
    if (!inside(dst, target)) throw new Error(`경로 탈출 차단: ${rel}`);
    mkdirSync(dirname(target), { recursive: true });
    const existed = existsSync(target);
    cpSync(f, target);
    log.push({ path: rel.replaceAll(sep, '/'), status: existed ? 'overlay' : 'create' });
  }
}
function substituteAll(root, vars, log) {
  for (const f of walk(root, [], root)) {
    if (!TEXT_EXT.test(f)) continue;
    const before = readFileSync(f, 'utf8');
    const after = before.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
    if (after !== before) { writeFileSync(f, after); log.push({ path: relative(root, f).replaceAll(sep, '/'), status: 'substitute' }); }
  }
}
function updateHarnessYaml(root, { name, tier }) {
  const p = join(root, 'harness.yaml');
  writeFileSync(p, readFileSync(p, 'utf8').replace(/^project:.*$/m, `project: "${name}"`).replace(/^tier:.*$/m, `tier: ${tier}`));
}

/** --answers … --json 기계 출력 모양(계약 harnessc.init/1) */
export function initJson(answers, d, r, s, lint) {
  return { schema: 'harnessc.init/1', name: answers.name, tier: d.tier, profile: d.profile, merge: d.merge, reviews: d.reviews, gateMode: d.gate_mode, alwaysOnKb: d.always_on_kb,
    coreFiles: Object.keys(r.manifest.core).length, files: r.log.map((l) => ({ path: l.path, status: l.status })), adr: s.adr.id,
    warnings: [...d.warnings], actions: d.actions.map((x) => ({ kind: x.kind, why: x.why, cmd: x.cmd, done: x.done || null, remote: Boolean(x.remote) })), lint };
}

/** 지우기 — Windows에서 백신 · 색인기가 잠깐 잡은 파일(EPERM · EBUSY)은 잠시 뒤 다시(O70 — 새 빈 폴더 /init 12회 중 1회 EPERM). 오래 잡혀 있으면 원문 오류 그대로 */
export function rmRetry(p, { recursive = false, maxRetries = 10, retryDelay = 100 } = {}) {
  // Node 24의 rmSync(C++ 구현)는 maxRetries를 주어도 EPERM을 다시 하지 않는다(실측) — 직접 다시 한다. 기다림은 retryDelay씩 늘린다(합계 기본 5.5초)
  for (let i = 1; ; i++) {
    try { rmSync(p, { recursive, force: true }); return; }
    catch (e) { if (!['EPERM', 'EBUSY', 'ENOTEMPTY', 'EMFILE', 'ENFILE'].includes(e.code) || i > maxRetries) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, i * retryDelay); }
  }
}
export function run(opts, root = ROOT) {
  if (!['S', 'M', 'L'].includes(opts.tier)) throw new Error(`tier는 S|M|L: ${opts.tier}`);
  const log = [];
  // O71 — 같은 티어 · 이름으로 다시 돌리면(「다시 시도」 · 중간 실패 뒤) 처음 적용의 날짜 · 기록을 그대로 둔다 — 끝 상태가 한 번 성공과 같게
  const mp = join(root, '.harness', 'init-manifest.json');
  let prior = null; try { prior = existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : null; } catch { prior = null; }
  const again = !!prior && prior.tier === opts.tier && prior.project === opts.name;
  const date = again && prior.date ? prior.date : localDate();
  const vars = { PROJECT_NAME: opts.name, DATE: date, TIER: opts.tier };
  const tierDir = join(root, '.harness', 'tiers', opts.tier);
  if (opts.dryRun) return { dryRun: true, vars, plan: existsSync(tierDir) ? walk(tierDir, [], tierDir).map((f) => `overlay ${relative(tierDir, f)}`) : [] };
  copyTree(tierDir, root, log);
  substituteAll(root, vars, log);
  updateHarnessYaml(root, opts);
  const yamlScalar = (t, k) => ((t.match(new RegExp(`^\\s*${k}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
  const manifest = { schema: 'harnessC.init-manifest', version: 2, generatedBy: 'init.mjs (deterministic copy)', date, tier: opts.tier, project: opts.name, coreVersion: yamlScalar(readFileSync(join(root, 'harness.yaml'), 'utf8'), 'harness'), core: hashCore(root), log: again && Array.isArray(prior.log) ? prior.log : log.map((l) => `${l.status} ${l.path}`) };
  writeFileSync(mp, JSON.stringify(manifest, null, 2) + '\n');
  if (opts.prune) {
    rmRetry(join(root, '.harness', 'tiers'), { recursive: true });
    if (opts.failAfterTiers) throw Object.assign(new Error('EPERM: 시험 — tiers를 지운 뒤 멈춤'), { code: 'EPERM' });   // self-test 전용 — 중간 실패 뒤 다시 돌리기
    rmRetry(join(root, 'init.mjs'));
    rmRetry(join(root, 'README-tier.md'));
    rmRetry(join(root, 'LICENSE'));   // 루트 LICENSE는 템플릿 저장소의 것 — 프로젝트는 자기 라이선스를 고른다. 코어의 MIT 고지는 .harness/LICENSE에 남는다(sync-core가 유지)
    rmRetry(join(root, 'docs', 'methodology'), { recursive: true });
  }
  return { dryRun: false, vars, log, manifest };
}

async function selfTest() {
  const { execSync } = await import('./.harness/scripts/lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const tmp = join(ROOT, '.init-selftest');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp);
  for (const name of readdirSync(ROOT)) if (!['.git', 'node_modules', '.init-selftest', '.scratch', 'mockup-template'].includes(name)) cpSync(join(ROOT, name), join(tmp, name), { recursive: true });   // mockup-template: 중첩 체크아웃(별도 저장소 · gitignore)
  const fails = [];
  try {
    const r = run({ name: 'selftest-proj', tier: 'S', dryRun: false, prune: true }, tmp);
    const y = readFileSync(join(tmp, 'harness.yaml'), 'utf8');
    if (!/^tier: S$/m.test(y) || !/^project: "selftest-proj"$/m.test(y)) fails.push('harness.yaml 미갱신');
    if (/\{\{PROJECT_NAME\}\}/.test(readFileSync(join(tmp, 'CLAUDE.md'), 'utf8'))) fails.push('치환 누락');
    const tplReadme = join(tmp, '.harness', 'templates', 'collab-skeleton', 'README.md');
    if (!existsSync(tplReadme) || !/\{\{PROJECT_NAME\}\}/.test(readFileSync(tplReadme, 'utf8'))) fails.push('템플릿 원본이 치환됨');
    if (Object.keys(r.manifest.core).length < 10 || Object.values(r.manifest.core).some((h) => h.length !== 64)) fails.push('core 해시 없음');
    if (existsSync(join(tmp, '.harness', 'tiers')) || existsSync(join(tmp, 'init.mjs')) || existsSync(join(tmp, 'docs', 'methodology'))) fails.push('prune 미동작');
    if (existsSync(join(tmp, 'LICENSE')) || !existsSync(join(tmp, '.harness', 'LICENSE'))) fails.push('prune: 루트 LICENSE는 지우고 .harness/LICENSE는 남겨야');
    const docsTop = readdirSync(join(tmp, 'docs')).filter((n) => !n.includes('.')).sort().join(',');
    if (docsTop !== [...DOCS_DIRS].sort().join(',')) fails.push(`docs/ 폴더 고정 위반: ${docsTop}`);
    try { run({ name: 'x', tier: 'Q', dryRun: true }, tmp); fails.push('잘못된 tier 통과'); } catch { /* 기대: 거부 */ }
    // 질문 모드 — 답 파일로 init: 답에서 티어 판정(동시 3 → M · pr) · 근거 주석 · 첫 ADR · prune
    const tmp2 = join(ROOT, '.init-selftest-q'); rmSync(tmp2, { recursive: true, force: true }); mkdirSync(tmp2);
    for (const name of readdirSync(ROOT)) if (!['.git', 'node_modules', '.init-selftest', '.init-selftest-q', '.scratch', 'mockup-template'].includes(name)) cpSync(join(ROOT, name), join(tmp2, name), { recursive: true });
    writeFileSync(join(tmp2, '.scratch-answers.json'), JSON.stringify({ name: 'qa-proj', concurrent: 3, ui: 'none', duration_months: 4 }));
    try {
      const { execSync } = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'lib', 'selftest-shell.mjs')).href); const { checkShape } = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'lib', 'json-contract.mjs')).href);
      const out = execSync(`"${process.execPath}" init.mjs --answers .scratch-answers.json --prune --no-actions --agent init-selftest --owner st --json`, { cwd: tmp2, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });   // shell-ok: self-test 임시 저장소 · 고정 값
      let j = null; try { j = JSON.parse(out.trim()); } catch { fails.push('--json 출력이 JSON 한 줄이 아님'); }
      if (j) { const e = checkShape(j, 'harnessc.init/1'); if (e.length || j.name !== 'qa-proj' || j.tier !== 'M' || j.merge !== 'pr' || !/^ADR-\d{6}-project-setup$/.test(j.adr) || !j.files.length || j.lint.ok !== true) fails.push('--json 계약 harnessc.init/1: ' + e.join(' · ') + ' ' + JSON.stringify({ name: j.name, tier: j.tier, merge: j.merge, adr: j.adr, files: j.files.length, lint: j.lint.ok })); }
      const y = readFileSync(join(tmp2, 'harness.yaml'), 'utf8');
      if (!/^tier: M\s+# 근거:/m.test(y) || !/^  merge: pr\s+# 근거: Q2/m.test(y) || !/^project: "qa-proj"$/m.test(y)) fails.push('질문 모드 harness.yaml');
      if (!readdirSync(join(tmp2, 'docs', 'decisions')).some((f) => /^ADR-\d{6}-project-setup\.md$/.test(f))) fails.push('질문 모드 ADR');
      if (existsSync(join(tmp2, 'init.mjs'))) fails.push('질문 모드 prune');
    } catch (e) { fails.push('질문 모드 실행: ' + e.message.split('\n')[0]); }
    rmSync(tmp2, { recursive: true, force: true });
  } catch (e) { fails.push(`예외: ${e.message}`); }
  rmSync(tmp, { recursive: true, force: true });
  // O71 — 같은 답으로 두 번 → 파일 차이 0(ADR 하나) · 중간 실패(EPERM 흉내 — tiers를 지운 뒤 멈춤) 뒤 다시 → 끝 상태가 한 번 성공과 같음
  try {
    const { execFileSync } = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'lib', 'selftest-shell.mjs')).href);
    const { createHash } = await import('node:crypto');
    const S = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'setup.mjs')).href);
    const fresh = (nm, ans) => { const d = join(ROOT, nm); rmSync(d, { recursive: true, force: true }); mkdirSync(d); for (const name of readdirSync(ROOT)) if (!['.git', 'node_modules', '.scratch', 'mockup-template'].includes(name) && !name.startsWith('.init-selftest')) cpSync(join(ROOT, name), join(d, name), { recursive: true }); writeFileSync(join(d, '.scratch-answers.json'), JSON.stringify(ans)); return d; };
    const initIn = (d, args) => { try { execFileSync(process.execPath, ['init.mjs', '--answers', '.scratch-answers.json', '--no-actions', '--agent', 'init-selftest', '--owner', 'st', ...args], { cwd: d, stdio: 'ignore' }); return true; } catch { return false; } };
    const snap = (d) => { const m = new Map(); for (const f of walk(d, [], d)) m.set(relative(d, f).replaceAll(sep, '/'), createHash('sha1').update(readFileSync(f)).digest('hex')); return m; };
    const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
    // 티어마다(#52 리뷰 P1 — 티어 S · L은 tiers/<티어>/harness.yaml이 setup 블록을 덮는다 · M은 안 덮어 M만 보면 놓친다)
    const sets = { S: { name: 'qa-proj', concurrent: 1, ui: 'none', duration_months: 2 }, M: { name: 'qa-proj', concurrent: 3, ui: 'none', duration_months: 4 }, L: { name: 'qa-proj', concurrent: 1, ui: 'none', duration_months: 2, scale: 'large' } };
    for (const [want, ans] of Object.entries(sets)) {
      const tier = S.derive(S.normalize(ans).answers).tier; if (tier !== want) { fails.push(`O71 시험 준비: ${want} 답이 티어 ${tier}`); continue; }
      const t3 = fresh(`.init-selftest-o71a-${want}`, ans);
      if (!initIn(t3, [])) fails.push(`O71 ${want} 첫 init 실패`);
      const s1 = snap(t3);
      if (!initIn(t3, [])) fails.push(`O71 ${want} 같은 답 두 번째 init 실패`);
      const d1 = diff(s1, snap(t3)); if (d1.length) fails.push(`O71 ${want} 같은 답 두 번 — 파일 차이 ${d1.length}: ${d1.slice(0, 4).join(', ')}`);
      if (readdirSync(join(t3, 'docs', 'decisions')).filter((f) => /project-setup/.test(f)).length !== 1) fails.push(`O71 ${want} 같은 답 두 번 — 설정 ADR이 하나가 아님`);
      rmSync(t3, { recursive: true, force: true });
      // 중간 실패(EPERM 흉내 — tiers를 지운 뒤 멈춤)는 이 프로세스에서 run()에 인자로 주입한다(제품 경로에 시험용 환경 변수를 두지 않는다 — #52 리뷰 P3)
      const once = fresh(`.init-selftest-o71b-${want}`, ans); if (!initIn(once, ['--prune'])) fails.push(`O71 ${want} 한 번 성공(prune) 실패`);
      const t4 = fresh(`.init-selftest-o71c-${want}`, ans);
      try { run({ name: ans.name, tier, prune: true, dryRun: false, failAfterTiers: true }, t4); fails.push(`O71 ${want} 시험 준비: 중간 실패 흉내가 실패하지 않음`); } catch { /* 기대 — tiers를 지운 뒤 멈춤 */ }
      if (!initIn(t4, ['--prune'])) fails.push(`O71 ${want} 중간 실패 뒤 다시 init 실패`);
      const d2 = diff(snap(once), snap(t4)).filter((k) => k !== '.scratch-answers.json'); if (d2.length) fails.push(`O71 ${want} 중간 실패 뒤 다시 — 한 번 성공과 다름 ${d2.length}: ${d2.slice(0, 4).join(', ')}`);
      rmSync(once, { recursive: true, force: true }); rmSync(t4, { recursive: true, force: true });
    }
    // #52 리뷰 P2 — S 답 → M 답(ADR -2) → 같은 M 답 다시: 근거 주석은 -2 그대로 · ADR 둘 · 파일 차이 0(첫 ADR로 돌아가지 않는다)
    { const t5 = fresh('.init-selftest-o71d', sets.S); const setAns = (ans) => writeFileSync(join(t5, '.scratch-answers.json'), JSON.stringify(ans));
      if (!initIn(t5, [])) fails.push('#52 P2 S 첫 init 실패');
      setAns(sets.M); if (!initIn(t5, [])) fails.push('#52 P2 M으로 바꾼 init 실패');
      const ptr = () => ((readFileSync(join(t5, 'harness.yaml'), 'utf8').match(/^setup:[^\n]*근거 기록 (ADR-\S+)/m) || [])[1] || '');
      const p1 = ptr(); const s5 = snap(t5);
      if (!/-2$/.test(p1)) fails.push(`#52 P2 시험 준비: 답을 바꿨는데 근거 주석이 -2가 아님(${p1})`);
      if (!initIn(t5, [])) fails.push('#52 P2 같은 M 답 다시 init 실패');
      if (ptr() !== p1) fails.push(`#52 P2 같은 답 다시 — 근거 주석이 ${p1}에서 ${ptr()}로 바뀜(직전 ADR 유지 아님)`);
      const d5 = diff(s5, snap(t5)); if (d5.length) fails.push(`#52 P2 같은 답 다시 — 파일 차이 ${d5.length}: ${d5.slice(0, 4).join(', ')}`);
      if (readdirSync(join(t5, 'docs', 'decisions')).filter((f) => /project-setup/.test(f)).length !== 2) fails.push('#52 P2 설정 ADR이 둘이 아님');
      rmSync(t5, { recursive: true, force: true }); }
  } catch (e) { fails.push('O71 시험 예외: ' + e.message.split('\n')[0]); }
  // O70 — 잠깐 잠긴 파일(공유 없이 연 핸들 수백 ms)은 rmRetry가 다시 해서 지우고 · 오래 잠기면 원문 오류(EBUSY · EPERM)로 실패 — Windows만(다른 OS는 열린 파일도 지운다)
  if (process.platform === 'win32') {
    const { spawn } = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'lib', 'selftest-shell.mjs')).href);
    const lockFor = (p, ms) => new Promise((res) => { const c = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${p.replace(/'/g, "''")}','Open','Read','None'); Write-Output L; Start-Sleep -Milliseconds ${ms}; $f.Close()`], { stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.once('data', () => res(c)); c.on('exit', () => res(c)); });
    const d = join(ROOT, '.init-selftest-o70'); rmSync(d, { recursive: true, force: true }); mkdirSync(d);
    try {
      const a = join(d, 'short.txt'); writeFileSync(a, 'x'); const c1 = await lockFor(a, 600);
      try { rmRetry(a); if (existsSync(a)) fails.push('O70 잠깐 잠긴 파일이 남음'); } catch (e) { fails.push('O70 잠깐 잠긴 파일을 재시도로 못 지움: ' + e.code); }
      await new Promise((r) => c1.on('exit', r).exitCode !== null && r());
      const b = join(d, 'long.txt'); writeFileSync(b, 'x'); const c2 = await lockFor(b, 6000);
      try { rmRetry(b, { maxRetries: 2, retryDelay: 50 }); fails.push('O70 오래 잠긴 파일인데 지워졌다고 함(잠금 흉내가 안 됨?)'); } catch (e) { if (!/^(EBUSY|EPERM)$/.test(e.code || '')) fails.push('O70 오래 잠김 — 원문 오류가 아님: ' + (e.code || e.message)); }
      c2.kill(); await new Promise((r) => (c2.exitCode !== null ? r() : c2.on('exit', r)));
    } catch (e) { fails.push('O70 시험 예외: ' + e.message.split('\n')[0]); }
    rmRetry(d, { recursive: true });
  }
  console.log(fails.length ? `self-test FAIL: ${fails.join(' · ')}` : 'self-test OK (적용·치환·템플릿 원본 보존·core 해시·prune·docs 고정·거부 · --json 계약 harnessc.init/1 · 질문 모드(답→티어·근거·ADR) · 같은 답 다시(O71) · 중간 실패 뒤 다시(O71) · 잠깐 잠긴 파일 재시도(O70 · Windows))');
  process.exit(fails.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selfTest) await selfTest();
  else if (opts.interactive || opts.answers) {
    // 질문 모드 — 답 → 티어 판정 → 템플릿 적용 → setup.mjs(설정·근거·ADR·후속 동작)
    const S = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'setup.mjs')).href);
    const raw = opts.answers ? JSON.parse(readFileSync(resolve(opts.answers), 'utf8')) : await S.ask(opts.name ? { name: opts.name } : {});
    const { answers, problems } = S.normalize(raw);
    if (problems.length) { console.error('답이 올바르지 않다:\n- ' + problems.join('\n- ')); process.exit(2); }
    const d = S.derive(answers);
    // O71 — 직전 답(harness.yaml setup 블록)은 템플릿을 적용하기 **전에** 읽는다: 티어 S · L은 tiers/<티어>/harness.yaml이 덮여 setup 블록이 지워지므로,
    //   적용 뒤에 읽으면 같은 답이어도 「처음」으로 보여 설정 ADR이 -2로 하나 더 생겼다(#52 리뷰 P1 — 티어 M은 덮지 않아 시험이 놓침)
    const priorSetup = S.readSetup(ROOT);
    const r = run({ name: answers.name, tier: d.tier, prune: opts.prune, dryRun: false });
    // 담당을 붙여 넘긴다(setup.mjs CLI와 같게) — 없으면 첫 ADR(project-setup)에 담당이 빠져 새 프로젝트 첫 lint ⑤가 실패했다
    const R = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'lib', 'records.mjs')).href);
    const agent = R.withOwner(opts.agent || process.env.HARNESS_AGENT || '(모델 미확인)', R.ownerOf(ROOT, opts.owner));
    const s = await S.setup(ROOT, raw, { agent, remote: opts.remote, actions: !opts.noActions, prior: priorSetup });
    if (opts.json) {   // 기계 출력(계약 harnessc.init/1 — ADR-261201-script-json): 판정 · 만든 파일 · 첫 ADR · 후속 · 적용 뒤 lint 결과
      let lint = { ok: false, violations: ['lint를 돌리지 못함'] };
      try { const { node: runNode } = await import(pathToFileURL(join(ROOT, '.harness', 'scripts', 'lib', 'run.mjs')).href); let out; try { out = runNode(ROOT, [join(ROOT, '.harness', 'scripts', 'lint.mjs'), '--json'], { quiet: true }); } catch (e) { out = String(e.stdout || ''); } const j = JSON.parse(out.trim()); lint = { ok: j.ok, violations: j.violations }; } catch { /* 위 기본값 */ }
      console.log(JSON.stringify(initJson(answers, d, r, s, lint))); process.exit(0);
    }
    console.log(`적용 완료 — ${answers.name} · tier ${d.tier}(FDR ${d.profile}) · merge ${d.merge} · 필수 승인 ${d.reviews} · gate ${d.gate_mode} · 규칙 상한 ${d.always_on_kb}KB · 코어 ${Object.keys(r.manifest.core).length}파일 해시`);
    for (const w of d.warnings) console.log(`주의: ${w}`);
    for (const x of d.actions) console.log(`후속: ${x.why} — ${x.done || (x.remote ? `사람이: ${x.cmd} (또는 --remote)` : x.cmd)}`);
    console.log(`기록: ${s.adr.id} · harness.yaml 「# 근거」·setup 블록 · 조건이 바뀌면 node .harness/scripts/setup.mjs --interactive --reconfigure`);
  }
  else {
    if (!opts.name) { console.error('사용: node init.mjs --interactive [--prune] | --answers <answers.json> [--prune] | --name <프로젝트명> [--tier S|M|L] [--dry-run] [--prune]'); process.exit(2); }
    const r = run(opts);
    if (r.dryRun) { console.log(`[dry-run] tier=${opts.tier}`); for (const l of r.plan) console.log('  ' + l); }
    else { const c = r.log.reduce((m, l) => ((m[l.status] = (m[l.status] || 0) + 1), m), {}); console.log(`적용 완료 tier=${opts.tier} · ${Object.entries(c).map(([k, v]) => `${k} ${v}`).join(' · ')} · 코어 ${Object.keys(r.manifest.core).length}파일 해시 → .harness/init-manifest.json`); }
  }
}
