// run.mjs — 외부 명령을 셸 없이 부른다(인자 배열). 경로 · 브랜치 · 설정 값 · 커밋 메시지가 셸 문자열에 들어가 명령이 되는 길을 막는다
// (harnessC-template #29 · #30 보안 리뷰 — PR이 정한 파일 이름 · 남이 push한 브랜치 이름 · harness.yaml 값이 리눅스 CI · pre-commit · 세션 카드에서 실행됐다).
// lint ㉔가 코어 스크립트의 셸 문자열 명령(execSync · sh 템플릿의 ${…} · exec · shell: true)을 막는다 — 면제는 그 줄 끝 `// shell-ok: <이유>`만.
// 자기 검사: node .harness/scripts/lib/run.mjs --self-test
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = (cwd, opts) => ({ cwd, encoding: 'utf8', stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', opts.quiet ? 'ignore' : 'pipe'], input: opts.input, env: opts.env ? { ...process.env, ...opts.env } : process.env, timeout: opts.timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
/** git <args…> — 표준 출력(끝 공백 정리). 실패하면 던진다. 고정 명령은 문자열도 받는다(공백으로 나눔 — 값을 끼워 넣지 않는다) */
export function git(cwd, args, opts = {}) {
  const a = Array.isArray(args) ? args : String(args).split(' ').filter(Boolean);
  const out = execFileSync('git', a, base(cwd, opts)); return opts.raw ? out : out.trim();
}
/** git을 부르고 실패를 값으로 — { ok, out, err } */
export function gitTry(cwd, args, opts = {}) {
  try { return { ok: true, out: git(cwd, args, { ...opts, raw: true }), err: '' }; } catch (e) { return { ok: false, out: String(e.stdout || ''), err: String(e.stderr || e.message || '') }; }
}
/** node <args…> — 같은 node 실행 파일로 */
export function node(cwd, args, opts = {}) { return execFileSync(process.execPath, args, base(cwd, opts)); }
/** gh <args…> */
export function gh(cwd, args, opts = {}) { return execFileSync('gh', args, base(cwd, opts)); }

/** 설정에서 오는 브랜치 · ref 이름(work.base 등) — 영문 · 숫자 · . _ / -만, -로 시작 안 함, .. · // · 끝 / · .lock 없음(인자 주입 · 셸 메타 문자 막기) */
export const SAFE_REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
/** 저장소 안 상대 폴더 이름(work.dir 등) — 마디마다 영문 · 숫자 · . _ -, ..와 -로 시작하는 마디 없음 */
export const SAFE_DIR = /^(?!.*(^|\/)\.\.?(\/|$))(?!.*(^|\/)-)[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
export function assertRef(v, what) { if (!SAFE_REF.test(String(v))) throw new Error(`${what} 값이 브랜치 이름 꼴이 아니다(${JSON.stringify(v)}) — 영문 · 숫자 · . _ / -만, -로 시작하지 않는다`); return v; }
export function assertDir(v, what) { if (!SAFE_DIR.test(String(v))) throw new Error(`${what} 값이 저장소 안 폴더 이름 꼴이 아니다(${JSON.stringify(v)}) — 영문 · 숫자 · . _ -만(마디마다), ..와 -로 시작하는 마디 금지`); return v; }

if (process.argv[1] && /(^|[\\/])run\.mjs$/i.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const fails = [];
  // 메타 문자가 든 파일 이름을 git에 넘겨도 셸로 해석되지 않는다 — 실행되면 표식 폴더(pwn*)가 생긴다(무해한 mkdir)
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
  } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
  rmSync(t, { recursive: true, force: true });
  // 설정 값 거르기 — 인자 주입(-로 시작) · 셸 메타 문자 · 상위 폴더
  for (const [v, ok] of [['main', true], ['release/1.2', true], ['origin/main', true], ['--upload-pack=x', false], ['-x', false], ['a b', false], ['m$(x)', false], ['a;b', false], ['a..b', false], ['a/', false], ['x.lock', false], ['"main"', false], ['', false]]) if (SAFE_REF.test(v) !== ok) fails.push(`SAFE_REF ${JSON.stringify(v)} 기대 ${ok}`);
  for (const [v, ok] of [['.worktrees', true], ['work/trees', true], ['..', false], ['../x', false], ['a/../b', false], ['-x', false], ['a/-b', false], ['a b', false], ['/abs', false], ['a\\b', false], ['$(x)', false]]) if (SAFE_DIR.test(v) !== ok) fails.push(`SAFE_DIR ${JSON.stringify(v)} 기대 ${ok}`);
  if (existsSync(join(process.cwd(), 'pwn1'))) fails.push('현재 폴더에 표식');
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (메타 문자 이름 · 커밋 메시지 그대로 · 셸 해석 없음 · 설정 값 거르기 ref 13 · dir 11)');
  process.exit(fails.length ? 1 : 0);
}
