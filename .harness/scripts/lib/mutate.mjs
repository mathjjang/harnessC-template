// mutate.mjs — 변이 시험은 사본에서(HARNESS.md §6). 원본 작업 폴더를 건드리지 않고, 변이마다 OS 임시 폴더에 새 사본을 만들어
// 글을 바꾼 뒤 시험 명령을 돌린다. 시험이 실패(종료 코드 ≠ 0)하면 「잡음」.
// 왜: 변이(검사를 뺀 판)는 실제 명령을 돌릴 수 있다 — 셸 거부를 뺀 판이 원본 worktree에 표식 폴더를 남겼고, 시험이 저장소를 만들거나
// origin에 push할 수도 있다(실증 #32 pwn9). 그래서 사본은 OS 임시 폴더 · 원본 밖 · .git 새로(원격 없음) · 심볼릭 링크 · 접합점은 따라가지 않는다.
// 변이 도우미(applyMutation)는 사본 표지가 있고 원본 밖 · 임시 폴더 안 · 원격 없는 폴더에서만 글을 바꾼다 — 원본 경로면 던진다.
// 시험 명령의 인자 어디에든 원본 경로가 들어 있으면 거부한다(`--target=<원본>` 꼴 · 대소문자 · 구분자 · ../ · file: URL · 접합점 · 8.3 짧은 이름은 실경로로 비교 — #35 리뷰 P1).
// 사본 실행 때 HOME · USERPROFILE · GIT_CONFIG_GLOBAL은 사본 안 가짜로(전역 설정 · 홈에 쓰지 않게) · 시간 초과면 프로세스 트리 전체를 끈다(run.mjs runTree).
//
// 사용: node .harness/scripts/lib/mutate.mjs <변이 정의.json> [--root <저장소>] [--json]
//   정의: [{ "label": "…", "file": "저장소 상대 경로", "from": "바꿀 글(정확히 한 번)", "to": "새 글", "cmd": ["시험 스크립트(상대)", "--self-test"], "timeoutMs": 300000 }]
//   cmd는 node로 돌린다(사본이 cwd). 결과: 잡음 · 못 잡음 · 글 없음 · 모호(여러 번) · 시간 초과 — 하나라도 「잡음」이 아니면 종료 코드 1.
// 한계: 시험 코드가 원본 경로를 스스로 만들어(예: 환경 변수 · 상수 · 상위 폴더 탐색) 쓰는 것까지는 막지 못한다 — 사본의 cwd · 홈 · git 설정을 바꾸는 데까지.
// 자기 검사: node .harness/scripts/lib/mutate.mjs --self-test
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, runTree } from './run.mjs';

const MARK = '.harness-mutation-copy';
const SKIP = /^(\.git|node_modules|\.worktrees|\.scratch)$/;
const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
/** 없는 경로도 — 있는 조상까지 올라가 실경로(접합점 · 8.3 짧은 이름 · 대소문자를 푼다)에 나머지를 붙인다 */
const realish = (p) => { let cur = resolve(p); const rest = []; while (!existsSync(cur)) { const up = dirname(cur); if (up === cur) break; rest.unshift(basename(cur)); cur = up; } return join(real(cur), ...rest); };
const norm = (p) => realish(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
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
  git(dir, ['init', '-q'], { quiet: true, env: fakeHomeEnv(dir) }); git(dir, ['add', '-A'], { quiet: true, env: fakeHomeEnv(dir) }); git(dir, [...GITC, 'commit', '-q', '-m', 'mutation copy'], { quiet: true, env: fakeHomeEnv(dir) });
  return { dir, skippedLinks: skipped };
}

/** 사본 안 가짜 홈 · 전역 git 설정 — 시험이 사용자 홈 · 전역 설정에 쓰지 않게 */
export function fakeHomeEnv(dir) {
  const home = join(dir, '.mutation-home'); mkdirSync(home, { recursive: true }); const gcfg = join(home, '.gitconfig'); if (!existsSync(gcfg)) writeFileSync(gcfg, '');
  return { HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: gcfg, GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: join(home, '.config'), PWD: dir };
}

/** 이 폴더가 변이를 해도 되는 사본인가 — 아니면 던진다 */
export function assertMutationCopy(dir, root) {
  if (!existsSync(join(dir, MARK))) throw new Error(`변이 사본 표지(${MARK})가 없다 — 원본에서 변이하지 않는다(${dir})`);
  if (inside(dir, root) || inside(root, dir)) throw new Error(`변이 폴더가 원본과 겹친다(${dir} · ${root})`);
  if (!inside(dir, tmpdir())) throw new Error(`변이 폴더가 OS 임시 폴더 밖이다(${dir})`);
  const remotes = String(git(dir, ['remote'], { quiet: true })).trim(); if (remotes) throw new Error(`변이 사본에 원격이 있다(${remotes}) — push 길을 끊는다`);
}

