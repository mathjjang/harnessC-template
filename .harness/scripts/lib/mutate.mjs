// mutate.mjs — 변이 시험은 사본에서(HARNESS.md §6). 원본 작업 폴더를 건드리지 않고, 변이마다 OS 임시 폴더에 새 사본을 만들어
// 글을 바꾼 뒤 시험 명령을 돌린다. 시험이 실패(종료 코드 ≠ 0)하면 「잡음」.
// 왜: 변이(검사를 뺀 판)는 실제 명령을 돌릴 수 있다 — 셸 거부를 뺀 판이 원본 worktree에 표식 폴더를 남겼고, 시험이 저장소를 만들거나
// origin에 push할 수도 있다(실증 #32 pwn9). 그래서 사본은 OS 임시 폴더 · 원본 밖 · .git 새로(원격 없음) · 심볼릭 링크 · 접합점은 따라가지 않는다.
// 변이 도우미(applyMutation)는 사본 표지가 있고 원본 밖 · 임시 폴더 안 · 원격 없는 폴더에서만 글을 바꾼다 — 원본 경로면 던진다.
//
// 사용: node .harness/scripts/lib/mutate.mjs <변이 정의.json> [--root <저장소>] [--json]
//   정의: [{ "label": "…", "file": "저장소 상대 경로", "from": "바꿀 글(정확히 한 번)", "to": "새 글", "cmd": ["시험 스크립트(상대)", "--self-test"] }]
//   cmd는 node로 돌린다(사본이 cwd · timeoutMs 기본 300000). 결과: 잡음 · 못 잡음 · 글 없음 · 모호(여러 번) · 시간 초과 — 하나라도 「잡음」이 아니면 종료 코드 1.
// 자기 검사: node .harness/scripts/lib/mutate.mjs --self-test
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { git, runResult } from './run.mjs';

