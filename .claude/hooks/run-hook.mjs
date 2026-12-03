#!/usr/bin/env node
// run-hook.mjs — Claude Code 훅 명령의 발사대. 훅 명령은 세션의 현재 작업 폴더에서 돈다 — 상대 경로(node .claude/hooks/x.mjs)는
//   하위 폴더(예 .worktrees/<ID>/extension)에서 「Cannot find module」로 실패해 감시가 꺼진다(실증: Git Bash · cwd 하위 폴더 → 훅 미실행).
//   그래서 settings.json은 node "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/run-hook.mjs" <저장소 기준 경로> [인자…] 로 부르고,
//   이 파일이 쓸 사본을 고른다:
//     작업 폴더에서 위로 올라가 처음 만난 git 작업 트리(.git 폴더 · 파일)가 이 프로젝트와 같은 저장소의 다른 worktree이고 그 안에 대상이 있으면 → 그 worktree의 사본
//     그 밖(프로젝트 루트 · 그 하위 폴더 · 다른 저장소 · 중첩 체크아웃 · git 밖 · worktree에 대상 없음) → 이 파일이 있는 프로젝트의 사본
//   다른 저장소의 사본은 돌리지 않는다 — 작업 폴더가 낯선 clone 안이어도 그 저장소의 코드를 훅으로 실행하지 않는다.
//   대상은 작업 폴더 그대로 · stdin · stdout · stderr를 그대로 물려받아 돌고, 종료 코드(2 = 거부)를 그대로 돌려준다.
// 자기 검사: node .claude/hooks/run-hook.mjs --self-test
import { existsSync, readFileSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { runResult } from '../../.harness/scripts/lib/run.mjs';

const SELF = fileURLToPath(import.meta.url);
const PROJECT = resolve(dirname(SELF), '..', '..');

const canon = (p) => { let r = resolve(p); try { r = realpathSync.native(r); } catch { /* 없으면 그대로 */ } r = r.replace(/[\\/]+$/, ''); return process.platform === 'win32' ? r.toLowerCase() : r; };

/** 작업 트리 루트 X의 git 공통 폴더(worktree면 본 저장소 .git). git이 아니면 '' */
export function commonDir(x) {
  const g = join(x, '.git');
  let st; try { st = statSync(g); } catch { return ''; }
  if (st.isDirectory()) return canon(g);
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(g, 'utf8'));
  if (!m) return '';
  const gd = isAbsolute(m[1]) ? m[1] : resolve(x, m[1]);
  const cf = join(gd, 'commondir');
  if (existsSync(cf)) { const c = readFileSync(cf, 'utf8').trim(); return canon(isAbsolute(c) ? c : resolve(gd, c)); }
  return canon(gd);
}

/** cwd에서 위로 처음 만난 git 작업 트리 루트(.git 폴더 · 파일). 없으면 '' */
export function treeRoot(cwd) {
  let d = resolve(cwd);
  for (;;) { if (existsSync(join(d, '.git'))) return d; const up = dirname(d); if (up === d) return ''; d = up; }
}

/** 대상(저장소 기준 경로)을 어느 사본에서 돌릴지 — 절대 경로를 돌려준다 */
export function pick(target, { cwd, project }) {
  const own = resolve(project, target);
  const r = treeRoot(cwd);
  if (!r || canon(r) === canon(project)) return own;
  const pc = commonDir(project);
  if (!pc || commonDir(r) !== pc) return own;   // 다른 저장소 · 중첩 체크아웃
  const wt = resolve(r, target);
  return existsSync(wt) ? wt : own;
}

const badTarget = (t) => !t || isAbsolute(t) || t.split(/[\\/]/).includes('..') || !/\.m?js$/.test(t);