const safeRel = (f, what) => { const s = String(f); if (!s || isAbsolute(s) || /^[A-Za-z]:/.test(s) || s.split(/[\\/]/).includes('..')) throw new Error(`${what}는 사본 안 상대 경로만(${JSON.stringify(f)})`); return s; };

/** 인자 문자열 어디에든 원본 경로가 들어 있는가 — 통째 · `=` `,` `;` 뒤 조각 · 따옴표 · file: URL · 상대 ../ 를 실경로로 풀어 원본 안인지 본다 */
export function argPointsTo(arg, root, cwd) {
  const s = String(arg); const lower = s.replace(/\\/g, '/').toLowerCase();
  for (const r of new Set([norm(root), resolve(root).replace(/\\/g, '/').toLowerCase()])) if (r && lower.includes(r)) return true;
  const parts = new Set([s, ...s.split(/[=,;]/), ...s.split(/(?<=[^A-Za-z]|^):(?![\\/])/)]);
  for (let c of parts) {
    c = c.trim().replace(/^["']+|["']+$/g, ''); if (!c) continue;
    if (/^file:/i.test(c)) { try { c = fileURLToPath(c); } catch { continue; } }
    const abs = isAbsolute(c) || /^[A-Za-z]:[\\/]/.test(c) || /^\\\\/.test(c);
    if (!abs && !/(^|[\\/])\.\.([\\/]|$)/.test(c)) continue;
    if (inside(abs ? c : resolve(cwd, c), root)) return true;
  }
  return false;
}

/** 정의 검사 — 사본을 만들기 전에(원본을 가리키면 던진다) */
export function checkDef(root, m, cwd = join(tmpdir(), 'mutation-pending')) {   // 사본이 생길 자리 기준(../ 상대 경로)
  if (!Array.isArray(m.cmd) || !m.cmd.length) throw new Error(`cmd는 node 인자 배열(${m.label})`);
  safeRel(m.cmd[0], 'cmd[0]'); safeRel(m.file, 'file');
  for (const a of m.cmd) if (argPointsTo(a, root, cwd)) throw new Error(`cmd 인자가 원본 경로를 가리킨다(${a}) — 사본 상대 경로로`);
}

/** 사본 안 파일의 글을 바꾼다 — 정확히 한 번 나와야 한다. 'ok' · '글 없음' · '모호' */
export function applyMutation(dir, root, m) {
  assertMutationCopy(dir, root);
  const f = join(dir, safeRel(m.file, 'file')); if (!inside(f, dir)) throw new Error(`file이 사본 밖이다(${m.file})`);
  const text = readFileSync(f, 'utf8'); const n = text.split(m.from).length - 1;
  if (n === 0) return '글 없음'; if (n > 1) return '모호';
  writeFileSync(f, text.replace(m.from, () => m.to)); return 'ok';
}

/** 변이 하나 — 정의 검사 · 새 사본 · 바꿈 · 시험(가짜 홈 · 시간 제한이면 트리째 끔) · 사본 지움 */
export async function runMutation(root, m) {
  checkDef(root, m);
  const { dir } = makeCopy(root);
  try {
    for (const a of m.cmd) if (argPointsTo(a, root, dir)) throw new Error(`cmd 인자가 원본 경로를 가리킨다(${a})`);   // 사본 기준 상대 경로로도
    const a = applyMutation(dir, root, m); if (a !== 'ok') return a;
    const env = { ...process.env, ...fakeHomeEnv(dir), HARNESS_MUTATION_COPY: '1', HARNESS_NO_FETCH: '1' };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'OLDPWD', 'INIT_CWD']) delete env[k];
    const r = await runTree(process.execPath, m.cmd, { cwd: dir, env, timeout: m.timeoutMs ?? 300000 });   // 변이가 시험을 멈추게 할 수 있다(실증: fd:: 거부를 뺀 판이 git fetch fd::3에서 멈춤)
    if (r.timedOut) return '시간 초과';
    return r.status === 0 ? '못 잡음' : '잡음';
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
}

export async function runMutations(root, defs) { for (const m of defs) checkDef(root, m); const out = []; for (const m of defs) out.push({ label: m.label, result: await runMutation(root, m) }); return out; }

const isMain = process.argv[1] && /(^|[\\/])mutate\.mjs$/i.test(process.argv[1]);
if (isMain && !process.argv.includes('--self-test')) {
  const args = process.argv.slice(2); const ri = args.indexOf('--root'); const root = ri >= 0 ? resolve(args[ri + 1]) : process.cwd();
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--root');
  if (!file) { console.error('사용: node .harness/scripts/lib/mutate.mjs <변이 정의.json> [--root <저장소>] [--json]'); process.exit(2); }
  let res; try { res = await runMutations(root, JSON.parse(readFileSync(file, 'utf8'))); } catch (e) { console.error(e.message); process.exit(2); }
  if (args.includes('--json')) console.log(JSON.stringify(res, null, 2)); else for (const r of res) console.log(`${r.result}  ${r.label}`);
  const bad = res.filter((r) => r.result !== '잡음'); if (!args.includes('--json')) console.log(bad.length ? `변이 ${res.length} 중 ${bad.length} 못 잡음/무효` : `변이 ${res.length} 모두 잡음(사본에서)`);
  process.exit(bad.length ? 1 : 0);
}

if (isMain && process.argv.includes('--self-test')) {
  const fails = []; const orig = mkdtempSync(join(tmpdir(), 'mutation-orig-')); const side = mkdtempSync(join(tmpdir(), 'mutation-side-'));
  const throwsWith = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(String(e.message)); } };
  const rejectsWith = async (p, re) => { try { await p; return false; } catch (e) { return re.test(String(e.message)); } };
  try {
    writeFileSync(join(orig, 'lib.mjs'), 'export const check = (x) => x > 0;\n');
    // 시험: check가 음수를 거부해야 · 원본 표식(사본이 원본에 쓰면 드러난다)
    writeFileSync(join(orig, 't.mjs'), "import { check } from './lib.mjs'; import { writeFileSync } from 'node:fs'; writeFileSync('ran.txt', '1'); process.exit(check(-1) ? 1 : 0);\n");
    // 가짜 홈 확인 — 홈 · 전역 git 설정이 사본 안이면 0
    writeFileSync(join(orig, 'home.mjs'), "import { homedir } from 'node:os'; const c = process.cwd().replace(/\\\\/g, '/').toLowerCase(); const ins = (p) => String(p || '').replace(/\\\\/g, '/').toLowerCase().startsWith(c); process.exit(ins(homedir()) && ins(process.env.GIT_CONFIG_GLOBAL) && ins(process.env.USERPROFILE || homedir()) ? 0 : 1);\n");
    // 트리 — 자식이 손주를 띄우고 멈춤. 손주는 뜨자마자 started 표식(양성 대조 — 시간 제한 전에 손주가 떴는가), 3초 뒤 ran 표식(트리째 꺼지면 안 생긴다)
    const started = join(side, 'grandchild-started.txt').replace(/\\/g, '/'); const marker = join(side, 'grandchild-ran.txt').replace(/\\/g, '/');
    const gc = `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(started)}, '1'); setTimeout(() => fs.writeFileSync(${JSON.stringify(marker)}, '1'), 3000);`;
    writeFileSync(join(orig, 'tree.mjs'), `import * as cp from 'node:child` + `_process'; cp.spawn(process.execPath, ['-e', ${JSON.stringify(gc)}], { stdio: 'ignore', detached: ${process.platform === 'win32'} }); setInterval(() => {}, 1000);\n`);   // Windows: libuv가 자식을 작업 개체에 넣어 부모와 함께 죽인다 — detached로 빼야 트리 끄기(taskkill /T)를 시험한다. POSIX: 같은 프로세스 그룹(그룹 끄기를 시험)
    git(orig, ['init', '-q'], { quiet: true }); git(orig, ['remote', 'add', 'origin', 'https://example.invalid/x.git'], { quiet: true });
    let linked = false; try { const { symlinkSync } = await import('node:fs'); mkdirSync(join(orig, 'outside-target')); symlinkSync(join(orig, 'outside-target'), join(orig, 'link'), 'junction'); linked = true; } catch { /* 링크를 못 만드는 환경 */ }
    const before = readFileSync(join(orig, 'lib.mjs'), 'utf8');
    const res = (await runMutations(orig, [
      { label: '검사 뺌', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: ['t.mjs'] },
      { label: '아무 영향 없음', file: 'lib.mjs', from: 'export const', to: 'export  const', cmd: ['t.mjs'] },
      { label: '글 없음', file: 'lib.mjs', from: 'NOPE', to: 'x', cmd: ['t.mjs'] },
      { label: '멈춤', file: 'lib.mjs', from: 'export const check', to: 'await new Promise(() => setInterval(() => {}, 1000)); export const check', cmd: ['t.mjs'], timeoutMs: 3000 },
      { label: '가짜 홈', file: 'lib.mjs', from: 'export const', to: 'export  const', cmd: ['home.mjs'] },
      { label: '손주 트리', file: 'lib.mjs', from: 'export const', to: 'export  const', cmd: ['tree.mjs'], timeoutMs: 2000 },
    ])).map((r) => r.result).join(',');
    if (res !== '잡음,못 잡음,글 없음,시간 초과,못 잡음,시간 초과') fails.push('결과 ' + res);
    await new Promise((r) => setTimeout(r, 3500));
    if (!existsSync(started)) fails.push('손주가 시간 제한 전에 뜨지 않음(트리 시험이 무의미)');
    if (existsSync(marker)) fails.push('시간 초과 뒤 손주 프로세스가 살아 표식을 씀(트리 안 끔)');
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
    // 원본 경로 거부 — 변이 도우미
    if (!throwsWith(() => applyMutation(orig, orig, { file: 'lib.mjs', from: 'x > 0', to: 'true' }), /표지/)) fails.push('원본에서 변이함(표지 없음)');
    writeFileSync(join(orig, MARK), '{}');
    if (!throwsWith(() => applyMutation(orig, orig, { file: 'lib.mjs', from: 'x > 0', to: 'true' }), /겹친다/)) fails.push('표지를 심은 원본에서 변이함');
    rmSync(join(orig, MARK));
    if (readFileSync(join(orig, 'lib.mjs'), 'utf8') !== before) fails.push('원본 파일이 바뀜(거부 시험)');
    // 원본 경로 거부 — 시험 명령 인자(#35 리뷰 P1: --target=<원본>으로 사본 시험이 원본에 씀)
    const O = real(orig); const up = (s) => s.replace(/[a-z]/g, (ch) => ch.toUpperCase()); const rel = relative(join(tmpdir(), "mutation-pending"), O);
    const bad = [join(O, 't.mjs'), `--target=${O}`, `--out=${join(O, 'x')}`, `-o${'='}${O.replace(/\\/g, '/')}`, `--target=${up(O)}`, `"${O}"`, `--dir=${O}${sep}`, `--url=file:///${O.replace(/\\/g, '/').replace(/^\//, '')}/x`, `--to=a,${O}`, `--p=${rel}/x`, ...(linked ? [`--target=${join(O, 'link', '..', 'x')}`] : [])];
    for (const a of bad) {
      if (!throwsWith(() => checkDef(orig, { label: 'x', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: ['t.mjs', a] }), /원본 경로/)) fails.push(`원본을 가리키는 인자를 받음: ${a}`);
    }
    // 접합점으로 원본에 닿는 길 — side 안에 원본을 가리키는 접합점
    try { const { symlinkSync } = await import('node:fs'); symlinkSync(O, join(side, 'to-orig'), 'junction'); if (!throwsWith(() => checkDef(orig, { label: 'x', file: 'lib.mjs', from: 'a', to: 'b', cmd: ['t.mjs', `--target=${join(side, 'to-orig', 'x')}`] }), /원본 경로/)) fails.push('접합점을 거쳐 원본을 가리키는 인자를 받음'); } catch { /* 링크를 못 만드는 환경 */ }
    for (const a of ['--self-test', '--target=out', `--target=${side}`, 'a=b,c;d', '--x=../y']) if (throwsWith(() => checkDef(orig, { label: 'x', file: 'lib.mjs', from: 'a', to: 'b', cmd: ['t.mjs', a] }), /원본 경로/)) fails.push(`원본이 아닌 인자를 거부함: ${a}`);
    if (!(await rejectsWith(runMutation(orig, { label: 'x', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: [join(orig, 't.mjs')] }), /상대 경로만|원본 경로/))) fails.push('원본을 가리키는 cmd[0]을 받음');
    if (!(await rejectsWith(runMutation(orig, { label: 'x', file: 'lib.mjs', from: 'x > 0', to: 'true', cmd: ['../t.mjs'] }), /상대 경로만/))) fails.push('사본 밖 cmd를 받음');
    if (existsSync(join(orig, 'ran.txt'))) fails.push('거부 시험 중 원본에서 돎');
  } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
  rmSync(orig, { recursive: true, force: true }); rmSync(side, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (사본에서 잡음 · 못 잡음 · 글 없음 · 모호 · 시간 초과 · 가짜 홈/전역 git 설정 · 시간 초과면 손주까지 끔 · 원본 불변 · 원본에서 시험 안 돎 · 원격 없음 · 접합점 안 따라감 · 원본 경로 거부(표지 없음 · 겹침 · 인자 안 원본 경로 11꼴 · 접합점 경유) · 원본 아닌 인자 허용 5 · 사본 밖 file/cmd 거부)');
  process.exit(fails.length ? 1 : 0);
}