const MARK = '.harness-mutation-copy';
const SKIP = /^(\.git|node_modules|\.worktrees|\.scratch)$/;
const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
const norm = (p) => real(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const inside = (child, parent) => { const c = norm(child), p = norm(parent); return c === p || c.startsWith(p + '/'); };
const GITC = ['-c', 'user.name=mutation', '-c', 'user.email=mutation@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];

/** 원본을 OS 임시 폴더에 복사(.git · node_modules · .worktrees · .scratch 제외 · 링크는 따라가지 않고 뺀다) → git init(원격 없음) · 커밋 1. 사본 경로 */
export function makeCopy(root) {
  const dir = mkdtempSync(join(tmpdir(), 'mutation-'));
  if (inside(dir, root)) { rmSync(dir, { recursive: true, force: true }); throw new Error(`변이 사본이 원본 안에 생긴다(${dir}) — OS 임시 폴더(TMP)를 원본 밖으로`); }
  const skipped = [];
  cpSync(root, dir, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (p) => {
    const rel = relative(root, p); if (!rel) return true;
    if (rel.split(sep).some((s) => SKIP.test(s))) return false;
    if (lstatSync(p).isSymbolicLink()) { skipped.push(rel.split(sep).join('/')); return false; }   // 접합점 · 심볼릭 링크 — 원본으로 이어질 수 있다
    return true;
  } });
  writeFileSync(join(dir, MARK), JSON.stringify({ from: real(root), skippedLinks: skipped }) + '\n');
  git(dir, ['init', '-q'], { quiet: true }); git(dir, ['add', '-A'], { quiet: true }); git(dir, [...GITC, 'commit', '-q', '-m', 'mutation copy'], { quiet: true });
  return { dir, skippedLinks: skipped };
}

/** 이 폴더가 변이를 해도 되는 사본인가 — 아니면 던진다 */
export function assertMutationCopy(dir, root) {
  if (!existsSync(join(dir, MARK))) throw new Error(`변이 사본 표지(${MARK})가 없다 — 원본에서 변이하지 않는다(${dir})`);
  if (inside(dir, root) || inside(root, dir)) throw new Error(`변이 폴더가 원본과 겹친다(${dir} · ${root})`);
  if (!inside(dir, tmpdir())) throw new Error(`변이 폴더가 OS 임시 폴더 밖이다(${dir})`);
  const remotes = String(git(dir, ['remote'], { quiet: true })).trim(); if (remotes) throw new Error(`변이 사본에 원격이 있다(${remotes}) — push 길을 끊는다`);
}

const safeRel = (f, what) => { const s = String(f); if (!s || isAbsolute(s) || /^[A-Za-z]:/.test(s) || s.split(/[\\/]/).includes('..')) throw new Error(`${what}는 사본 안 상대 경로만(${JSON.stringify(f)})`); return s; };

/** 사본 안 파일의 글을 바꾼다 — 정확히 한 번 나와야 한다. 'ok' · '글 없음' · '모호' */
export function applyMutation(dir, root, m) {
  assertMutationCopy(dir, root);
  const f = join(dir, safeRel(m.file, 'file')); if (!inside(f, dir)) throw new Error(`file이 사본 밖이다(${m.file})`);
  const text = readFileSync(f, 'utf8'); const n = text.split(m.from).length - 1;
  if (n === 0) return '글 없음'; if (n > 1) return '모호';
  writeFileSync(f, text.replace(m.from, () => m.to)); return 'ok';
}

/** 변이 하나 — 새 사본 · 바꿈 · 시험 · 사본 지움 */
export function runMutation(root, m) {
  if (!Array.isArray(m.cmd) || !m.cmd.length) throw new Error(`cmd는 node 인자 배열(${m.label})`);
  for (const a of m.cmd) if ((isAbsolute(a) || /^[A-Za-z]:/.test(a)) && inside(a, root)) throw new Error(`cmd가 원본 경로를 가리킨다(${a}) — 사본 상대 경로로`);
  safeRel(m.cmd[0], 'cmd[0]');
  const { dir } = makeCopy(root);
  try {
    const a = applyMutation(dir, root, m); if (a !== 'ok') return a;
    const env = { ...process.env, HARNESS_MUTATION_COPY: '1', HARNESS_NO_FETCH: '1' };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
    const r = runResult(process.execPath, m.cmd, { cwd: dir, env, quiet: true, timeout: m.timeoutMs ?? 300000 });   // 변이가 시험을 멈추게 할 수 있다(실증: fd:: 거부를 뺀 판이 git fetch fd::3에서 멈춤)
    if (r.error && /ETIMEDOUT/.test(String(r.error.code || r.error.message))) return '시간 초과';
    return r.status === 0 ? '못 잡음' : '잡음';
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function runMutations(root, defs) { return defs.map((m) => ({ label: m.label, result: runMutation(root, m) })); }

const isMain = process.argv[1] && /(^|[\\/])mutate\.mjs$/i.test(process.argv[1]);
if (isMain && !process.argv.includes('--self-test')) {
  const args = process.argv.slice(2); const ri = args.indexOf('--root'); const root = ri >= 0 ? resolve(args[ri + 1]) : process.cwd();
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--root');
  if (!file) { console.error('사용: node .harness/scripts/lib/mutate.mjs <변이 정의.json> [--root <저장소>] [--json]'); process.exit(2); }
  const res = runMutations(root, JSON.parse(readFileSync(file, 'utf8')));
  if (args.includes('--json')) console.log(JSON.stringify(res, null, 2)); else for (const r of res) console.log(`${r.result}  ${r.label}`);
  const bad = res.filter((r) => r.result !== '잡음'); if (!args.includes('--json')) console.log(bad.length ? `변이 ${res.length} 중 ${bad.length} 못 잡음/무효` : `변이 ${res.length} 모두 잡음(사본에서)`);
  process.exit(bad.length ? 1 : 0);
}

if (isMain && process.argv.includes('--self-test')) {
  const fails = []; const orig = mkdtempSync(join(tmpdir(), 'mutation-orig-'));
  const throwsWith = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(String(e.message)); } };
  try {
    writeFileSync(join(orig, 'lib.mjs'), 'export const check = (x) => x > 0;\n');
    // 시험: check가 음수를 거부해야 · 원본 표식(사본이 원본에 쓰면 드러난다)
    writeFileSync(join(orig, 't.mjs'), "import { check } from './lib.mjs'; import { writeFileSync } from 'node:fs'; writeFileSync('ran.txt', '1'); process.exit(check(-1) ? 1 : 0);\n");
    git(orig, ['init', '-q'], { quiet: true }); git(orig, ['remote', 'add', 'origin', 'https://example.invalid/x.git'], { quiet: true });
    let linked = false; try { const { symlinkSync, mkdirSync } = await import('node:fs'); mkdirSync(join(orig, 'outside-target')); symlinkSync(join(orig, 'outside-target'), join(orig, 'link'), 'junction'); linked = true; } catch { /* 링크를 못 만드는 환경 */ }
    const before = readFileSync(join(orig, 'lib.mjs'), 'utf8');
    const res = runMutations(orig, [
      { label: '검사 뺌', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: ['t.mjs'] },
      { label: '아무 영향 없음', file: 'lib.mjs', from: 'export const', to: 'export  const', cmd: ['t.mjs'] },
      { label: '글 없음', file: 'lib.mjs', from: 'NOPE', to: 'x', cmd: ['t.mjs'] },
      { label: '멈춤', file: 'lib.mjs', from: 'export const check', to: 'await new Promise(() => setInterval(() => {}, 1000)); export const check', cmd: ['t.mjs'], timeoutMs: 3000 },
    ]).map((r) => r.result).join(',');
    if (res !== '잡음,못 잡음,글 없음,시간 초과') fails.push('결과 ' + res);
    if (readFileSync(join(orig, 'lib.mjs'), 'utf8') !== before) fails.push('원본 파일이 바뀜');
    if (existsSync(join(orig, 'ran.txt'))) fails.push('시험이 원본에서 돎');
    // 사본 성질
    const { dir, skippedLinks } = makeCopy(orig);
    try {
      if (String(git(dir, ['remote'], { quiet: true })).trim()) fails.push('사본에 원격이 남음');
      if (linked && (existsSync(join(dir, 'link')) || !skippedLinks.includes('link'))) fails.push('접합점을 복사함');
      writeFileSync(join(dir, 'twice.txt'), 'a a'); if (applyMutation(dir, orig, { file: 'twice.txt', from: 'a', to: 'b' }) !== '모호') fails.push('여러 번 나온 글을 바꿈');
      if (!throwsWith(() => applyMutation(dir, orig, { file: '../x', from: 'a', to: 'b' }), /상대 경로만/)) fails.push('사본 밖 file을 받음');
      git(dir, ['remote', 'add', 'origin', 'https://example.invalid/y.git'], { quiet: true });
      if (!throwsWith(() => assertMutationCopy(dir, orig), /원격이 있다/)) fails.push('원격 있는 사본을 받음');
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // 원본 경로 거부
    if (!throwsWith(() => applyMutation(orig, orig, { file: 'lib.mjs', from: 'x > 0', to: 'true' }), /표지/)) fails.push('원본에서 변이함(표지 없음)');
    writeFileSync(join(orig, MARK), '{}');
    if (!throwsWith(() => applyMutation(orig, orig, { file: 'lib.mjs', from: 'x > 0', to: 'true' }), /겹친다/)) fails.push('표지를 심은 원본에서 변이함');
    rmSync(join(orig, MARK));
    if (readFileSync(join(orig, 'lib.mjs'), 'utf8') !== before) fails.push('원본 파일이 바뀜(거부 시험)');
    if (!throwsWith(() => runMutation(orig, { label: 'x', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: [join(orig, 't.mjs')] }), /원본 경로/)) fails.push('원본을 가리키는 cmd를 받음');
    if (!throwsWith(() => runMutation(orig, { label: 'x', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: ['../t.mjs'] }), /상대 경로만/)) fails.push('사본 밖 cmd를 받음');
  } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
  rmSync(orig, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (사본에서 잡음 · 못 잡음 · 글 없음 · 모호 · 시간 초과 · 원본 불변 · 원본에서 시험 안 돎 · 원격 없음 · 접합점 안 따라감 · 원본 경로 거부(표지 없음 · 겹침 · cmd) · 사본 밖 file/cmd 거부)');
  process.exit(fails.length ? 1 : 0);
}
