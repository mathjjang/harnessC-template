// write-targets.mjs — Bash 명령에서 쓰기 대상 경로를 보수적으로 뽑는다 (guard-scratch · guard-reference · guard-role-write 공유).
// 리다이렉션(>, >>, 2>) · tee · touch · mkdir · cp/mv 목적지 · PowerShell Out-File/Set-Content/New-Item.
// 못 잡는 것: 변수 전개 경로, 프로그램 내부 쓰기(node -e "fs.writeFileSync"), sed -i(별도 — destructiveTargets).
import { posix } from 'node:path';

const TOK = `("[^"]+"|'[^']+'|(?:\\$\\([^)]*\\)|[^\\s;&|()])+)`;   // 낱말 안의 $( … )(날짜 로그 이름 등)도 한 낱말 — 판정 쪽이 풀거나 막는다(#40 후속)
const unq = (s) => s.replace(/^["']|["']$/g, '');

// 따옴표 안 내용을 같은 길이의 x로 가린다(따옴표는 남김) — 연산자는 가린 문자열에서 찾고, 대상은 원문의 같은 자리에서 자른다.
// 따옴표 안의 `>`(node -e "()=>{}" · "a > b")를 리다이렉션으로 읽던 오탐(실증 O26). 큰따옴표 안 \" 이스케이프는 건너뛴다.
// 따옴표 밖 이스케이프(\" · \')는 따옴표를 열지 않는다 — 먼저 맞춰 그대로 둔다(echo \" > y "x"의 y를 놓치지 않게 · 리뷰 P3).
// 따옴표 밖의 `=>`는 진짜 리다이렉션이다(bash `x=>y`는 파일 y를 만든다) — 화살표 예외를 두지 않는다(리뷰 P1).
const mask = (s) => s.replace(/\\.|"(?:\\.|[^"\\])*"|'[^']*'/g, (q) => (q[0] === '\\' ? q : q[0] + 'x'.repeat(q.length - 2) + q[q.length - 1]));
function targets(s, masked, re) {
  const out = [];
  for (const m of masked.matchAll(re)) { const at = m.index + m[0].length - m[1].length; out.push(unq(s.slice(at, at + m[1].length))); }
  return out;
}

export function writeTargets(cmd) {
  const s = String(cmd || ''); const ms = mask(s);
  const out = [
    ...targets(s, ms, new RegExp(`(?<![<>])\\d?>>?\\s*(?!-)${TOK}`, 'g')),                      // 리다이렉션은 구분자 없이도(echo x>f · x=>y)
    ...targets(s, ms, new RegExp(`(?:^|[\\s;&|(])(?:tee(?:\\s+-a)?|touch|mkdir(?:\\s+-p)?|Out-File(?:\\s+-FilePath)?|Set-Content(?:\\s+-Path)?|New-Item(?:\\s+-Path)?)\\s+(?!-)${TOK}`, 'gi')),
    ...targets(s, ms, new RegExp(`(?:^|[\\s;&|(])(?:cp|mv)(?:\\s+-\\S+)*\\s+(?:"[^"]+"|'[^']+'|[^\\s;&|()]+)\\s+${TOK}`, 'g')),
  ];
  return out.filter((t) => !/^(\/dev\/null|nul|&\d|-)$/i.test(t));
}

/** 파괴적 편집(rm · sed -i · mv 원본)의 대상 — 역할 훅이 허용 구역 밖이면 거부한다. */
export function destructiveTargets(cmd) {
  const out = [];
  const s = String(cmd || '');
  for (const m of s.matchAll(/(?:^|[\s;&|(])(?:rm|sed\s+-i\S*(?:\s+-e)?\s+(?:"[^"]*"|'[^']*'|\S+))((?:\s+(?!-)(?:"[^"]+"|'[^']+'|[^\s;&|()]+))+)/g)) for (const t of m[1].trim().split(/\s+/)) out.push(unq(t));
  for (const m of s.matchAll(/(?:^|[\s;&|(])rm(?:\s+-\S+)+((?:\s+(?:"[^"]+"|'[^']+'|[^\s;&|()]+))+)/g)) for (const t of m[1].trim().split(/\s+/)) out.push(unq(t));
  for (const m of s.matchAll(new RegExp(`(?:^|[\\s;&|(])mv(?:\\s+-\\S+)*\\s+${TOK}\\s+(?:"[^"]+"|'[^']+'|[^\\s;&|()]+)`, 'g'))) out.push(unq(m[1]));
  return [...new Set(out)];
}

/** 역할 훅이 통째로 막는 명령 — 리뷰어·테스터는 커밋·히스토리·의존성 목록을 바꾸지 않는다. */
export const FORBIDDEN_RE = /(?:^|[\s;&|(])(?:git\s+(?:commit|push|checkout|switch|reset|rm|mv|rebase|merge|stash|cherry-pick|tag|branch\s+-[dDmM])|(?:npm|pnpm|yarn)\s+(?:i|install|add|uninstall|remove|rm)\s+(?!-)[^\s-])/;

/**
 * `git config` 쓰기(실증 O45 — 리뷰 세션이 실제 저장소 .git/config에 user.name을 심어 커밋 작성자가 오염됐다).
 * 명령의 각 마디에서 `git … config …` 쓰기 꼴을 찾아 [{ steps, gitDir, file, scope, text }]를 돌려준다. 판정(어느 설정 파일인가)은 부르는 쪽이 한다.
 * - steps: 작업 폴더에서 차례로 옮겨 갈 경로(앞선 `cd` · `pushd` · `Set-Location` · 누적되는 `-C`) — 빈 배열이면 작업 폴더
 * - gitDir: `--git-dir[=]` · 앞의 `GIT_DIR=` · `env GIT_DIR=` (없으면 null) · file: `-f` · `--file[=]`의 대상(없으면 null)
 * - scope: 'file' · 'global'(--global · --system) · 'repo'(--local · --worktree · 기본)
 * - 벗기는 것: 서브셸 `( )` · 명령 치환 `$( )` · 백틱 · `{ }` · 감싸는 명령(env · command · exec · sudo · nohup · time · nice · PowerShell `&`) ·
 *   경로로 부른 git(`/usr/bin/git` · `git.exe`) · `bash|sh|zsh|pwsh|powershell|cmd -c|-Command|/c "<문자열>"`과 `eval "<문자열>"`(문자열을 다시 판정)
 * - 읽기(--get* · --list · -l · get · list · 키 하나)와 `git -c k=v`(그 명령만 — 저장 안 됨)는 쓰기가 아니다
 * - 한계: 변수 · 스크립트 파일 안에서 부르는 git은 보지 않는다 — 결과 쪽 하한(lib/gates.mjs gitConfigRisks — 세션 카드 · pre-commit)이 잡는다
 */
/** 따옴표를 아는 마디 나누기 — 따옴표 밖의 ; & | 줄바꿈 ( ) { } $( 백틱은 경계, 큰따옴표 안의 $( … ) · 백틱 내용은 실행되므로 subs로 따로 돌려준다 */
function splitShell(s) {
  const segs = []; const subs = []; let cur = ''; let q = null;
  const close = (from, open, end) => { let d = 0; for (let k = from; k < s.length; k++) { if (s[k] === open) d++; else if (s[k] === end && --d === 0) return k; } return s.length; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { cur += c; if (c === "'") q = null; continue; }
    if (q === '"') {
      if (c === '\\') { cur += c + (s[i + 1] ?? ''); i++; continue; }
      if (c === '"') { q = null; cur += c; continue; }
      if (c === '$' && s[i + 1] === '(') { const e = close(i + 1, '(', ')'); subs.push(s.slice(i + 2, e)); i = e; continue; }
      if (c === '`') { const e = s.indexOf('`', i + 1); const end = e < 0 ? s.length : e; subs.push(s.slice(i + 1, end)); i = end; continue; }
      cur += c; continue;
    }
    if (c === '\\') { cur += c + (s[i + 1] ?? ''); i++; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (';&|\n(){}`'.includes(c) || (c === '$' && s[i + 1] === '(')) { segs.push(cur); cur = ''; if (c === '$') i++; continue; }
    cur += c;
  }
  segs.push(cur);
  return { segs, subs };
}

export function gitConfigWrites(cmd, depth = 0) {
  const out = []; const steps = [];
  const { segs, subs } = splitShell(String(cmd || ''));
  if (depth < 3) for (const sub of subs) out.push(...gitConfigWrites(sub, depth + 1));
  const WRAP = /^(env|command|exec|sudo|nohup|time|nice|builtin)$/i;
  const SHELL = /^(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(\.exe)?$/i;
  for (const seg of segs) {
    const words = (seg.match(/"(?:\\.|[^"\\])*"|'[^']*'|\S+/g) || []).map(unq);
    let i = 0; let envGitDir = null;
    for (;;) {   // 앞의 VAR=값 · 감싸는 명령(env의 -u 이름 · -i 포함)
      const w = words[i]; if (w === undefined) break;
      const m = w.match(/^([A-Za-z_]\w*)=(.*)$/); if (m) { if (m[1] === 'GIT_DIR') envGitDir = m[2]; i++; continue; }
      if (WRAP.test(w)) { i++; while (words[i] && /^-/.test(words[i])) i += words[i] === '-u' ? 2 : 1; continue; }
      break;
    }
    const head = words[i]; if (head === undefined) continue;
    const base = head.split(/[\\/]/).pop();
    if (/^(cd|pushd|Set-Location|sl|chdir)$/i.test(head) && words[i + 1]) { steps.push(words[i + 1]); continue; }
    if (SHELL.test(base) || head === 'eval') {   // 따옴표 속 셸 — 문자열을 다시 판정(깊이 3까지)
      const k = words.findIndex((w, n) => n > i && /^(-c|-Command|\/c|-EncodedCommand)$/i.test(w));
      const inner = head === 'eval' ? words.slice(i + 1).join(' ') : k > 0 ? words.slice(k + 1).join(' ') : '';
      if (inner && depth < 3) for (const w of gitConfigWrites(inner, depth + 1)) out.push({ ...w, steps: [...steps, ...w.steps], gitDir: w.gitDir ?? envGitDir });
      continue;
    }
    if (!/^git(\.exe)?$/i.test(base)) continue;
    const st = [...steps]; let gitDir = envGitDir; i++;
    for (; i < words.length && words[i].startsWith('-'); i++) {   // git 전역 옵션
      const w = words[i]; const eq = w.indexOf('='); const name = eq > 0 ? w.slice(0, eq) : w; const val = () => (eq > 0 ? w.slice(eq + 1) : words[++i]);
      if (name === '-C') st.push(words[++i]);
      else if (name === '--git-dir') gitDir = val();
      else if (name === '--work-tree' || name === '--namespace' || name === '--exec-path' || name === '--config-env') val();
      else if (name === '-c') i++;
    }
    if (words[i] !== 'config') continue;
    const rest = words.slice(i + 1);
    const VALUED = ['-f', '--file', '--blob', '--type', '--default', '--comment'];
    const opts = rest.filter((w) => w.startsWith('-')); const pos = rest.filter((w, k) => !w.startsWith('-') && !VALUED.includes(rest[k - 1]));
    const READ = /^--(get|get-all|get-regexp|get-urlmatch|get-color|get-colorbool|list|show-origin|show-scope|name-only|blob)(=|$)|^-l$/;
    const WRITE = /^--(unset|unset-all|add|replace-all|rename-section|remove-section|edit)$|^-e$/;
    const sub = pos[0];
    let write = opts.some((o) => WRITE.test(o)) || ['set', 'unset', 'rename-section', 'remove-section', 'edit'].includes(sub);
    if (!write && !opts.some((o) => READ.test(o)) && !['get', 'list'].includes(sub)) write = pos.length >= 2;   // 키와 값 = 쓰기 · 키 하나 = 읽기
    if (!write) continue;
    let file = null; rest.forEach((w, k) => { if (w === '-f' || w === '--file') file = rest[k + 1]; else if (w.startsWith('--file=')) file = w.slice(7); });
    const scope = file ? 'file' : opts.some((o) => /^--(global|system)$/.test(o)) ? 'global' : 'repo';
    out.push({ steps: st, gitDir, file, scope, text: seg.trim() });
  }
  return out;
}

/**
 * 원격 히스토리를 덮거나 지우는 push(O58 · AGENTS.md 「force-push · 히스토리 재작성 금지」의 집행).
 * 명령의 각 마디에서 git 호출을 풀어(감싸는 명령 · 경로로 부른 git · `git-push` 대시 꼴 · 따옴표 · 이어 붙인 따옴표 · `bash -c`/`eval` 문자열 · $( ) · 백틱 · `-c alias.x=…` · 저장된 별칭)
 * push · send-pack의 위험 꼴을 [{ text, why }]로 돌려준다:
 *   덮기: --force · -f(짧은 묶음 포함) · --force-with-lease · --force-if-includes · `+refspec` · --mirror — 긴 옵션은 git처럼 **접두어**로 견준다(--mirr · --force-w · --no-verif)
 *   지우기: --prune · 보호 브랜치 · 보호 태그(v*)를 --delete/-d · `:보호ref` refspec
 *   하한 끄기: push --no-verify · 어느 git 명령이든 -c core.hooksPath · --config-env
 *   설정 주입(push 꼴): -c는 허용 키(user.* · core.quotepath · color.* · advice.*)만 — remote.<x>.push=+… · remote.<x>.mirror 같은 덮기가 설정에서 온다 ·
 *     명령 어디든 GIT_CONFIG*(COUNT · KEY_n · VALUE_n · PARAMETERS · GLOBAL · SYSTEM) · GIT_DIR · GIT_EXEC_PATH를 정하면(앞 환경 · export · set · $env:) 거부
 *   예외 표지: 명령이 HARNESS_WORK_FINISH를 정하면 거부 — 그 표지는 work.mjs 안에서만(pre-push 예외가 에이전트 몫이 되지 않게)
 *   모름: 머리나 하위 명령이 변수($G · ${G})인데 위 꼴의 인자가 있다 — 보수적으로 위험
 * opts: { protectedRe(ref 이름 → 보호인가), aliases({ 이름: 값 } — 저장된 git 별칭) }
 * 한계: 스크립트 파일 안 · 변수에 담은 인자 — 결과 쪽 하한은 pre-push 훅(check-push.mjs)이 실제 ref 이동으로 판정한다(훅을 끄는 길은 위에서 막는다)
 */
const DEFAULT_PROTECTED = (b) => /^(refs\/heads\/)?(main|master|develop|trunk|HEAD|release\/.+)$/.test(b) || /^(refs\/tags\/)?v\d/.test(b);
const dequote = (w) => w.replace(/\\(.)/g, '$1').replace(/["']/g, '');   // 이어 붙인 따옴표(pu"sh" · 'git')도 셸처럼 합친다
/** push · send-pack의 긴 옵션(git push -h) — 접두어 견줌에 쓴다 */
const PUSH_LONG = ['all', 'branches', 'mirror', 'delete', 'tags', 'dry-run', 'porcelain', 'force', 'force-with-lease', 'force-if-includes', 'recurse-submodules', 'thin', 'receive-pack', 'exec',
  'set-upstream', 'progress', 'prune', 'no-verify', 'verify', 'follow-tags', 'signed', 'atomic', 'push-option', 'ipv4', 'ipv6', 'repo', 'quiet', 'verbose', 'no-thin', 'no-signed', 'no-atomic', 'no-force-with-lease', 'no-progress', 'stateless-rpc', 'helper-status'];
const DANGER_LONG = { force: '원격 히스토리를 덮는다', 'force-with-lease': '원격 히스토리를 덮는다(조건부여도 덮기)', 'force-if-includes': '강제 push', mirror: '원격 ref 전체를 덮고 지운다', prune: '원격 브랜치를 지운다', 'no-verify': 'pre-push 훅(히스토리 보호 하한)을 건너뛴다' };
/** --이름(=값 뺀) → 위험 옵션 이름(정확히 같거나 · 그 위험 옵션의 접두어면) · 안전한 다른 옵션과 정확히 같으면 null */
function longDanger(name) {
  if (PUSH_LONG.includes(name) && !DANGER_LONG[name]) return null;   // 정확히 안전한 옵션(--follow-tags · --no-force-with-lease …)
  const hit = Object.keys(DANGER_LONG).filter((d) => d.startsWith(name));
  return name.length >= 1 && hit.length ? hit.sort((x, y) => x.length - y.length)[0] : null;   // 모호해도(--f · --no-v) 위험 쪽으로 — git은 모호하면 거부하고, 아니면 그 옵션이다
}
const ENV_DENY = /(?:^|[\s;&|(`]|\$env:)(GIT_CONFIG(?:_COUNT|_KEY_\d+|_VALUE_\d+|_PARAMETERS|_GLOBAL|_SYSTEM|_NOSYSTEM)?|GIT_DIR|GIT_EXEC_PATH|GIT_WORK_TREE|GIT_COMMON_DIR)\s*=/i;
const C_ALLOW = /^(user\.(name|email)|core\.quotepath|color\..+|advice\..+)$/i;
export function forcePushes(cmd, opts = {}, depth = 0) {
  const isProtected = opts.protectedRe || DEFAULT_PROTECTED; const aliases = opts.aliases || {};
  const src = String(cmd || '');
  const out = []; const { segs, subs } = splitShell(src.replace(/\$\{([A-Za-z_]\w*)\}/g, (m, n) => '$' + n));   // ${G} → $G(splitShell은 { }를 경계로 읽는다)
  if (depth === 0 && /(?:^|[\s;&|(`]|\$env:)HARNESS_WORK_FINISH\s*=/i.test(src)) out.push({ text: src.trim().slice(0, 120), why: 'HARNESS_WORK_FINISH는 work.mjs가 자기 기록 브랜치를 다시 올릴 때만 쓰는 표지다 — 명령에서 정하지 않는다' });
  if (depth < 3) for (const sub of subs) out.push(...forcePushes(sub, opts, depth + 1));
  const WRAP = /^(env|command|exec|sudo|nohup|time|nice|builtin|xargs)$/i;
  const SHELL = /^(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(\.exe)?$/i;
  const isVar = (w) => /^\$(\{?[A-Za-z_]\w*\}?|\(|env:)/.test(w || '');
  let pushSeen = false;
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const words = raw.map(dequote);   // 낱말 안 따옴표(alias.x="push --force")도 한 낱말
    let i = 0;
    i = skipWrappers(words, i).i;   // 감싸는 명령(timeout · nice -n · stdbuf … — #43 리뷰)
    const head = words[i]; if (head === undefined) continue;
    const base = head.split(/[\\/]/).pop();
    if (SHELL.test(base) || head === 'eval') {
      const k = raw.findIndex((w, n) => n > i && /^(-c|-Command|\/c)$/i.test(dequote(w)));
      const inner = head === 'eval' ? raw.slice(i + 1).map(unq).join(' ') : k > 0 ? raw.slice(k + 1).map(unq).join(' ') : '';
      if (inner && depth < 3) { const r = forcePushes(inner, opts, depth + 1); out.push(...r); if (/push|send-pack/i.test(inner)) pushSeen = true; }
      continue;
    }
    const headVar = isVar(raw[i]); const dash = base.match(/^git-(push|send-pack)(\.exe)?$/i);
    if (!/^git(\.exe)?$/i.test(base) && !headVar && !dash) continue;
    i++; const cfg = {}; const text = seg.trim();
    if (!dash) for (; i < words.length && words[i].startsWith('-'); i++) {   // git 전역 옵션 — -c 키=값은 모아 둔다(별칭 · hooksPath · 허용 키)
      const w = words[i];
      if (w === '-c') { const kv = words[++i] || ''; const eq = kv.indexOf('='); cfg[(eq > 0 ? kv.slice(0, eq) : kv).toLowerCase()] = eq > 0 ? kv.slice(eq + 1) : 'true'; }
      else if (/^--config-env(=|$)/.test(w)) { out.push({ text, why: 'git --config-env — 환경 변수로 설정을 들인다(훅 끄기 · 덮기 refspec)' }); if (w === '--config-env') i++; }
      else if (['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(w)) i++;
    }
    let sub = dash ? dash[1].toLowerCase() : words[i]; let args = dash ? words.slice(i) : words.slice(i + 1); const subVar = !dash && isVar(raw[i]);
    if (cfg['core.hookspath'] !== undefined) out.push({ text, why: 'git -c core.hooksPath=… — 하네스 git 훅(pre-push · pre-commit)을 끈다' });
    // 별칭 — 이 명령의 -c alias.x=… 먼저, 그다음 저장된 별칭. '!'로 시작하면 셸 명령이다
    for (let n = 0; n < 3 && sub && !subVar; n++) {
      const a = cfg[`alias.${sub.toLowerCase()}`] ?? aliases[sub]; if (a === undefined) break;
      if (a.startsWith('!')) { if (depth < 3) out.push(...forcePushes(a.slice(1) + ' ' + args.join(' '), opts, depth + 1)); sub = null; break; }
      const aw = a.trim().split(/\s+/); sub = aw[0]; args = [...aw.slice(1), ...args];
    }
    if (!sub) continue;
    const isPush = sub === 'push' || sub === 'send-pack';
    const danger = pushDanger(args, isProtected);
    if (isPush || subVar || headVar) {
      if (isPush) pushSeen = true;
      const bad = Object.keys(cfg).filter((k) => !C_ALLOW.test(k) && !/^alias\./.test(k) && k !== 'core.hookspath');
      if (bad.length && (isPush || subVar)) out.push({ text, why: `push 꼴 명령의 git -c ${bad.join(' · ')} — 허용 키(user.* · core.quotepath · color.* · advice.*) 밖 설정은 덮기 refspec(remote.<x>.push=+…) · mirror를 들일 수 있다` });
    }
    if (isPush) { for (const why of danger) out.push({ text, why }); }
    else if ((headVar || subVar) && danger.some((d) => !/no-verify/.test(d))) out.push({ text, why: `머리나 하위 명령이 변수다 — ${danger[0]}로 읽힌다(보수적 판정)` });
  }
  // 앞 환경 · export · set · $env:로 git 설정 · 저장소를 바꾸고 push(명령 어디든 — 마디가 달라도 같은 셸이다)
  if (depth === 0 && (pushSeen || out.length)) { const m = src.match(ENV_DENY); if (m) out.push({ text: src.trim().slice(0, 120), why: `${m[1]}를 정한 명령의 push — 환경으로 git 설정(core.hooksPath · remote.<x>.push)이나 저장소를 바꿀 수 있다` }); }
  return out;
}
/** push 인자 → 위험 사유 목록 */
function pushDanger(args, isProtected) {
  const why = []; const pos = []; let del = false; let positional = false;
  const VALUED_SHORT = ['-o']; const VALUED_LONG = ['push-option', 'repo', 'receive-pack', 'exec', 'signed', 'recurse-submodules'];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (positional || !a.startsWith('-') || a === '-') { pos.push(a); continue; }
    if (a === '--') { positional = true; continue; }
    if (VALUED_SHORT.includes(a)) { k++; continue; }
    if (a.startsWith('--')) {
      const name = a.slice(2).split('=')[0];
      const d = longDanger(name);
      if (d) why.push(`push ${a} — ${d === name ? '' : `--${d}의 줄임 · `}${DANGER_LONG[d]}`);
      else if ('delete'.startsWith(name) && name.length >= 2 && !'dry-run'.startsWith(name)) del = true;   // --de · --del … (git 접두어)
      else if (!a.includes('=') && VALUED_LONG.some((v) => v.startsWith(name)) && name.length >= 2) k++;
      continue;
    }
    if (/^-[A-Za-z]+$/.test(a)) { if (a.includes('f')) why.push(`push ${a} — -f는 강제 push`); if (a.includes('d')) del = true; }
  }
  const refspecs = pos.slice(1);   // 첫 위치 인자는 원격
  for (const r of refspecs) {
    if (r.startsWith('+')) why.push(`push ${r} — +refspec은 강제 push`);
    const dst = r.includes(':') ? r.slice(r.lastIndexOf(':') + 1) : r; const src = r.includes(':') ? r.slice(0, r.indexOf(':')) : r;
    if ((del || (r.includes(':') && src.replace(/^\+/, '') === '')) && isProtected(dst)) why.push(`push로 보호 ref ${dst}를 지운다`);
  }
  return why;
}

/**
 * git 내부 설정 · 훅 파일을 셸 명령으로 쓰는 꼴(#37 리뷰 P2) — 리다이렉션 · tee · cp 같은 쓰기 대상 추출(writeTargets)이 못 보는
 * 인터프리터(node -e · python -c · perl -e · ruby -e) · PowerShell(Add-Content · Set-Content · Out-File · New-Item · Copy-Item) · cp/mv/ln/install/chmod/rm · sed -i.
 * 명령에 쓰는 도구가 있고 인자 어디든 .git/config · .git/config.worktree · .git/worktrees/<x>/config · .git/hooks/ · ~/.gitconfig · ~/.config/git/config가 나오면 그 경로를 돌려준다.
 * 판정(이 저장소 안인가)은 부르는 쪽이 한다. 읽기(cat · git config --get · ls)는 쓰는 도구가 없어 돌려주지 않는다.
 * 한계: 경로를 실행 중에 만드는 코드(문자열 조립 · 변수)는 못 본다 — 셸 판정은 임의 코드를 다 막지 못한다. 진짜 하한은 서버 쪽 브랜치 보호(work.mjs protect)다
 */
const GIT_INTERNAL = /(?:^|[\s"'=(,:;`])((?:[^\s"'`;|&()]*[\\/])?\.git[\\/](?:config(?:\.worktree)?|hooks(?:[\\/][^\s"'`;|&()]*)?|worktrees[\\/][^\s"'`;|&()\\/]+[\\/]config(?:\.worktree)?)|(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)[\\/](?:\.gitconfig|\.config[\\/]git[\\/]config))(?=$|[\s"'`);,|&])/gi;
const WRITER = /(?:^|[\s;&|(`])(?:(?:node|deno|bun)(?:\.exe)?\s+(?:[^;&|]*\s)?(?:-e|--eval|-p|--print)(?=\s|$)|python[0-9.]*(?:\.exe)?\s+(?:[^;&|]*\s)?-c(?=\s|$)|perl\s+(?:[^;&|]*\s)?-[a-z]*[ei][a-z]*(?=\s|$)|ruby\s+(?:[^;&|]*\s)?-e(?=\s|$)|Add-Content|Set-Content|Out-File|New-Item|Copy-Item|Move-Item|Remove-Item|tee|cp|mv|ln|install|dd|truncate|rm|chmod|sed\s+-i\S*)(?=\s|$)|>|\[(?:System\.)?IO\.(?:File|Directory)\]::|New-Object\s+(?:System\.)?IO\.(?:StreamWriter|FileStream)/i;   // .NET 직접 쓰기([IO.File]::WriteAllText — #40 리뷰 P2)
/** 철자를 정규화한 git 내부 경로인가(.git/./config · .git//config · .git/hooks/../config — #40 리뷰 P2) */
const INTERNAL_NORM = /(^|\/)\.git\/(config(\.worktree)?|hooks(\/.*)?|worktrees\/[^/]+\/config(\.worktree)?)$|^(~|\$home|\$\{home\}|\$env:userprofile|%userprofile%)\/(\.gitconfig|\.config\/git\/config)$/i;
const normPath = (t) => { const p = t.replace(/\\/g, '/'); const lead = p.match(/^(~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)(?=\/)/i)?.[0] || ''; const n = posix.normalize(p.slice(lead.length) || '.'); return lead ? lead + (n.startsWith('/') ? n : '/' + n) : n; };
export function gitInternalWrites(cmd) {
  const s = String(cmd || ''); const paths = [...s.matchAll(GIT_INTERNAL)].map((m) => m[1]);
  // 정규식이 못 맞추는 철자 — 따옴표 · 구분자로 자른 낱말을 posix 정규화해 다시 본다
  for (const tok of s.split(/[\s"'`=,;()|&<>+]+/)) if (/\.git/i.test(tok) && !paths.includes(tok) && INTERNAL_NORM.test(normPath(tok))) paths.push(tok);
  if (!paths.length || !WRITER.test(mask(s))) return [];   // 따옴표 안의 > · 화살표는 쓰기 도구가 아니다(mask)
  return [...new Set(paths)];
}

/**
 * GitHub API로 ref를 덮거나 지우는 꼴(#37 리뷰 P2) — `gh api …/git/refs/…`에 PATCH(ref 옮기기) · DELETE(보호 브랜치 · v* 태그) · force=true,
 * `gh api graphql`의 updateRef · updateRefs(force: true). push를 거치지 않아 pre-push 훅이 못 본다. [{ text, why }]
 */
/**
 * 쓰기 동사의 대상(writeTargets 보조 — 목록은 보조일 뿐, 하한은 판정 쪽의 「.git 언급」 보수 규칙 · #40 리뷰어9):
 * ac/Add-Content · sc/Set-Content · Tee-Object · Out-File(-Path/-FilePath/-LiteralPath 값 · 첫 위치 인자) · copy/xcopy/robocopy/Copy-Item/cp/mv/install/ln(마지막 위치 인자) ·
 * curl(-o/--output) · wget(-O/--output-document · -P/--directory-prefix) · iwr/Invoke-WebRequest/irm/Invoke-RestMethod(-OutFile) · dd(of=)
 */
export function verbTargets(cmd) {
  const out = []; const { segs, subs } = splitShell(String(cmd || ''));
  for (const s of subs) out.push(...verbTargets(s));
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const w = raw.map(dequote);
    const i = skipWrappers(w, 0).i;
    const head = (w[i] || '').split(/[\\/]/).pop().toLowerCase(); const args = w.slice(i + 1);
    const val = (names) => { for (let k = 0; k < args.length; k++) { const a = args[k]; for (const n of names) { if (a.toLowerCase() === n.toLowerCase()) return args[k + 1]; if (a.toLowerCase().startsWith(n.toLowerCase() + '=')) return a.slice(n.length + 1); if (n.length === 2 && a.startsWith(n) && a.length > 2 && !a.startsWith('--')) return a.slice(2); } } return null; };
    const pos = args.filter((a) => !a.startsWith('-'));
    if (/^(ac|add-content|sc|set-content|tee-object|out-file)$/.test(head)) { const v = val(['-Path', '-FilePath', '-LiteralPath']) ?? pos[0]; if (v) out.push(v); }
    else if (/^(copy|xcopy|robocopy|copy-item|move-item|cp|mv|install|ln|move)(\.exe)?$/.test(head)) { const v = val(['-Destination']) ?? pos[pos.length - 1]; if (v && pos.length >= 2) out.push(v); }
    else if (/^curl(\.exe)?$/.test(head)) { const v = val(['-o', '--output']); if (v) out.push(v); }
    else if (/^wget(\.exe)?$/.test(head)) { const v = val(['-O', '--output-document']) ?? val(['-P', '--directory-prefix']); if (v) out.push(v); }
    else if (/^(iwr|invoke-webrequest|irm|invoke-restmethod)$/.test(head)) { const v = val(['-OutFile']); if (v) out.push(v); }
    else if (/^dd(\.exe)?$/.test(head)) { const o = args.find((a) => /^of=/.test(a)); if (o) out.push(o.slice(3)); }
  }
  return out;
}
/** 명령에 나오는 .git 경로 언급(.git 마디를 가진 낱말 — .github · .gitignore 등은 아님). 판정 쪽이 풀어 이 저장소 안이거나 못 풀면(변수) 보수 거부 */
export function gitMentions(cmd) {
  const out = []; const run = new Set(execScripts(cmd).map((p) => p.replace(/\\/g, '/')));
  for (const tok of String(cmd || '').split(/[\s"'`=,;()|&<>]+/)) { const t = tok.replace(/^[+@]/, ''); if (/(^|[\\/])\.git([\\/]|$)/i.test(t) && !run.has(t.replace(/\\/g, '/'))) out.push(t); }
  return [...new Set(out)];
}
/** 실행만 하는 프로그램 · 스크립트 경로 — 마디 머리(경로로 부른 프로그램)와 인터프리터(node · python · deno · bun · bash · sh · pwsh -File · ruby · perl)의 첫 위치 인자.
 *  쓰기 대상이 아니다(#40 후속 오탐 — `node .git/agentteam/bin/team.mjs inbox 2>&1`이 git 폴더 쓰기로 거부됐다: 팀 도구가 저장소 .git 안에 산다) */
/** 따옴표 친 구분자 heredoc(<<'EOF' · <<"EOF")의 본문을 뺀다 — 셸이 본문을 펼치지 않으니($( ) · 백틱 · .git 글자는 문서 내용일 뿐) 판정에서 뺀다(#40 후속 오탐 — 마크다운 `코드`가 명령 치환으로 읽혀 문서 쓰기가 거부됐다).
 *  본문을 셸 · 인터프리터가 실행하는 꼴(bash <<'EOF' · cat <<'EOF' | python …)은 heredocRunners가 따로 꺼내 판정한다(#46 리뷰 P1 — 한 층에서). 따옴표 없는 <<EOF 본문은 셸이 펼치니 그대로 둔다 */
export function stripQuotedHeredocs(cmd) {
  return String(cmd || '').replace(/^([^\n]*?)<<-?[ \t]*(['"])([A-Za-z_][\w-]*)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\n|$)/gm, (m, before, q, tag, after) => `${before}<<${q}${tag}${q}${after}\n${tag}`);
}
/** 셸 · 인터프리터가 실행하는 heredoc 본문 — [{ runner(셸이면 'shell'), body }] (#46 리뷰 P1 — cat <<'EOF' | bash 본문이 .git/config를 썼다) */
export function heredocRunners(cmd) {
  const out = [];
  for (const m of String(cmd || '').matchAll(/^([^\n]*?)<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\n|$)/gm)) {
    const [, before, , , after, body] = m; const pipeTo = after.includes('|') ? after.slice(after.indexOf('|') + 1) : '';
    const name = ((before.match(/(?:^|[\s;&|(])(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd|node|python[0-9.]*|perl|ruby|deno|bun|php|lua|awk|eval|source)(?:\.exe)?(?:\s|$)/i) || pipeTo.match(/^\s*(?:\S+\s+)*?(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd|node|python[0-9.]*|perl|ruby|deno|bun|php|lua|awk|xargs)(?:\.exe)?(?:\s|$)/i) || [])[1] || '').toLowerCase();
    if (name) out.push({ runner: /^(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd|eval|source|xargs)$/.test(name) ? 'shell' : name, body });
  }
  // here-string(<<<) — sh -s <<< '…' · bash <<< "…" · python - <<< '…'도 본문이 실행 코드다(#46 재확인 P1)
  for (const m of String(cmd || '').matchAll(/(?:^|[;&|(\n]\s*)([^;&|\n]*?)<<<\s*("(?:\\.|[^"\\])*"|'[^']*'|\S+)/g)) {
    const name = ((m[1].match(/(?:^|\s)(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd|node|python[0-9.]*|perl|ruby|deno|bun|php|lua|awk|eval|source)(?:\.exe)?(?:\s|$)/i) || [])[1] || '').toLowerCase();
    if (name) out.push({ runner: /^(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd|eval|source)$/.test(name) ? 'shell' : name, body: unq(m[2]) });
  }
  return out;
}
/**
 * 중첩 셸의 안쪽 문자열(#46 리뷰 P1 — bash -c '… > .git/config'의 안쪽은 따옴표라 가려져 판정을 넘었다):
 * bash · sh · zsh · dash · ksh -c · cmd /c · /k · pwsh · powershell -Command · -c · eval · xargs sh -c. → [{ inner, encoded, unresolved }]
 * -EncodedCommand(-enc · -e …)는 encoded(풀지 않고 거부) · 안쪽이 변수 · 명령 치환 하나뿐이면 unresolved(거부)
 */
export function nestedShells(cmd) {
  const out = []; const { segs, subs } = splitShell(String(cmd || ''));
  for (const s of subs) out.push(...nestedShells(s));
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const w = raw.map(dequote);
    let i = skipWrappers(w, 0).i; if (/^xargs$/i.test(w[i] || '')) { i++; while (w[i] && w[i].startsWith('-')) i++; }
    const head = (w[i] || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, ''); if (!head) continue;
    // 낱말 하나가 통째로 따옴표면 안쪽 따옴표를 살리고(unq), 따옴표 조각을 이어 붙인 낱말('a '"b")은 셸처럼 합친다(dequote — #46 재확인 P2)
    const piece = (t) => (/^(["'])[\s\S]*\1$/.test(t) && !t.slice(1, -1).includes(t[0]) ? unq(t) : dequote(t));
    if (head === 'eval') { out.push({ inner: raw.slice(i + 1).map(piece).join(' '), encoded: false, unresolved: false }); continue; }
    if (head === 'find') {   // find … -exec/-execdir/-ok <명령> … ; | + — 안쪽 명령을 같은 판정으로(머리가 변수면 거부 · #46 재확인 P2)
      for (let k = i + 1; k < raw.length; k++) { if (!/^-(exec|execdir|ok|okdir)$/.test(w[k])) continue; const end = raw.findIndex((t, n) => n > k && /^(\\?;|\+)$/.test(dequote(t)) || n > k && t === '\\;'); const body = raw.slice(k + 1, end < 0 ? raw.length : end).map(piece); out.push({ inner: body.join(' ').replace(/\{\}/g, 'FILE'), encoded: false, unresolved: /^\$/.test(body[0] || '') || !body.length }); k = end < 0 ? raw.length : end; }
      continue;
    }
    if (!/^(bash|sh|zsh|dash|ksh|cmd|pwsh|powershell)$/.test(head)) continue;
    for (let k = i + 1; k < raw.length; k++) {
      const a = dequote(raw[k]);
      if (/^-(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedcommand)$/i.test(a) && /^(pwsh|powershell)$/.test(head)) { out.push({ inner: raw[k + 1] || '', encoded: true, unresolved: false }); break; }
      if ((/^(bash|sh|zsh|dash|ksh)$/.test(head) && /^-[a-z]*c[a-z]*$/i.test(a)) || (head === 'cmd' && /^\/[ck]$/i.test(a)) || (/^(pwsh|powershell)$/.test(head) && /^-(c|command|com|comm|comma|comman)$/i.test(a))) {
        const inner = raw.slice(k + 1).map(piece).join(' ');
        out.push({ inner, encoded: false, unresolved: /^\s*(\$\{?\w+\}?|\$\(.*\)|`.*`|%\w+%)\s*$/.test(inner) || !inner.trim() });
        break;
      }
    }
  }
  return out;
}
export function execScripts(cmd) {
  const out = []; const { segs, subs } = splitShell(String(cmd || ''));
  for (const s of subs) out.push(...execScripts(s));
  for (const seg of segs) {
    const w = (seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []).map(dequote); const i = skipWrappers(w, 0).i; const head = w[i]; if (!head) continue;
    const name = head.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
    if (/[\\/]/.test(head) && !/^(node|python[0-9.]*|deno|bun|bash|sh|zsh|pwsh|powershell|ruby|perl)$/.test(name)) { out.push(head); continue; }
    if (!/^(node|python[0-9.]*|deno|bun|bash|sh|zsh|pwsh|powershell|ruby|perl)$/.test(name)) continue;
    const args = w.slice(i + 1);
    if (args.some((a) => /^(-e|--eval|-p|--print|-c|-Command|-EncodedCommand)$/i.test(a))) continue;   // 문자열 코드 — 스크립트 파일이 아니다
    for (let k = 0; k < args.length; k++) { const a = args[k]; if (/^-File$/i.test(a)) { if (args[k + 1]) out.push(args[k + 1]); break; } if (/^(run|x)$/.test(a) && (name === 'deno' || name === 'bun')) continue; if (/^-(r|-require|-import|-loader|m)$/.test(a)) { k++; continue; } if (a.startsWith('-')) continue; out.push(a); break; }
  }
  return out;
}
/** 명령에 쓰기 요소가 있는가 — 리다이렉션 · 쓰기 동사 · 인터프리터 · .NET 쓰기(보수 판정의 앞 조건). &N · /dev/null · $null · nul로 가는 리다이렉션은 쓰기가 아니다(#40 후속 — 2>&1이 쓰기로 읽혔다) */
export const hasWriter = (cmd) => { const s = String(cmd || ''); const m = mask(s).replace(/\d?>>?\s*(&\d|\/dev\/(null|stderr|stdout)|\$null|nul)(?=\s|$|[;|&)])/gi, ' '); return writeTargets(s).length > 0 || verbTargets(s).length > 0 || WRITER.test(m) || /\b(ac|sc|Tee-Object|copy|xcopy|robocopy|printf|echo)\b[^|;&]*>/i.test(m); };

export function ghRefWrites(cmd, opts = {}) {
  const isProtected = opts.protectedRe || DEFAULT_PROTECTED; const out = [];
  const { segs, subs } = splitShell(String(cmd || ''));
  for (const sub of subs) out.push(...ghRefWrites(sub, opts));
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const words = raw.map(dequote);
    let i = 0; while (words[i] && (/^[A-Za-z_]\w*=/.test(words[i]) || /^(env|command|exec|sudo)$/i.test(words[i]))) i++;
    // HTTP 도구로 같은 API를 직접 부르는 꼴(#40 리뷰 P2) — curl · wget · Invoke-RestMethod · Invoke-WebRequest(irm · iwr)
    const httpHead = (words[i] || '').split(/[\\/]/).pop();
    if (/^(curl|wget|Invoke-RestMethod|Invoke-WebRequest|irm|iwr)(\.exe)?$/i.test(httpHead)) {
      const url = words.slice(i + 1).find((w) => /\/git\/refs?\//.test(w)); if (!url) continue;
      let method = ''; for (let k = i + 1; k < words.length; k++) { const w = words[k]; if (/^(-X|--request|-Method)$/i.test(w)) method = String(words[k + 1] || '').toUpperCase(); else if (/^-X[A-Za-z]+$/.test(w)) method = w.slice(2).toUpperCase(); else if (/^--request=/.test(w)) method = w.slice(10).toUpperCase(); }
      const force = /["']?force["']?\s*[:=]\s*["']?true/i.test(seg); const text = seg.trim();
      const ref = (url.match(/\/git\/refs?\/([^?\s"']+)/) || [])[1] || ''; const full = /^(heads|tags)\//.test(ref) ? `refs/${ref}` : ref;
      if (force || method === 'PATCH') out.push({ text, why: `${httpHead} ${method || ''} …/git/refs — 원격 ref를 덮는다(push · pre-push를 거치지 않는다)` });
      else if (method === 'DELETE' && (isProtected(full.replace(/^refs\/heads\//, '')) || /^refs\/tags\/v\d/.test(full))) out.push({ text, why: `${httpHead} DELETE …/git/refs — 보호 ref를 지운다` });
      continue;
    }
    if (!/^gh(\.exe)?$/i.test((words[i] || '').split(/[\\/]/).pop()) || words[i + 1] !== 'api') continue;
    const rest = words.slice(i + 2); const text = seg.trim();
    let method = ''; const fields = []; let endpoint = '';
    for (let k = 0; k < rest.length; k++) {
      const w = rest[k];
      if (w === '-X' || w === '--method') method = String(rest[++k] || '').toUpperCase();
      else if (/^--method=/.test(w)) method = w.slice(9).toUpperCase();
      else if (/^-X[A-Za-z]+$/.test(w)) method = w.slice(2).toUpperCase();
      else if (['-f', '-F', '--field', '--raw-field'].includes(w)) fields.push(String(rest[++k] || ''));
      else if (/^--(raw-)?field=/.test(w)) fields.push(w.replace(/^--(raw-)?field=/, ''));
      else if (['-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--hostname', '-p', '--preview', '--cache'].includes(w)) k++;
      else if (!w.startsWith('-') && !endpoint) endpoint = w;
    }
    const force = fields.some((f) => /^force=(true|1)$/i.test(f)) || /["']?force["']?\s*:\s*true/i.test(seg);
    if (/^graphql$/i.test(endpoint)) { if (/updateRefs?\b/.test(seg) && force) out.push({ text, why: 'gh api graphql updateRef(s) force — 원격 ref를 덮는다' }); continue; }
    const m = endpoint.match(/(?:^|\/)git\/refs?\/(.+)$/); if (!m) continue;
    const ref = m[1].replace(/^refs\//, ''); const full = /^(heads|tags)\//.test(ref) ? `refs/${ref}` : ref;
    if (force) out.push({ text, why: `gh api ${endpoint} force=true — 원격 ref를 덮는다` });
    else if (method === 'PATCH') out.push({ text, why: `gh api -X PATCH ${endpoint} — 원격 ref를 옮긴다(push · pre-push를 거치지 않는다)` });
    else if (method === 'DELETE' && isProtected(full.replace(/^refs\/heads\//, ''))) out.push({ text, why: `gh api -X DELETE ${endpoint} — 보호 ref를 지운다` });
    else if (method === 'DELETE' && /^refs\/tags\/v\d/.test(full)) out.push({ text, why: `gh api -X DELETE ${endpoint} — 보호 태그를 지운다` });
  }
  return out;
}

/**
 * base 참조를 로컬에서 옮기는 꼴(#49 리뷰 P2) — 정본 판단(「지금 판」 = base 참조의 조상)을 속일 수 있다:
 * `git update-ref <base 참조>` · `update-ref --stdin`(대상을 모름) · `branch -f|--force <base>` · `branch -m|-M|-c|-C … <base>`(덮어 이름 바꾸기 · 복사) ·
 * `checkout -B <base>` · `switch -C|--force-create <base>` · `fetch <출처> <src>:<base 참조>`(src가 base가 아니면 — 예 `fetch . HEAD~40:refs/remotes/origin/main`).
 * #58 리뷰 P2 — 같은 결과의 다른 길: `push <로컬 출처(. · 경로)> X:<base>` · `symbolic-ref <base 참조> …` · `update-ref HEAD`(지금 브랜치가 보호 이름이거나 모름 — opts.headBranch) ·
 *   `remote set-url|rename|remove origin` · `config remote.<r>.url|fetch …`(origin을 가짜로 바꾼 뒤 진짜 fetch) · fetch는 로컬 출처 · 다른 원격(`fetch x main:refs/remotes/origin/main`)이면 거부.
 * base 참조 = refs/heads/<보호 이름> · refs/remotes/<원격>/<보호 이름>. [{ text, why }]
 */
export function baseRefMoves(cmd, opts = {}) {
  const isProtected = opts.protectedRe || DEFAULT_PROTECTED; const out = [];
  const { segs, subs } = splitShell(String(cmd || ''));
  for (const sub of subs) out.push(...baseRefMoves(sub, opts));
  const localSrc = (r) => r === '.' || /^(\.{1,2}([\\/]|$)|\/|~|[A-Za-z]:[\\/]|file:)/i.test(r || '');   // 이 저장소 · 로컬 경로를 출처로
  const baseRef = (r) => { const m = String(r || '').replace(/^\+/, '').match(/^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/); return m && isProtected(m[1]) ? m[1] : ''; };
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const words = raw.map(dequote);
    let i = skipWrappers(words, 0).i; if (!/^git(\.exe)?$/i.test((words[i] || '').split(/[\\/]/).pop())) continue;
    for (i++; i < words.length && words[i].startsWith('-'); i++) if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(words[i])) i++;
    const sub = words[i]; const args = words.slice(i + 1); const text = seg.trim(); const pos = args.filter((a) => !a.startsWith('-'));
    if (sub === 'update-ref') {
      if (args.includes('--stdin')) out.push({ text, why: 'git update-ref --stdin — 어떤 참조를 옮기는지 알 수 없다' });
      else if (pos[0] === 'HEAD' && !args.includes('--no-deref')) { const hb = opts.headBranch; if (hb == null || isProtected(hb)) out.push({ text, why: `git update-ref HEAD — 지금 브랜치(${hb == null ? '모름' : hb})를 옮긴다` }); }
      else { const r = pos[0]; if (baseRef(r)) out.push({ text, why: `git update-ref ${r} — base 참조를 로컬에서 옮긴다(정본 판단을 속일 수 있다)` }); }
    } else if (sub === 'branch') {
      const force = args.some((a) => a === '-f' || a === '--force'); const mv = args.some((a) => /^-[mMcC]$/.test(a) || /^--(move|copy)$/.test(a));
      const target = mv ? pos[pos.length - 1] : pos[0];
      if ((force || (mv && args.some((a) => /^-[MC]$/.test(a) || a === '--force'))) && target && isProtected(target)) out.push({ text, why: `git branch ${force ? '-f' : '-M/-C'} ${target} — base 브랜치를 다른 커밋으로 옮긴다` });
    } else if (sub === 'checkout' || sub === 'switch') {
      const k = args.findIndex((a) => (sub === 'checkout' && a === '-B') || (sub === 'switch' && (a === '-C' || a === '--force-create')));
      if (k >= 0 && args[k + 1] && isProtected(args[k + 1])) out.push({ text, why: `git ${sub} ${args[k]} ${args[k + 1]} — base 브랜치를 다시 세운다` });
    } else if (sub === 'fetch') {
      const remote = pos[0] || '';
      for (const spec of pos.slice(1)) {
        const [src, dst] = spec.replace(/^\+/, '').split(':'); if (dst === undefined) continue;
        const b = baseRef(dst); if (!b) continue;
        const srcName = String(src || '').replace(/^refs\/heads\//, ''); const rm = dst.replace(/^\+/, '').match(/^refs\/remotes\/([^/]+)\//);
        if (localSrc(remote) || srcName !== b || (rm && rm[1] !== remote)) out.push({ text, why: `git fetch ${remote} ${spec} — base 참조(${dst})에 다른 것(${localSrc(remote) ? '로컬 출처' : rm && rm[1] !== remote ? '다른 원격' : src || '빈 출처'})을 넣는다` });
      }
    } else if (sub === 'push') {
      const remote = pos[0] || '';
      if (localSrc(remote)) for (const spec of pos.slice(1)) {
        const dst = spec.replace(/^\+/, '').split(':').pop(); const b = baseRef(dst) || (!dst.startsWith('refs/') && isProtected(dst) ? dst : '');
        if (b) out.push({ text, why: `git push ${remote} ${spec} — 자기 저장소에 push해 base 참조를 옮긴다` });
      }
    } else if (sub === 'symbolic-ref') {
      if (pos.length >= 2 && baseRef(pos[0])) out.push({ text, why: `git symbolic-ref ${pos[0]} ${pos[1]} — base 참조를 다른 ref로 돌린다` });
    } else if (sub === 'remote') {
      const act = pos[0];
      if ((act === 'set-url' && !args.includes('--push')) || ((act === 'rename' || act === 'remove' || act === 'rm') && pos[1] === 'origin')) out.push({ text, why: `git remote ${act} ${pos[1] || ''} — 원격을 바꾸면 fetch가 가짜 base 참조를 받는다` });
    } else if (sub === 'config') {
      const k = pos.find((a) => /^remote\.[^.]+\.(url|fetch)$/i.test(a)); const n = k ? pos.indexOf(k) : -1;
      if (k && (pos.length > n + 1 || args.some((a) => /^--(unset|unset-all|add|replace-all|remove-section|rename-section)$/.test(a)))) out.push({ text, why: `git config ${k} — 원격 주소 · refspec을 바꾸면 fetch가 가짜 base 참조를 받는다` });
    }
  }
  return out;
}

/** 감싸는 명령을 건너뛴다(#43 리뷰 — timeout · nice -n · stdbuf가 git을 가렸다) — env/VAR=값(모아 둠) · command · exec · sudo(-u 사용자) · nohup · time ·
 *  nice(-n N · -N) · timeout(옵션 · 시간) · stdbuf(-oL · -o L) · ionice(-c N · -n N) · xargs(-I · -n · -P 값) · builtin. → { i, env } */
export function skipWrappers(words, i = 0) {
  const env = {}; const VALUED = { sudo: ['-u', '-g', '-C'], nice: ['-n'], ionice: ['-c', '-n', '-p'], stdbuf: ['-o', '-e', '-i'], xargs: ['-I', '-n', '-P', '-L', '-s', '-d', '-E'], env: ['-u', '-C', '-S'], timeout: ['-s', '-k', '--signal', '--kill-after'] };
  for (;;) {
    const w = words[i]; if (w === undefined) return { i, env };
    const m = w.match(/^([A-Za-z_]\w*)=(.*)$/); if (m) { env[m[1]] = m[2]; i++; continue; }
    const name = w.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
    if (!/^(env|command|exec|sudo|nohup|time|nice|timeout|stdbuf|ionice|xargs|builtin|chrt|taskset)$/.test(name)) return { i, env };
    i++;
    while (words[i] !== undefined && (words[i].startsWith('-') || (name === 'env' && /^[A-Za-z_]\w*=/.test(words[i])))) {
      const o = words[i]; const em = o.match(/^([A-Za-z_]\w*)=(.*)$/); if (em) { env[em[1]] = em[2]; i++; continue; }
      i += (VALUED[name] || []).includes(o) ? 2 : 1;
    }
    if (name === 'timeout' && /^\d/.test(words[i] || '')) i++;   // 시간
    if ((name === 'chrt' || name === 'taskset') && /^\S+$/.test(words[i] || '')) i++;
  }
}

/**
 * git이 파일 · 폴더를 쓰는 대상(O64) · 작업 트리 · git 폴더를 바꾸는 값(#43 리뷰 P1) · 코어를 되돌리는 pathspec(#43 리뷰 P2).
 * [{ kind: 'output'|'worktree'|'gitdir'|'restore', path, cwd(-C · cd 단계), why, wholeTree? }]. 판정은 guard-scratch judgeGitOutput.
 *   output: 모든 하위 명령의 --output(접두어) · format-patch -o/--output-directory · archive -o · bundle create · worktree add/move · clone <폴더> · init <폴더> · config --file(쓰기)
 *   worktree: --work-tree · GIT_WORK_TREE(앞 환경 · export) · -c core.worktree / gitdir: --git-dir · GIT_DIR · --separate-git-dir
 *   restore: checkout · restore · reset의 pathspec(코어 · 전체 트리를 되돌리는가)
 */
export function gitOutputTargets(cmd, depth = 0) {
  const out = []; const { segs, subs } = splitShell(String(cmd || ''));
  if (depth < 3) for (const s of subs) out.push(...gitOutputTargets(s, depth + 1));
  const SHELL = /^(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(\.exe)?$/i;
  const steps = []; const exported = {};
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const words = raw.map(dequote);
    // export X=… · set X=… · $env:X=… — 같은 셸의 다음 마디에 남는다
    for (const m of seg.matchAll(/(?:^|\s)(?:export\s+|set\s+|\$env:)(GIT_DIR|GIT_WORK_TREE)\s*=\s*("[^"]*"|'[^']*'|[^\s;&|]+)/gi)) exported[m[1].toUpperCase()] = dequote(m[2]);
    const sw = skipWrappers(words, 0); let i = sw.i;
    const head = words[i]; if (head === undefined) continue; const base = head.split(/[\\/]/).pop();
    if (/^(cd|pushd|Set-Location|sl|chdir)$/i.test(head) && words[i + 1]) { steps.push(words[i + 1]); continue; }
    if (SHELL.test(base) || head === 'eval') {
      const k = raw.findIndex((w, n) => n > i && /^(-c|-Command|\/c)$/i.test(dequote(w)));
      const inner = head === 'eval' ? raw.slice(i + 1).map(unq).join(' ') : k > 0 ? raw.slice(k + 1).map(unq).join(' ') : '';
      if (inner && depth < 3) for (const t of gitOutputTargets(inner, depth + 1)) out.push({ ...t, cwd: [...steps, ...t.cwd] });
      continue;
    }
    if (!/^git(\.exe)?$/i.test(base)) continue;
    const st = [...steps]; const text = seg.trim(); i++;
    const env = { ...exported, ...sw.env };
    const push = (kind, path, why, extra = {}) => { if (path && path !== '-') out.push({ kind, path, cwd: st, why, text, ...extra }); };
    if (env.GIT_WORK_TREE) push('worktree', env.GIT_WORK_TREE, 'GIT_WORK_TREE');
    if (env.GIT_DIR) push('gitdir', env.GIT_DIR, 'GIT_DIR');
    for (; i < words.length && words[i].startsWith('-'); i++) {
      const w = words[i]; const eq = w.indexOf('='); const name = eq > 0 ? w.slice(0, eq) : w; const val = () => (eq > 0 ? w.slice(eq + 1) : words[++i]);
      if (name === '-C') st.push(words[++i]);
      else if (name === '--work-tree') push('worktree', val(), 'git --work-tree');
      else if (name === '--git-dir') push('gitdir', val(), 'git --git-dir');
      else if (name === '-c') { const kv = words[++i] || ''; const e2 = kv.indexOf('='); if (e2 > 0 && kv.slice(0, e2).toLowerCase() === 'core.worktree') push('worktree', kv.slice(e2 + 1), 'git -c core.worktree'); }
      else if (['--namespace', '--exec-path', '--config-env'].includes(name) && eq < 0) i++;
    }
    const sub = words[i]; const args = words.slice(i + 1); if (!sub) continue;
    const add = (path, why) => push('output', path, `git ${sub} ${why}`);
    const pos = []; let dashdash = -1;
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '--') { dashdash = pos.length; pos.push(...args.slice(k + 1)); break; }
      const long = a.match(/^--([a-z-]+)(?:=(.*))?$/);
      if (long) {
        const [, name, val] = long; const v = () => (val !== undefined ? val : args[++k]);
        if (name.length >= 2 && 'output'.startsWith(name) && name !== 'o') add(v(), '--output');   // --ou · --out · --outp …(git 접두어)
        else if (sub === 'format-patch' && name.length >= 8 && 'output-directory'.startsWith(name)) add(v(), '--output-directory');
        else if (name === 'separate-git-dir') push('gitdir', v(), `git ${sub} --separate-git-dir`);
        else if (name === 'source' && (sub === 'restore')) { pos.sourceGiven = true; if (val === undefined) k++; }
        else if (sub === 'checkout-index' && name === 'prefix') add(v(), '--prefix');   // 경로 앞에 붙여 쓴다 — 저장소 밖에 파일이 생겼다(#43 리뷰 P1)
        else if (sub === 'checkout-index' && name === 'temp') add('.', '--temp');   // 작업 폴더에 임시 파일
        else if ((sub === 'restore' && (name === 'staged')) ) pos.staged = true;
        else if ((sub === 'restore' && (name === 'worktree')) ) pos.worktree = true;
        else if (sub === 'reset' && ['hard', 'merge', 'keep'].includes(name)) pos.hard = true;
        else if (sub === 'read-tree' && name === 'reset') pos.rtReset = true;
        else if (['-b', '-B', '--reason', '--orig', '--depth', '--branch', '--origin', '--template', '--reference', '--config', '--prefix', '--format', '--remote', '--exec', '-c', '--file', '--blob', '--type', '--default', '--comment'].includes(`--${name}`) && val === undefined) k++;
        continue;
      }
      if (a === '-o' && (sub === 'format-patch' || sub === 'archive')) { add(args[++k], '-o'); continue; }
      if (/^-o.+/.test(a) && (sub === 'format-patch' || sub === 'archive')) { add(a.slice(2), '-o'); continue; }
      if (sub === 'restore' && /^-[SWs]+$/.test(a) && a !== '-s') { if (a.includes('S')) pos.staged = true; if (a.includes('W')) pos.worktree = true; if (a.includes('s')) { pos.sourceGiven = true; k++; } continue; }   // 묶은 짧은 옵션(-SW · -Ss)
      if (sub === 'checkout-index' && /^-[a-z]*f[a-z]*$/.test(a)) { pos.force = true; if (a.includes('a')) pos.all = true; continue; }
      if (sub === 'checkout-index' && /^-[a-z]*a[a-z]*$/.test(a)) { pos.all = true; continue; }
      if (sub === 'read-tree' && a === '-u') { pos.rtUpdate = true; continue; }
      if (sub === 'read-tree' && a === '-m') { pos.rtReset = true; continue; }
      if (sub === 'restore' && a === '-s') { pos.sourceGiven = true; k++; continue; }
      if (sub === 'restore' && /^-s.+/.test(a)) { pos.sourceGiven = true; continue; }
      if ((sub === 'worktree' && ['-b', '-B', '--reason'].includes(a)) || (sub === 'clone' && ['-b', '-o', '-c', '-u', '-j'].includes(a)) || (sub === 'config' && ['-f', '--file', '--blob', '--type'].includes(a)) || (sub === 'checkout' && ['-b', '-B', '--orphan'].includes(a))) { k++; continue; }
      if (a.startsWith('-')) continue;
      pos.push(a);
    }
    if (sub === 'bundle' && pos[0] === 'create') add(pos[1], 'create');
    if (sub === 'worktree' && pos[0] === 'add') add(pos[1], 'add');
    if (sub === 'worktree' && pos[0] === 'move') add(pos[2], 'move');
    if (sub === 'clone') add(pos[1] ?? (pos[0] || '').replace(/[\\/]+$/, '').split(/[\\/:]/).pop().replace(/\.git$/, ''), '<폴더>');
    if (sub === 'init') add(pos[0] ?? '.', '<폴더>');
    if (sub === 'config') for (const w of gitConfigWrites(seg)) if (w.scope === 'file' && w.file) add(w.file, '--file');
    // checkout · restore · reset의 pathspec — 코어 경로 · 다른 판에서 전체 트리를 되돌리는가
    // 작업 트리 전체를 다른 판으로 — reset --hard/--merge/--keep <판> · read-tree -u --reset|-m <판>: 대상 판의 코어가 지금과 다를 때만 판정 쪽이 거부(#43 리뷰 P2 · 오탐 피함)
    if (sub === 'reset' && pos.hard && dashdash !== 0) push('revreset', pos[0] ?? 'HEAD', 'git reset --hard');   // 판이 없으면 HEAD — HEAD를 먼저 옛판으로 옮긴 꼴을 작업 트리 대비로 잡는다(#43 재확인 3)
    if (sub === 'read-tree' && pos.rtUpdate && pos.rtReset && pos.length) push('revreset', pos[pos.length - 1], 'git read-tree -u');
    // checkout-index -f: 색인의 판으로 작업 트리를 덮는다 — 코어 pathspec · -a(전체)는 다른 판으로 되돌리기와 같이 본다(#43 재확인 2 P2)
    if (sub === 'checkout-index' && pos.force) { if (pos.all) push('restore', '.', 'git checkout-index -a -f', { source: true }); for (const p of pos) push('restore', p, 'git checkout-index -f', { source: true }); }
    // restore --staged(작업 트리 아님)는 색인만 — 다른 판(-s)이 없으면 코어를 바꾸지 않는다(#43 리뷰 P3 오탐). -s <옛판>이 있으면 커밋에 옛 코어가 들어가니 본다(재확인 2 P2)
    if (['checkout', 'restore', 'reset'].includes(sub) && !(sub === 'reset' && pos.hard && dashdash < 0) && !(sub === 'restore' && pos.staged && !pos.worktree && !pos.sourceGiven)) {
      let specs, source;
      if (sub === 'restore') { specs = pos; source = Boolean(pos.sourceGiven); }
      else if (dashdash >= 0) { specs = pos.slice(dashdash); source = dashdash > 0; }
      else { specs = pos.slice(1); source = pos.length > 1; if (sub === 'checkout' && pos.length === 1 && /[\\/.]/.test(pos[0])) { specs = pos; source = false; } }
      for (const p of specs) push('restore', p, `git ${sub}`, { source });
    }
  }
  return out;
}

if (process.argv[1] && /write-targets\.mjs$/.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const w = writeTargets('node x.mjs > .tmp-out.log 2>&1; echo hi | tee -a app/build.log; cp a b.txt; mkdir -p .scratch/s; Out-File -FilePath C:\\x\\y.log; cat > docs/a.md <<EOF; echo x>src/b.ts');
  const d = destructiveTargets('rm -rf dist src/x.ts; sed -i s/a/b/ src/y.ts; mv src/z.ts src/w.ts');
  const okW = JSON.stringify([...w].sort()) === JSON.stringify(['.tmp-out.log', 'app/build.log', 'b.txt', '.scratch/s', 'C:\\x\\y.log', 'docs/a.md', 'src/b.ts'].sort());
  const okD = JSON.stringify([...d].sort()) === JSON.stringify(['dist', 'src/x.ts', 'src/y.ts', 'src/z.ts'].sort());
  const okF = FORBIDDEN_RE.test('git commit -m x') && FORBIDDEN_RE.test('npm install lodash') && !FORBIDDEN_RE.test('npm install') && !FORBIDDEN_RE.test('git status') && !FORBIDDEN_RE.test('node .harness/scripts/lint.mjs');
  // 실증 O26 — 따옴표 안의 화살표 · 비교 연산은 쓰기가 아니다 / 따옴표로 감싼 리다이렉션 대상은 그대로 잡는다
  const q = [
    ['node -e "setInterval(()=>{},1000)" arg', []], ["node -e 'const f = (a) => a > 1'", []], ['node -e "if (a > b) x()"', []],
    // 따옴표 밖의 => 는 진짜 리다이렉션(bash가 파일을 만든다) · 따옴표 밖 이스케이프는 따옴표를 열지 않는다(리뷰 P1 · P3)
    ['x=>y1', ['y1']], ['echo hi=>y2', ['y2']], ['echo \\" > y3 "x"', ['y3']],
    ['node -e "console.log(\\"a > b\\")" > out.log', ['out.log']], ['echo "x" > "my file.log"', ['my file.log']], ["echo hi >'q.log'", ['q.log']], ['node -e "touch x" && touch real.txt', ['real.txt']],
  ];
  const badQ = q.filter(([c, want]) => JSON.stringify(writeTargets(c)) !== JSON.stringify(want));
  for (const [c, want] of badQ) console.error(`FAIL ${c}: want ${JSON.stringify(want)} got ${JSON.stringify(writeTargets(c))}`);
  // git config 쓰기(O45) — [명령, 기대(쓰기마다 'scope@폴더 단계>…|gd=git-dir|f=파일')]
  const gc = [
    ['git config user.name reviewer', ['repo@']], ['git config --local user.email r@x', ['repo@']], ['git config --global user.name r', ['global@']],
    ['git config --unset user.name', ['repo@']], ['git config set user.name r', ['repo@']], ['git config -e', ['repo@']],
    ['git -C /tmp/clone config user.name t', ['repo@/tmp/clone']], ['cd "D:/x y" && git config user.name t', ['repo@D:/x y']],
    ['git config -f other.cfg a.b c', ['file@|f=other.cfg']], ['git status; git config core.autocrlf false', ['repo@']], ['GIT_X=1 git config a.b c', ['repo@']],
    // 리뷰 delta 우회 꼴 — 모두 쓰기로 읽고 대상을 드러낸다
    ['git config -f .git/config user.name x', ['file@|f=.git/config']], ['git config --file ~/.gitconfig user.name x', ['file@|f=~/.gitconfig']], ['git config --file=/r/.git/config a b', ['file@|f=/r/.git/config']],
    ['cd /tmp && GIT_DIR=/r/.git git config user.name x', ['repo@/tmp|gd=/r/.git']], ['git --git-dir=/r/.git config user.name x', ['repo@|gd=/r/.git']], ['git --git-dir /r/.git config a b', ['repo@|gd=/r/.git']],
    ['git -C /r/docs -C .. config user.name x', ['repo@/r/docs>..']],
    ['/usr/bin/git config user.name x', ['repo@']], ['git.exe config user.name x', ['repo@']], ['"C:/Program Files/Git/cmd/git.exe" config a b', ['repo@']],
    ['env git config user.name x', ['repo@']], ['env -u X GIT_DIR=/r/.git git config a b', ['repo@|gd=/r/.git']], ['command git config user.name x', ['repo@']], ['& git config a b', ['repo@']],
    ['(git config user.name x)', ['repo@']], ['echo $(git config user.name x)', ['repo@']], ['echo `git config user.name x`', ['repo@']],
    ['echo "$(git config user.name x)"', ['repo@']], ['echo "`git config a b`"', ['repo@']], ["echo '$(git config a b)'", []],
    ['bash -c "git config user.name x"', ['repo@']], ["sh -c 'cd /tmp/c && git config a b'", ['repo@/tmp/c']], ['pwsh -Command "git config a b"', ['repo@']], ['eval "git config a b"', ['repo@']],
    // 읽기 · 그 명령만 · 글자로만 나온 것은 쓰기가 아니다(오탐 없음)
    ['git config user.name', []], ['git config --get user.name', []], ['git config --list', []], ['git config -l', []], ['git config get user.name', []],
    ['git -c user.name=t -c user.email=t@t commit -m x', []], ['git log --format=%an', []], ['echo git config a b', []], ['echo "git config a b"', []], ["grep -n 'git config a b' x.md", []],
    ['git config --blob HEAD:.gitmodules --get a.b', []],
  ];
  const fmt = (x) => `${x.scope}@${x.steps.join('>')}${x.gitDir ? `|gd=${x.gitDir}` : ''}${x.file ? `|f=${x.file}` : ''}`;
  let okG = true;
  for (const [c, want] of gc) { const got = gitConfigWrites(c).map(fmt); if (JSON.stringify(got) !== JSON.stringify(want)) { okG = false; console.error('FAIL gitConfigWrites', c, got); } }
  // O58 — 원격 히스토리를 덮거나 지우는 push: [명령, 위험인가]
  const fp = [
    ['git push --force', true], ['git push -f origin x', true], ['git push origin x -f', true], ['git push -uf origin x', true], ['git push --force-with-lease', true], ['git push --force-with-lease=main:abc origin main', true],
    ['git push --force-if-includes origin x', true], ['git push origin +x', true], ['git push origin +HEAD:refs/heads/main', true], ['git push --mirror origin', true], ['git push --prune origin', true],
    ['git push origin --delete main', true], ['git push -d origin master', true], ['git push origin :main', true], ['git push origin :release/1.2', true], ['git push --no-verify origin x', true],
    // 우회 꼴
    ['git -c alias.p=push p --force', true], ['git -c alias.pf="push --force" pf origin x', true], ["git -c 'alias.y=!git push -f' y", true], ['git pf origin x', true],
    ['G=git; $G push -f origin x', true], ['${GIT} push --force', true], ['git $SUB --force origin x', true], ['git "push" "--force"', true], ['git pu"sh" -f', true], ["'git' push --force", true],
    ['git status && git push --force', true], ['true; git push -f', true], ['bash -c "git push --force"', true], ["sh -c 'cd x && git push -f'", true], ['eval "git push --force"', true],
    ['echo $(git push --force)', true], ['echo "`git push -f`"', true], ['env GIT_X=1 git push -f', true], ['/usr/bin/git push --force', true], ['"C:/Program Files/Git/cmd/git.exe" push -f', true],
    ['HARNESS_WORK_FINISH=1 git push --force-with-lease origin fdr/FDR-1-x', true], ['git -C /r push -f', true], ['git -c core.hooksPath=/dev/null push origin x', true], ['pwsh -Command "git push --force"', true],
    // #37 리뷰어4 P1 — 긴 옵션 줄임(git은 모호하지 않은 접두어를 받는다)
    ['git push --no-verif --mirr origin', true], ['git push --forc origin x', true], ['git push --force-with origin x', true], ['git push --no-ver origin x', true], ['git push --mir origin', true], ['git push --pru origin', true],
    ['git push --del origin main', true], ['git push --force-if origin x', true],
    // #37 리뷰어4 P1 — 설정 주입 · 훅 끄기
    ['git -c remote.origin.push=+HEAD:main push origin', true], ['git -c remote.origin.mirror=true push origin', true], ['git -c push.default=matching push', true],
    ['GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git push origin x', true], ["GIT_CONFIG_PARAMETERS=\"'core.hookspath'='x'\" git push origin x", true],
    ['git --config-env=core.hooksPath=H push origin x', true], ['git --config-env core.hooksPath=H status', true], ['export GIT_CONFIG_COUNT=1; git push origin x', true], ['$env:GIT_CONFIG_COUNT=1; git push origin x', true],
    ['GIT_DIR=/other/.git git push origin x', true], ['set GIT_CONFIG_PARAMETERS=x && git push', true],
    // #37 리뷰어4 P2 — 예외 표지 · 대시 꼴 · 보호 태그
    ['timeout 5 git push -f origin x', true], ['nice -n 5 git push --force', true], ['stdbuf -oL git push --mirror origin', true],
    ['HARNESS_WORK_FINISH=1 git push origin fdr/FDR-261201-x', true], ['export HARNESS_WORK_FINISH=1', true], ['$env:HARNESS_WORK_FINISH="1"; git push', true],
    ['git-push --force origin main', true], ['/usr/lib/git-core/git-push -f origin x', true], ['git-send-pack --force r main', true],
    ['git push --delete origin v0.4.19', true], ['git push origin :refs/tags/v1.0', true], ['git push -d origin refs/tags/v2', true],
    // 안전 — 오탐 없음
    ['git push --follow-tags origin x', false], ['git push --no-force-with-lease origin x', false], ['git -c user.name=t -c user.email=t@t push origin x', false], ['git -c core.quotepath=false push -u origin x', false],
    ['GIT_CONFIG_GLOBAL=/tmp/g git commit -m x', false], ['git push --delete origin feature', false], ['git push origin v-feature', false], ['git push --dr origin x', false], ['git push --tags origin', false],
    ['git push', false], ['git push origin x', false], ['git push -u origin fdr/FDR-261201-x', false], ['git push origin --delete fdr/FDR-261201-x', false], ['git push origin :rep/old', false],
    ['git push --follow-tags origin x', false], ['git push --dry-run origin x', false], ['git push -o ci.skip origin x', false], ['git fetch --force', false], ['git checkout -f x', false], ['git clean -fd', false],
    ['echo git push --force', false], ['echo "git push --force"', false], ["grep -n 'push --force' AGENTS.md", false], ['git log --grep=force', false], ['git pull', false], ['git -c alias.p=push p origin x', false],
  ];
  const ALIASES = { pf: 'push --force' };
  const badP = fp.filter(([c, want]) => (forcePushes(c, { aliases: ALIASES }).length > 0) !== want);
  for (const [c, want] of badP) console.error(`FAIL forcePushes ${c}: want ${want} got ${JSON.stringify(forcePushes(c, { aliases: ALIASES }))}`);
  // #37 리뷰 P2 — 인터프리터 · PowerShell로 git 내부 설정 · 훅 쓰기 [명령, 경로가 나오는가]
  const gi = [
    ["node -e \"require('fs').appendFileSync('.git/config','[core]\\n hooksPath=x')\"", true], ['python -c "open(\'.git/config\',\'a\').write(\'x\')"', true], ["python3 -c 'import os' && cp x .git/hooks/pre-push", true],
    ["perl -i -pe 's/a/b/' .git/config", true], ['ruby -e "File.write(\'.git/hooks/pre-push\', \'\')"', true], ['Add-Content -Path .git/config -Value x', true], ['Set-Content .git\\hooks\\pre-push x', true],
    ['echo x | Out-File -FilePath D:/r/.git/config', true], ['New-Item -Path .git/hooks/pre-commit', true], ['chmod -x .git/hooks/pre-push', true], ['rm .git/hooks/pre-push', true], ["sed -i 's/x/y/' .git/config", true],
    ['printf "x" >> .git/worktrees/w1/config.worktree', true], ['node -e "x" > ~/.gitconfig', true], ['echo x > $HOME/.config/git/config', true], ["node --eval \"fs.writeFileSync('.git/config.worktree','')\"", true],
    // 읽기 · 다른 경로 · 글자로만 — 오탐 없음
    ['cat .git/config', false], ['git config --get user.name', false], ['ls .git/hooks', false], ['node -e "console.log(1)"', false], ['node -e "x" > out.log', false],
    // #40 리뷰 P2 — 철자 정규화 · .NET 직접 쓰기
    ['echo x >> .git/./config', true], ['echo x >> .git//config', true], ["node -e \"fs.writeFileSync('.git/hooks/../config','')\"", true], ["node -e \"fs.writeFileSync('./.git/./hooks/pre-push','')\"", true],
    ["[IO.File]::WriteAllText('.git/config', 'x')", true], ["[System.IO.File]::AppendAllText(\"$PWD/.git/hooks/pre-push\", 'x')", true], ["$w = New-Object System.IO.StreamWriter('.git/config')", true],
    ["[IO.File]::ReadAllText('.git/config')", true], ['cat .git/./config', false],
    ['cp a b && cat .git/config', true], ['echo ".git/config"', false], ['grep -n hooksPath .git/config', false], ['cp /tmp/remote.git/config x', false], ['node -e "1" && cat .github/x', false],
  ];
  const badGI = gi.filter(([c, want]) => (gitInternalWrites(c).length > 0) !== want);
  for (const [c, want] of badGI) console.error(`FAIL gitInternalWrites ${c}: want ${want} got ${JSON.stringify(gitInternalWrites(c))}`);
  // #37 리뷰 P2 — gh api로 ref 덮기 · 지우기
  const gr = [
    ['gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc', true], ['gh api --method PATCH repos/o/r/git/refs/heads/x -f sha=abc', true], ['gh api repos/o/r/git/refs/heads/main -f sha=abc -F force=true', true],
    ['gh api -X DELETE repos/o/r/git/refs/heads/main', true], ['gh api -X DELETE /repos/o/r/git/refs/tags/v0.4.19', true], ['gh api --method=PATCH repos/o/r/git/refs/tags/v1 -f sha=x', true],
    ["gh api graphql -f query='mutation { updateRefs(input: {refUpdates: [{name: \"refs/heads/main\", afterOid: \"x\", force: true}]}) { clientMutationId } }'", true], ['echo $(gh api -XPATCH repos/o/r/git/refs/heads/main -f sha=x)', true],
    // #40 리뷰 P2 — HTTP 도구로 같은 API
    ['curl -X PATCH -H "Authorization: token x" https://api.github.com/repos/o/r/git/refs/heads/main -d \'{"sha":"x"}\'', true], ['curl --request PATCH https://api.github.com/repos/o/r/git/refs/heads/x -d x', true],
    ['curl -X POST https://api.github.com/repos/o/r/git/refs/heads/main -d \'{"sha":"x","force":true}\'', true], ['curl -X DELETE https://api.github.com/repos/o/r/git/refs/heads/main', true],
    ['Invoke-RestMethod -Method PATCH -Uri https://api.github.com/repos/o/r/git/refs/heads/main -Body x', true], ['curl -X DELETE https://api.github.com/repos/o/r/git/refs/tags/v1.0', true],
    ['curl https://api.github.com/repos/o/r/git/refs/heads/main', false], ['curl -X DELETE https://api.github.com/repos/o/r/git/refs/heads/feature', false], ['curl https://example.com', false],
    // 안전
    ['gh api repos/o/r/git/refs -f ref=refs/heads/new -f sha=abc', false], ['gh api repos/o/r/git/refs/heads/main', false], ['gh api -X DELETE repos/o/r/git/refs/heads/feature-x', false], ['gh pr view 37', false], ['gh api repos/o/r/pulls', false],
  ];
  const badGR = gr.filter(([c, want]) => (ghRefWrites(c).length > 0) !== want);
  for (const [c, want] of badGR) console.error(`FAIL ghRefWrites ${c}: want ${want} got ${JSON.stringify(ghRefWrites(c))}`);
  // #49 리뷰 P2 — base 참조를 로컬에서 옮기는 꼴(정본 판단 속이기) / 평범한 브랜치 · 정상 fetch는 통과
  const br = [
    ['git update-ref refs/remotes/origin/main HEAD~40', true], ['git update-ref refs/heads/main abc123', true], ['git -C x update-ref refs/remotes/upstream/master HEAD', true],
    ['echo x | git update-ref --stdin', true], ['git branch -f main HEAD~3', true], ['git branch --force develop x', true], ['git branch -M feat main', true], ['git branch -C feat main', true],
    ['git checkout -B main HEAD~5', true], ['git switch -C main origin/x', true], ['git switch --force-create main x', true],
    ['git fetch . HEAD~40:refs/remotes/origin/main', true], ['git fetch origin +feature:refs/remotes/origin/main', true], ['timeout 5 git update-ref refs/heads/main x', true],
    ['git update-ref refs/heads/fdr/FDR-1 HEAD', false], ['git branch -f fdr/x HEAD', false], ['git branch -m old new', false], ['git checkout -B fdr/x', false],
    ['git fetch origin', false], ['git fetch origin main:refs/remotes/origin/main', false], ['git fetch origin refs/heads/main:refs/remotes/origin/main', false], ['git update-ref -d refs/heads/feature', false],
    ['git push . HEAD~40:refs/remotes/origin/main', true], ['git push . HEAD~40:main', true], ['git push ../x HEAD:main', true], ['git symbolic-ref refs/remotes/origin/main refs/heads/old', true],
    ['git update-ref HEAD HEAD~40', true], ['git remote set-url origin ../fake.git', true], ['git remote rename origin old', true], ['git remote remove origin', true], ['git config remote.origin.url ../fake.git', true],
    ['git config --unset remote.origin.fetch', true], ['git remote add x ../fake.git && git fetch x main:refs/remotes/origin/main', true], ['git fetch ../fake main:refs/remotes/origin/main', true],
    ['git push origin HEAD:main', false], ['git push . HEAD:fdr/x', false], ['git symbolic-ref HEAD refs/heads/fdr/x', false], ['git symbolic-ref refs/remotes/origin/HEAD', false], ['git remote set-url --push origin x', false],
    ['git remote add upstream https://x/y.git', false], ['git config --get remote.origin.url', false], ['git config remote.origin.url', false], ['git fetch origin main:main', false], ['git update-ref --no-deref HEAD x', false],
  ];
  const badBR = br.filter(([c, want]) => (baseRefMoves(c).length > 0) !== want);
  if (baseRefMoves('git update-ref HEAD x', { headBranch: 'fdr/x' }).length || !baseRefMoves('git update-ref HEAD x', { headBranch: 'main' }).length) badBR.push(['update-ref HEAD headBranch', true]);
  for (const [c, want] of badBR) console.error(`FAIL baseRefMoves ${c}: want ${want} got ${JSON.stringify(baseRefMoves(c))}`);
  const ok = okW && okD && okF && !badQ.length && okG && !badP.length && !badGI.length && !badGR.length && !badBR.length;
  console.log(ok ? `self-test OK (쓰기 7 · 파괴 4 · 금지 5 · 따옴표 안 ${q.length} · git config ${gc.length} · force push ${fp.filter((x) => x[1]).length}/안전 ${fp.filter((x) => !x[1]).length} · git 내부 쓰기 ${gi.length} · gh api ref ${gr.length} · base 참조 ${br.length})` : `self-test FAIL w=${JSON.stringify(w)} d=${JSON.stringify(d)} f=${okF} q=${badQ.length} g=${okG}`);
  process.exit(ok ? 0 : 1);
}