function selfTest() {
  let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.error('FAIL ' + m); } };
  const t = mkdtempSync(join(tmpdir(), 'run-hook-'));
  try {
    const g = (cwd, ...a) => { const r = runResult('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a], { cwd }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); };
    const P = join(t, 'proj'); const H = '.claude/hooks/probe.mjs';
    const probe = (tag) => `import { readFileSync } from 'node:fs'; const i = readFileSync(0, 'utf8'); process.stdout.write(JSON.stringify({ tag: ${JSON.stringify(tag)}, cwd: process.cwd(), argv: process.argv.slice(2), input: i })); process.exit(i.includes('deny') ? 2 : 0);\n`;
    mkdirSync(join(P, '.claude', 'hooks'), { recursive: true }); mkdirSync(join(P, 'sub', 'deep'), { recursive: true });
    writeFileSync(join(P, H), probe('main')); writeFileSync(join(P, '.gitignore'), '.worktrees/\nnested/\n'); writeFileSync(join(P, 'sub', 'a.txt'), 'a\n');
    g(P, 'init', '-q'); g(P, 'add', '-A'); g(P, 'commit', '-qm', 'init');
    g(P, 'worktree', 'add', '-q', join(P, '.worktrees', 'W1'), '-b', 'w1');
    writeFileSync(join(P, '.worktrees', 'W1', H), probe('wt')); mkdirSync(join(P, '.worktrees', 'W1', 'extension'), { recursive: true });
    g(P, 'worktree', 'add', '-q', join(P, '.worktrees', 'W2'), '-b', 'w2'); rmSync(join(P, '.worktrees', 'W2', '.claude'), { recursive: true, force: true });   // 대상 없는 worktree
    const N = join(P, 'nested'); mkdirSync(join(N, '.claude', 'hooks'), { recursive: true }); writeFileSync(join(N, H), probe('nested')); g(N, 'init', '-q');   // 다른 저장소(중첩 체크아웃)
    const X = join(t, 'stranger'); mkdirSync(join(X, '.claude', 'hooks'), { recursive: true }); writeFileSync(join(X, H), probe('stranger')); g(X, 'init', '-q');
    const O = join(t, 'outside'); mkdirSync(O);
    const cases = [[P, 'main'], [join(P, 'sub', 'deep'), 'main'], [join(P, '.worktrees', 'W1'), 'wt'], [join(P, '.worktrees', 'W1', 'extension'), 'wt'], [join(P, '.worktrees', 'W2'), 'main'], [N, 'main'], [X, 'main'], [O, 'main']];
    const want = { main: join(P, H), wt: join(P, '.worktrees', 'W1', H) };
    for (const [cwd, w] of cases) ok(canon(pick(H, { cwd, project: P })) === canon(want[w]), `pick ${cwd} → ${w}`);
    // 실행: 프로젝트 안 사본으로 이 발사대를 복사해 하위 폴더에서 돌린다(stdin · 인자 · 작업 폴더 · 종료 코드)
    const L = join(P, '.claude', 'hooks', 'run-hook.mjs'); const lib = join(P, '.harness', 'scripts', 'lib'); mkdirSync(lib, { recursive: true });
    writeFileSync(L, readFileSync(SELF)); writeFileSync(join(lib, 'run.mjs'), readFileSync(join(dirname(SELF), '..', '..', '.harness', 'scripts', 'lib', 'run.mjs')));
    const go = (cwd, input, ...a) => runResult(process.execPath, [L, H, ...a], { cwd, input });
    { const r = go(join(P, '.worktrees', 'W1', 'extension'), '{"x":1}', '--role', 'r'); let j = {}; try { j = JSON.parse(r.stdout); } catch { /* */ }
      ok(r.status === 0 && j.tag === 'wt' && j.input === '{"x":1}' && j.argv.join(' ') === '--role r' && canon(j.cwd) === canon(join(P, '.worktrees', 'W1', 'extension')), `실행 worktree 하위 폴더 ${r.status} ${r.stdout} ${r.stderr}`); }
    { const r = go(join(P, 'sub', 'deep'), 'deny'); ok(r.status === 2 && /"tag":"main"/.test(r.stdout), `종료 코드 2 전달 ${r.status} ${r.stdout}`); }
    { const r = go(O, '{}'); ok(r.status === 0 && /"tag":"main"/.test(r.stdout), `git 밖 작업 폴더 ${r.status} ${r.stderr}`); }
    for (const bad of ['', '../x.mjs', '/abs.mjs', '.claude/hooks/x.sh']) { const r = runResult(process.execPath, [L, ...(bad ? [bad] : [])], { cwd: P, input: '' }); ok(r.status === 1 && /run-hook/.test(r.stderr), `잘못된 대상 거부 ${JSON.stringify(bad)} ${r.status}`); }
    { const r = runResult(process.execPath, [L, '.claude/hooks/none.mjs'], { cwd: P, input: '' }); ok(r.status === 1 && /없다/.test(r.stderr), `없는 대상 ${r.status} ${r.stderr}`); }
  } finally { try { rmSync(t, { recursive: true, force: true }); } catch { /* 잠김 */ } }
  console.log(fail ? `self-test FAIL (${fail})` : 'self-test OK (사본 고르기 8 · 실행(stdin · 인자 · 작업 폴더 · 종료 코드 2 · git 밖) 3 · 잘못된 대상 4 · 없는 대상 1)');
  process.exit(fail ? 1 : 0);
}

if (process.argv[2] === '--self-test') selfTest();
else {
  const [target, ...args] = process.argv.slice(2);
  if (badTarget(target)) { console.error(`[run-hook] 대상은 저장소 기준 상대 경로의 .mjs · .js여야 한다(${JSON.stringify(target ?? '')})`); process.exit(1); }
  const file = pick(target, { cwd: process.cwd(), project: PROJECT });
  if (!existsSync(file)) { console.error(`[run-hook] 훅 스크립트가 없다: ${file}`); process.exit(1); }
  const r = runResult(process.execPath, [file, ...args], { cwd: process.cwd(), stdio: 'inherit' });
  if (r.error) console.error(`[run-hook] ${target} 실행 실패: ${r.error.message}`);
  process.exit(typeof r.status === 'number' ? r.status : 1);
}
