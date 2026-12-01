// run.mjs — 외부 명령을 셸 없이 부르는 유일한 자리(인자 배열). 경로 · 브랜치 · 설정 값 · 커밋 메시지가 셸 문자열에 들어가 명령이 되는 길을 막는다
// (harnessC-template #29 · #30 · #32 보안 리뷰 — PR이 정한 파일 이름 · 남이 push한 브랜치 이름 · harness.yaml 값이 리눅스 CI · pre-commit · 세션 카드에서 실행됐다).
// 구조 게이트 lint ㉔: 코어 스크립트는 child_process를 이 파일만 쓴다(카탈로그 run.mjs child_process_allow의 파일만 예외 — 프로젝트 명령 · self-test 도우미).
// 이 파일은 셸을 거부한다 — shell 옵션 · 셸 실행 파일(sh · bash · cmd · pwsh …) · 문자열 명령(인자는 배열만).
// 자기 검사: node .harness/scripts/lib/run.mjs --self-test
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const SHELLS = /^(sh|bash|zsh|dash|ksh|csh|tcsh|fish|ash|busybox|cmd|command|powershell|pwsh|wsl|env|xargs|nohup|sudo|start)(\.(exe|com|bat|cmd))?$/i;
function guard(file, args, opts) {
  if (typeof file !== 'string' || !file) throw new TypeError('run: 실행 파일 이름이 필요하다');
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new TypeError(`run: 인자는 문자열 배열만(문자열 명령은 받지 않는다 — 공백으로 쪼개면 값이 인자가 된다): ${file}`);
  if (opts && Object.prototype.hasOwnProperty.call(opts, 'shell') && opts.shell) throw new Error(`run: shell 옵션은 받지 않는다(${file})`);
  if (SHELLS.test(basename(file))) throw new Error(`run: 셸 · 명령 대행 실행 파일은 부르지 않는다(${basename(file)}) — 그 명령의 실행 파일을 인자 배열로`);
  if (/\.(bat|cmd)$/i.test(file)) throw new Error(`run: .bat · .cmd는 cmd.exe가 해석한다 — 부르지 않는다(${file})`);
}
const base = (cwd, opts) => ({ cwd, encoding: opts.encoding === null ? undefined : 'utf8', stdio: opts.stdio ?? [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', opts.quiet ? 'ignore' : 'pipe'], input: opts.input, env: opts.env ? { ...process.env, ...opts.env } : process.env, timeout: opts.timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
/** <file> <args…> — 표준 출력. 실패하면 던진다(e.status · e.stdout · e.stderr) */
export function run(file, args, opts = {}) { guard(file, args, opts); return execFileSync(file, args, base(opts.cwd, opts)); }
/** 실패를 값으로 — { status, stdout, stderr }(spawnSync 꼴) */
export function runResult(file, args, opts = {}) { guard(file, args, opts); const r = spawnSync(file, args, base(opts.cwd, opts)); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null, signal: r.signal ?? null }; }
/** git <args…> — 표준 출력(끝 공백 정리 · raw면 그대로) */
export function git(cwd, args, opts = {}) { const out = run('git', args, { ...opts, cwd }); return opts.raw ? out : String(out).trim(); }
/** git을 부르고 실패를 값으로 — { ok, out, err } */
export function gitTry(cwd, args, opts = {}) { try { return { ok: true, out: git(cwd, args, { ...opts, raw: true }), err: '' }; } catch (e) { if (e instanceof TypeError) throw e; return { ok: false, out: String(e.stdout || ''), err: String(e.stderr || e.message || '') }; } }
/** node <args…> — 같은 node 실행 파일로 */
export function node(cwd, args, opts = {}) { return run(process.execPath, args, { ...opts, cwd }); }
/** gh <args…> */
export function gh(cwd, args, opts = {}) { return run('gh', args, { ...opts, cwd }); }
/** npm <args…> — Windows의 npm은 npm.cmd(cmd.exe가 해석)라 셸 없이 못 부른다: node와 함께 설치된 npm-cli.js를 node로 직접 돌린다(없으면 POSIX의 npm) */
export function npm(cwd, args, opts = {}) {
  const cli = join(dirname(process.execPath), process.platform === 'win32' ? '' : '..', process.platform === 'win32' ? '' : 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return existsSync(cli) ? run(process.execPath, [cli, ...args], { ...opts, cwd }) : run('npm', args, { ...opts, cwd });
}

/** 설정에서 오는 브랜치 · ref 이름(work.base 등) — 영문 · 숫자 · . _ / -만, -로 시작 안 함, .. · // · 끝 / · .lock 없음(인자 주입 · 셸 메타 문자 막기) */
export const SAFE_REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
/** 저장소 안 상대 폴더 이름(work.dir 등) — 마디마다 영문 · 숫자 · . _ -, ..와 -로 시작하는 마디 없음 */
export const SAFE_DIR = /^(?!.*(^|\/)\.\.?(\/|$))(?!.*(^|\/)-)[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
export function assertRef(v, what) { if (!SAFE_REF.test(String(v))) throw new Error(`${what} 값이 브랜치 이름 꼴이 아니다(${JSON.stringify(v)}) — 영문 · 숫자 · . _ / -만, -로 시작하지 않는다`); return v; }
export function assertDir(v, what) { if (!SAFE_DIR.test(String(v))) throw new Error(`${what} 값이 저장소 안 폴더 이름 꼴이 아니다(${JSON.stringify(v)}) — 영문 · 숫자 · . _ -만(마디마다), ..와 -로 시작하는 마디 금지`); return v; }

if (process.argv[1] && /(^|[\\/])run\.mjs$/i.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const fails = []; const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  // 메타 문자가 든 파일 이름 · 커밋 메시지를 git에 넘겨도 셸로 해석되지 않는다 — 실행되면 표식 폴더(pwn*)가 생긴다(무해한 mkdir)
  const t = mkdtempSync(join(tmpdir(), 'run-st-'));
  try {
    git(t, ['init', '-q', '-b', 'main']); git(t, ['config', 'user.email', 't@t']); git(t, ['config', 'user.name', 't']);
    const names = ['a $(mkdir pwn1).txt', 'b `mkdir pwn2`.txt', 'c;mkdir pwn3;.txt', "d'q' x.txt", 'e&mkdir pwn5&.txt', ...(process.platform === 'win32' ? [] : ['f"$(mkdir pwn4)".txt'])];
    for (const n of names) writeFileSync(join(t, n), n);
    git(t, ['add', '--', ...names]); git(t, ['commit', '-q', '-m', 'msg "$(mkdir pwn6)" `mkdir pwn7`; mkdir pwn8']);
    const listed = git(t, ['-c', 'core.quotepath=false', 'ls-files']).split('\n');
    if (!names.every((n) => listed.includes(n))) fails.push('메타 문자 이름이 그대로 넘어가지 않음: ' + listed.join(' | '));
    if (git(t, ['log', '-1', '--format=%s']) !== 'msg "$(mkdir pwn6)" `mkdir pwn7`; mkdir pwn8') fails.push('커밋 메시지가 그대로 남지 않음');
    if (git(t, ['show', `HEAD:${names[0]}`]) !== names[0]) fails.push('show <sha>:<메타 문자 경로> 실패');
    const pwn = readdirSync(t).filter((n) => /^pwn/.test(n)); if (pwn.length) fails.push('셸로 해석됨: ' + pwn.join(','));
    if (gitTry(t, ['rev-parse', '--verify', 'no-such']).ok) fails.push('gitTry 실패를 성공으로');
    if (runResult('git', ['rev-parse', '--verify', 'no-such'], { cwd: t }).status === 0) fails.push('runResult 실패를 0으로');
  } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
  rmSync(t, { recursive: true, force: true });
  // 셸 거부 — 문자열 명령(쪼갬) · shell 옵션(값 · 변수) · 셸 실행 파일 · sh -c 인자 배열 · .bat
  if (!throws(() => git('.', 'status --porcelain'))) fails.push('git 문자열 명령을 받음(공백으로 쪼개면 값이 인자가 된다)');
  if (!throws(() => run('git', ['status'], { shell: true }))) fails.push('shell: true를 받음');
  const sv = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'; if (!throws(() => run('git', ['status'], { shell: sv }))) fails.push('shell 변수를 받음');
  for (const f of ['sh', '/bin/bash', 'bash.exe', 'cmd', 'C:\\Windows\\System32\\cmd.exe', 'powershell', 'pwsh.exe', 'env', 'xargs', 'x.bat', 'y.CMD']) if (!throws(() => run(f, ['-c', 'echo x']))) fails.push(`셸 실행 파일을 받음: ${f}`);
  if (!throws(() => runResult('sh', ['-c', 'mkdir pwn9']))) fails.push('runResult가 sh -c를 받음');
  if (existsSync(join(process.cwd(), 'pwn9'))) fails.push('sh -c가 실행됨');
  // 설정 값 거르기 — 인자 주입(-로 시작) · 셸 메타 문자 · 상위 폴더
  for (const [v, ok] of [['main', true], ['release/1.2', true], ['origin/main', true], ['--upload-pack=x', false], ['-x', false], ['a b', false], ['m$(x)', false], ['a;b', false], ['a..b', false], ['a/', false], ['x.lock', false], ['"main"', false], ['', false]]) if (SAFE_REF.test(v) !== ok) fails.push(`SAFE_REF ${JSON.stringify(v)} 기대 ${ok}`);
  for (const [v, ok] of [['.worktrees', true], ['work/trees', true], ['..', false], ['../x', false], ['a/../b', false], ['-x', false], ['a/-b', false], ['a b', false], ['/abs', false], ['a\\b', false], ['$(x)', false]]) if (SAFE_DIR.test(v) !== ok) fails.push(`SAFE_DIR ${JSON.stringify(v)} 기대 ${ok}`);
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (메타 문자 이름 · 커밋 메시지 그대로 · 셸 해석 없음 · 셸 거부(문자열 명령 · shell 값/변수 · 셸 실행 파일 11 · sh -c) · 설정 값 거르기 ref 13 · dir 11)');
  process.exit(fails.length ? 1 : 0);
}
