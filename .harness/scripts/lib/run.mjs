// run.mjs — 외부 명령을 셸 없이 부르는 유일한 자리(인자 배열). 경로 · 브랜치 · 설정 값 · 커밋 메시지가 셸 문자열에 들어가 명령이 되는 길을 막는다
// (harnessC-template #29 · #30 · #32 보안 리뷰 — PR이 정한 파일 이름 · 남이 push한 브랜치 이름 · harness.yaml 값이 리눅스 CI · pre-commit · 세션 카드에서 실행됐다).
// 구조 게이트 lint ㉔: 코어 스크립트는 child_process를 이 파일만 쓴다(카탈로그 run.mjs child_process_allow의 파일만 예외 — 프로젝트 명령 · self-test 도우미).
// 이 파일은 셸을 거부한다 — shell 옵션 · 셸 실행 파일(sh · bash · cmd · pwsh …) · 문자열 명령(인자는 배열만).
// 자기 검사: node .harness/scripts/lib/run.mjs --self-test
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
  // git의 일회 설정(-c 키=값 · --config-env)은 명령을 실행하는 키가 많다(alias.* · core.sshCommand · core.fsmonitor · *.textconv · *.driver …) — 허용 키만(#32 리뷰 P2)
  if (/^git(\.exe)?$/i.test(basename(file))) {
    const allowKey = (kv, how) => { const key = String(kv ?? '').split('=')[0].toLowerCase(); if (!GIT_C_ALLOW.has(key)) throw new Error(`run: git ${how} ${key}는 허용 목록 밖이다(${[...GIT_C_ALLOW].join(' · ')})`); };
    let i = 0;
    for (; i < args.length; i++) {
      const a = args[i]; if (!a.startsWith('-')) break;   // 하위 명령 앞의 전역 옵션
      if (a === '--config-env' || a.startsWith('--config-env=') || a === '--exec-path' || a.startsWith('--exec-path=')) throw new Error(`run: git ${a.split('=')[0]}는 받지 않는다`);
      if (a === '-c') allowKey(args[++i], '-c');
      else if (a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') i++;
    }
    // 하위 명령 옵션 중 git이 다른 명령을 실행하게 하는 것(#32 리뷰 P2 — 재현됨): 전송 쪽 프로그램 · 템플릿(훅 복사) · clone 일회 설정 · ext/fd 전송
    const sub = String(args[i] ?? '').toLowerCase(); const rest = args.slice(i + 1);
    for (let j = 0; j < rest.length; j++) {
      const a = String(rest[j]);
      if (a === '--') break;
      if (/^--(upload-pack|receive-pack|exec|template)(=|$)/.test(a)) throw new Error(`run: git ${sub} ${a.split('=')[0]}는 받지 않는다(다른 명령을 실행)`);
      if (/^(ext|fd)::/i.test(a)) throw new Error(`run: git ${sub} ${a.split('::')[0]}:: 전송은 받지 않는다(명령 실행)`);
      if (['clone', 'fetch', 'pull', 'ls-remote'].includes(sub) && /^-[A-Za-z]*u/.test(a) && !a.startsWith('--')) throw new Error(`run: git ${sub} -u(--upload-pack)는 받지 않는다`);
      if (sub === 'clone') {
        if (a === '-c' || a === '--config') allowKey(rest[++j], `clone ${a}`);
        else if (a.startsWith('--config=')) allowKey(a.slice('--config='.length), 'clone --config');
        else if (/^-c./.test(a)) allowKey(a.slice(2), 'clone -c');
      }
    }
  }
  // 환경 변수로 들이는 git 설정 · 명령(값이 비면 끄는 뜻이라 허용)
  // 부모 환경에서 그대로 물려받은 값은 보지 않는다(호출자가 더하거나 바꾼 것만) · 편집기는 무동작 값(true · :)만 허용
  for (const [k, v] of Object.entries(opts.env || {})) if (v && v !== process.env[k] && GIT_ENV_DENY.test(k) && !(/^GIT_(SEQUENCE_)?EDITOR$/.test(k) && /^(true|:)$/.test(v))) throw new Error(`run: 환경 변수 ${k}는 받지 않는다(설정 · 명령 주입)`);
}
const GIT_C_ALLOW = new Set(['user.name', 'user.email', 'core.quotepath', 'init.defaultbranch', 'core.autocrlf', 'core.safecrlf', 'color.ui', 'advice.detachedhead', 'commit.gpgsign', 'tag.gpgsign', 'gc.auto', 'protocol.file.allow']);
const GIT_ENV_DENY = /^(GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_SSH|GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|GIT_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_PROXY_COMMAND|GIT_EXEC_PATH|GIT_ALTERNATE_OBJECT_DIRECTORIES)$/;
const base = (cwd, opts) => ({ cwd, encoding: opts.encoding === null ? undefined : 'utf8', stdio: opts.stdio ?? [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', opts.quiet ? 'ignore' : 'pipe'], input: opts.input, env: opts.env ? { ...process.env, ...opts.env } : process.env, timeout: opts.timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
/** <file> <args…> — 표준 출력. 실패하면 던진다(e.status · e.stdout · e.stderr) */
export function run(file, args, opts = {}) { guard(file, args, opts); return execFileSync(file, args, base(opts.cwd, opts)); }
/** 실패를 값으로 — { status, stdout, stderr }(spawnSync 꼴) */
export function runResult(file, args, opts = {}) { guard(file, args, opts); const r = spawnSync(file, args, base(opts.cwd, opts)); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null, signal: r.signal ?? null }; }
/** 프로세스 트리 전체를 끈다 — POSIX: 프로세스 그룹(runTree가 detached로 띄움) · Windows: taskkill /T /F(인자 배열 — 셸 아님) */
export function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* 이미 끝남 */ } }
  else { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 이미 끝남 */ } } }
}
/** 비동기 실행 — 시간 제한(opts.timeout)이 지나면 자식만이 아니라 프로세스 트리 전체를 끈다(spawnSync timeout은 자식만 끄고 손주가 남는다).
 *  → Promise<{ status, signal, stdout, stderr, timedOut, error }> */
export function runTree(file, args, opts = {}) {
  guard(file, args, opts);
  return new Promise((done) => {
    const win = process.platform === 'win32'; let out = '', err = '', timedOut = false, settled = false;
    const c = spawn(file, args, { cwd: opts.cwd, env: opts.env ? { ...process.env, ...opts.env } : process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: !win, windowsHide: true });
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    const t = opts.timeout ? setTimeout(() => { timedOut = true; killTree(c.pid); }, opts.timeout) : null;
    const finish = (r) => { if (settled) return; settled = true; if (t) clearTimeout(t); if (timedOut) killTree(c.pid); c.stdout.destroy(); c.stderr.destroy(); done({ stdout: out, stderr: err, timedOut, error: null, ...r }); };
    c.on('exit', (status, signal) => finish({ status, signal }));   // close가 아니라 exit — 손주가 파이프를 쥐고 있어도 기다리지 않는다
    c.on('error', (e) => finish({ status: null, signal: null, error: e }));
  });
}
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

/** git이 줄 단위 출력에서 C 꼴로 감싼 경로("a\"b\\c\tx\303\251")를 원래 이름으로(O57). core.quotepath=false여도 " \ 제어 문자가 든 이름은 감싸진다.
 *  가능하면 -z를 쓴다(gitPaths) — 이것은 -z로 읽기 어려운 출력(log --name-status 등)의 경로 칸에 쓴다 */
export function unquotePath(s) {
  const t = String(s); if (!(t.length >= 2 && t.startsWith('"') && t.endsWith('"'))) return t;
  const bytes = []; const MAP = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let i = 1; i < t.length - 1; i++) {
    const ch = t[i];
    if (ch !== '\\') { bytes.push(...Buffer.from(ch, 'utf8')); continue; }
    const n = t[++i];
    if (/[0-7]/.test(n)) { const o = t.slice(i, i + 3); bytes.push(parseInt(o, 8)); i += 2; }
    else bytes.push(MAP[n] ?? n.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}
/** 경로 목록을 내는 git 명령을 -z로 — args에 -z를 넣지 않아도 하위 명령 바로 뒤에 넣는다. NUL로 잘라 빈 것을 뺀다(O57 — 줄 단위 읽기는 " \ 줄바꿈 든 이름을 잘못 읽는다) */
export function gitPaths(cwd, args, opts = {}) {
  const a = [...args]; if (!a.includes('-z')) { let i = 0; while (i < a.length && a[i].startsWith('-')) i += a[i] === '-c' || a[i] === '-C' ? 2 : 1; a.splice(i + 1, 0, '-z'); }
  return String(git(cwd, a, { ...opts, raw: true })).split('\0').filter(Boolean);
}

if (process.argv[1] && /(^|[\\/])run\.mjs$/i.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const fails = []; const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  // 메타 문자가 든 파일 이름 · 커밋 메시지를 git에 넘겨도 셸로 해석되지 않는다 — 실행되면 표식 폴더(pwn*)가 생긴다(무해한 mkdir)
  const t = mkdtempSync(join(tmpdir(), 'run-st-'));
  try {
    git(t, ['init', '-q', '-b', 'main']); git(t, ['config', 'user.email', 't@t']); git(t, ['config', 'user.name', 't']);
    const names = ['a $(mkdir pwn1).txt', 'b `mkdir pwn2`.txt', 'c;mkdir pwn3;.txt', "d'q' x.txt", 'e&mkdir pwn5&.txt', ...(process.platform === 'win32' ? [] : ['f"$(mkdir pwn4)".txt'])];
    for (const n of names) writeFileSync(join(t, n), n);
    git(t, ['add', '--', ...names]); git(t, ['commit', '-q', '-m', 'msg "$(mkdir pwn6)" `mkdir pwn7`; mkdir pwn8']);
    const listed = git(t, ['ls-files', '-z'], { raw: true }).split('\0').filter(Boolean);   // -z: 따옴표 · 탈출 없이(리눅스 git은 " 든 이름을 C 꼴로 감싼다 — quotepath=false여도 · CI 46774522198)
    if (!names.every((n) => listed.includes(n))) fails.push('메타 문자 이름이 그대로 넘어가지 않음: ' + listed.join(' | '));
    // O57 — 경로 읽기 도우미: gitPaths(-z를 넣어 NUL로) · unquotePath(줄 단위 출력의 C 꼴 감싸기 풀기)
    if (!names.every((n) => gitPaths(t, ['ls-files']).includes(n))) fails.push('gitPaths가 메타 문자 이름을 잃음');
    if (!names.every((n) => gitPaths(t, ['-c', 'core.quotepath=false', 'diff', '--name-only', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', 'HEAD']).includes(n))) fails.push('gitPaths(전역 -c 뒤 하위 명령)가 -z를 잘못 넣음');
    for (const [q, want] of [['"f\\"$(mkdir pwn4)\\".txt"', 'f"$(mkdir pwn4)".txt'], ['"a\\\\b.txt"', 'a\\b.txt'], ['"tab\\there"', 'tab\there'], ['"\\354\\235\\264\\353\\246\\204.md"', '이름.md'], ['plain.txt', 'plain.txt'], ['"nl\\nx"', 'nl\nx']]) if (unquotePath(q) !== want) fails.push(`unquotePath ${q} → ${JSON.stringify(unquotePath(q))}`);
    { const raw = git(t, ['ls-files'], { raw: true }).split('\n').filter(Boolean).map(unquotePath); if (!names.every((n) => raw.includes(n))) fails.push('unquotePath가 실제 git 줄 단위 출력을 못 풂: ' + raw.join(' | ')); }
    { writeFileSync(join(t, '이름 한글.md'), 'x'); git(t, ['add', '--', '이름 한글.md']);   // 모든 OS에서 감싸지는 꼴 — quotepath=true면 한글이 8진수로
      const q = git(t, ['-c', 'core.quotepath=true', 'ls-files', '--', '이름 한글.md']); if (!/^"\\\d{3}/.test(q) || unquotePath(q) !== '이름 한글.md') fails.push(`unquotePath 8진수 실제 출력 ${q} → ${unquotePath(q)}`);
      // gitPaths는 -z라 감싸지 않는다 — quotepath=true여도 이름 그대로(줄 단위로 읽으면 8진수 꼴이 된다 · 모든 OS에서 재현)
      if (!gitPaths(t, ['-c', 'core.quotepath=true', 'ls-files']).includes('이름 한글.md')) fails.push('gitPaths가 감싼 꼴을 돌려줌(-z 아님)'); }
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
  for (const k of ['alias.st=!sh x', 'core.sshCommand=x', 'core.fsmonitor=x', 'diff.d.textconv=x', 'merge.m.driver=x', 'core.pager=x', 'credential.helper=x', 'core.hooksPath=x', 'include.path=x']) { let m = ''; try { git('.', ['-c', k, 'status'], { quiet: true }); } catch (e) { m = String(e.message); } if (!/허용 목록 밖/.test(m)) fails.push(`git -c ${k}를 받음`); }
  // git 자체도 실패할 수 있으니 거부 문구로 본다(던짐만으로는 git이 돌았는지 모른다)
  for (const a of [['--config-env=core.pager=X', 'status'], ['--config-env', 'core.pager=X', 'status'], ['--exec-path=/tmp', '--version']]) { let m = ''; try { git('.', a, { quiet: true, timeout: 20000 }); } catch (e) { m = String(e.message); } if (!/받지 않는다/.test(m)) fails.push(`git ${a[0]}를 받음`); }
  // 하위 명령이 다른 프로그램을 실행하게 하는 옵션 — 거부 문구로 본다(git이 돌면 표식 폴더가 생길 수 있는 값은 쓰지 않는다)
  for (const a of [['clone', '--upload-pack=x', 'u', 'd'], ['clone', '--upload-pack', 'x', 'u', 'd'], ['clone', '-u', 'x', 'u', 'd'], ['clone', '-qu', 'x', 'u', 'd'], ['fetch', '--upload-pack=x', 'origin'], ['pull', '--upload-pack=x'], ['ls-remote', '--upload-pack=x', 'u'], ['push', '--receive-pack=x', 'origin'], ['push', '--exec=x', 'origin'], ['archive', '--remote=u', '--exec=x', 'HEAD'], ['clone', '--template=t', 'u', 'd'], ['init', '--template', 't', 'd'], ['clone', 'ext::x', 'd'], ['fetch', 'fd::3']]) {
    let m = ''; try { git('.', a, { quiet: true, timeout: 20000 }); } catch (e) { m = String(e.message); } if (!/받지 않는다/.test(m)) fails.push(`git ${a.join(' ')}를 받음`);
  }
  for (const a of [['clone', '-c', 'core.sshCommand=x', 'u', 'd'], ['clone', '--config', 'core.fsmonitor=x', 'u', 'd'], ['clone', '--config=alias.x=!y', 'u', 'd'], ['clone', '-ccore.pager=x', 'u', 'd']]) {
    let m = ''; try { git('.', a, { quiet: true, timeout: 20000 }); } catch (e) { m = String(e.message); } if (!/허용 목록 밖/.test(m)) fails.push(`git ${a.join(' ')}를 받음`);
  }
  // 허용: push -u(업스트림) · clone -c 허용 키 · -- 뒤 경로
  for (const a of [['push', '-u', '--dry-run', 'nowhere-remote', 'HEAD'], ['clone', '-c', 'core.autocrlf=false', 'nowhere-src', 'nowhere-dst'], ['log', '-1', '--', '--upload-pack=x']]) {
    try { git('.', a, { quiet: true, timeout: 20000 }); } catch (e) { if (/받지 않는다|허용 목록 밖/.test(String(e.message))) fails.push(`git ${a.join(' ')}를 거부함`); }
  }
  if (throws(() => git('.', ['-c', 'core.quotepath=false', 'rev-parse', '--git-dir'], { quiet: true }))) { /* git 밖이면 실패는 정상 — 거부(던짐)는 TypeError/Error 문구로 본다 */ }
  try { git('.', ['-c', 'user.name=t', '-c', 'core.quotepath=false', '--version']); } catch (e) { if (/허용 목록 밖|받지 않는다/.test(e.message)) fails.push('허용 키 -c를 거부함'); }
  // 시험 도우미 문지기(#32 리뷰 P1) — 직접 --self-test로 실행한 진입점만 쓴다
  { const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path'); const { pathToFileURL, fileURLToPath } = await import('node:url');
    const d = mkdtempSync(join(tmpdir(), 'stshell-')); const u = JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'selftest-' + 'shell.mjs')).href);
    const probe = "try { m.execFileSync(process.execPath, ['-e', '1']); console.log('RAN'); } catch { console.log('BLOCKED'); }";
    writeFileSync(join(d, 'a.mjs'), 'const m = await import(' + u + ');\n' + probe + '\n');
    writeFileSync(join(d, 'b.mjs'), 'export async function go() { const m = await import(' + u + ');\n' + probe + '\n}\n'); writeFileSync(join(d, 'c.mjs'), "const { go } = await import('./b.mjs'); await go();\n");
    const out = (args) => String(run(process.execPath, args, { cwd: d })).trim();
    try {
      if (out([join(d, 'a.mjs'), '--self-test']) !== 'RAN') fails.push('시험 도우미: 진입점 self-test에서 안 돎');
      if (out([join(d, 'a.mjs')]) !== 'BLOCKED') fails.push('시험 도우미: --self-test 없이 돎');
      if (out([join(d, 'c.mjs'), '--self-test']) !== 'BLOCKED') fails.push('시험 도우미: 진입점이 아닌 모듈이 부르는데 돎');
      if (out(['--input-type=module', '-e', 'const m = await import(' + u + ');\n' + probe, '--', '--self-test']) !== 'BLOCKED') fails.push('시험 도우미: -e에서 돎');
    } catch (e) { fails.push('시험 도우미 시험 예외 ' + String(e.message).split('\n')[0]); }
    rmSync(d, { recursive: true, force: true }); }
  for (const k of ['GIT_CONFIG_PARAMETERS', 'GIT_SSH_COMMAND', 'GIT_CONFIG_COUNT', 'GIT_EXTERNAL_DIFF', 'GIT_EDITOR']) if (!throws(() => git('.', ['--version'], { env: { [k]: 'x-' + Date.now() } }))) fails.push(`환경 변수 ${k}를 받음`);
  try { git('.', ['--version'], { env: { ...process.env, GIT_ASKPASS: '', GIT_CONFIG_GLOBAL: 'x', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } }); } catch (e) { if (/받지 않는다/.test(e.message)) fails.push('허용 환경 변수를 거부함'); }
  if (existsSync(join(process.cwd(), 'pwn9'))) fails.push('sh -c가 실행됨');
  // 설정 값 거르기 — 인자 주입(-로 시작) · 셸 메타 문자 · 상위 폴더
  for (const [v, ok] of [['main', true], ['release/1.2', true], ['origin/main', true], ['--upload-pack=x', false], ['-x', false], ['a b', false], ['m$(x)', false], ['a;b', false], ['a..b', false], ['a/', false], ['x.lock', false], ['"main"', false], ['', false]]) if (SAFE_REF.test(v) !== ok) fails.push(`SAFE_REF ${JSON.stringify(v)} 기대 ${ok}`);
  for (const [v, ok] of [['.worktrees', true], ['work/trees', true], ['..', false], ['../x', false], ['a/../b', false], ['-x', false], ['a/-b', false], ['a b', false], ['/abs', false], ['a\\b', false], ['$(x)', false]]) if (SAFE_DIR.test(v) !== ok) fails.push(`SAFE_DIR ${JSON.stringify(v)} 기대 ${ok}`);
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (메타 문자 이름 · 커밋 메시지 그대로 · 셸 해석 없음 · 셸 거부(문자열 명령 · shell 값/변수 · 셸 실행 파일 11 · sh -c) · git -c 거부 9 · --config-env/--exec-path · 하위 명령 전송 옵션 거부 14 · clone -c 4 · 허용 3 · 환경 변수 거부 5(편집기는 true만) · 시험 도우미 문지기 4 · 설정 값 거르기 ref 13 · dir 11)');
  process.exit(fails.length ? 1 : 0);
}
