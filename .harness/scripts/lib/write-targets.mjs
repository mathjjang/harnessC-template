// write-targets.mjs — Bash 명령에서 쓰기 대상 경로를 보수적으로 뽑는다 (guard-scratch · guard-reference · guard-role-write 공유).
// 리다이렉션(>, >>, 2>) · tee · touch · mkdir · cp/mv 목적지 · PowerShell Out-File/Set-Content/New-Item.
// 못 잡는 것: 변수 전개 경로, 프로그램 내부 쓰기(node -e "fs.writeFileSync"), sed -i(별도 — destructiveTargets).

const TOK = `("[^"]+"|'[^']+'|[^\\s;&|()]+)`;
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
 * 명령의 각 마디에서 git 호출을 풀어(감싸는 명령 · 경로로 부른 git · 따옴표 · 이어 붙인 따옴표 · `bash -c`/`eval` 문자열 · $( ) · 백틱 · `-c alias.x=…` · 저장된 별칭)
 * push · send-pack의 위험 꼴을 [{ text, why }]로 돌려준다:
 *   덮기: --force · -f(짧은 묶음 포함) · --force-with-lease · --force-if-includes · `+refspec` · --mirror
 *   지우기: --prune · 보호 브랜치를 --delete/-d · `:보호브랜치` refspec
 *   하한 끄기: push --no-verify(pre-push 훅을 건너뜀) · git -c core.hooksPath=…
 *   모름: 머리나 하위 명령이 변수($G · ${G})인데 위 꼴의 인자가 있다 — 보수적으로 위험
 * opts: { protectedRe(브랜치 이름 → 보호인가), aliases({ 이름: 값 } — 저장된 git 별칭) }
 * 한계: 스크립트 파일 안 · 변수에 담은 인자 · 별칭을 바꾸는 다른 경로 — 결과 쪽 하한은 pre-push 훅(check-push.mjs)이 실제 ref 이동으로 판정한다
 */
const DEFAULT_PROTECTED = (b) => /^(refs\/heads\/)?(main|master|develop|trunk|HEAD|release\/.+)$/.test(b);
const dequote = (w) => w.replace(/\\(.)/g, '$1').replace(/["']/g, '');   // 이어 붙인 따옴표(pu"sh" · 'git')도 셸처럼 합친다
export function forcePushes(cmd, opts = {}, depth = 0) {
  const isProtected = opts.protectedRe || DEFAULT_PROTECTED; const aliases = opts.aliases || {};
  const out = []; const { segs, subs } = splitShell(String(cmd || '').replace(/\$\{([A-Za-z_]\w*)\}/g, (m, n) => '$' + n));   // ${G} → $G(splitShell은 { }를 경계로 읽는다)
  if (depth < 3) for (const sub of subs) out.push(...forcePushes(sub, opts, depth + 1));
  const WRAP = /^(env|command|exec|sudo|nohup|time|nice|builtin|xargs)$/i;
  const SHELL = /^(bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(\.exe)?$/i;
  const isVar = (w) => /^\$(\{?[A-Za-z_]\w*\}?|\(|env:)/.test(w || '');
  for (const seg of segs) {
    const raw = seg.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'])+/g) || []; const words = raw.map(dequote);   // 낱말 안 따옴표(alias.x="push --force")도 한 낱말
    let i = 0;
    for (;;) { const w = words[i]; if (w === undefined) break; if (/^[A-Za-z_]\w*=/.test(w)) { i++; continue; } if (WRAP.test(w)) { i++; while (words[i] && /^-/.test(words[i])) i += words[i] === '-u' ? 2 : 1; continue; } break; }
    const head = words[i]; if (head === undefined) continue;
    const base = head.split(/[\\/]/).pop();
    if (SHELL.test(base) || head === 'eval') {
      const k = raw.findIndex((w, n) => n > i && /^(-c|-Command|\/c)$/i.test(dequote(w)));
      const inner = head === 'eval' ? raw.slice(i + 1).map(unq).join(' ') : k > 0 ? raw.slice(k + 1).map(unq).join(' ') : '';
      if (inner && depth < 3) out.push(...forcePushes(inner, opts, depth + 1));
      continue;
    }
    const headVar = isVar(raw[i]);
    if (!/^git(\.exe)?$/i.test(base) && !headVar) continue;
    i++; const cfg = {};
    for (; i < words.length && words[i].startsWith('-'); i++) {   // git 전역 옵션 — -c 키=값은 모아 둔다(별칭 · hooksPath)
      const w = words[i];
      if (w === '-c') { const kv = words[++i] || ''; const eq = kv.indexOf('='); cfg[(eq > 0 ? kv.slice(0, eq) : kv).toLowerCase()] = eq > 0 ? kv.slice(eq + 1) : 'true'; }
      else if (['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'].includes(w)) i++;
    }
    let sub = words[i]; let args = words.slice(i + 1); const subVar = isVar(raw[i]);
    const text = seg.trim();
    if (cfg['core.hookspath'] !== undefined) out.push({ text, why: 'git -c core.hooksPath=… — 하네스 git 훅(pre-push · pre-commit)을 끈다' });
    // 별칭 — 이 명령의 -c alias.x=… 먼저, 그다음 저장된 별칭. '!'로 시작하면 셸 명령이다
    for (let n = 0; n < 3 && sub && !subVar; n++) {
      const a = cfg[`alias.${sub.toLowerCase()}`] ?? aliases[sub]; if (a === undefined) break;
      if (a.startsWith('!')) { if (depth < 3) out.push(...forcePushes(a.slice(1) + ' ' + args.join(' '), opts, depth + 1)); sub = null; break; }
      const aw = a.trim().split(/\s+/); sub = aw[0]; args = [...aw.slice(1), ...args];
    }
    if (!sub) continue;
    const danger = pushDanger(args, isProtected);
    if (sub === 'push' || sub === 'send-pack') { for (const why of danger) out.push({ text, why }); }
    else if ((headVar || subVar) && danger.some((d) => !/no-verify/.test(d))) out.push({ text, why: `머리나 하위 명령이 변수다 — ${danger[0]}로 읽힌다(보수적 판정)` });
  }
  return out;
}
/** push 인자 → 위험 사유 목록 */
function pushDanger(args, isProtected) {
  const why = []; const pos = []; let del = false; let positional = false;
  const VALUED = ['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--signed'];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (positional || !a.startsWith('-') || a === '-') { pos.push(a); continue; }
    if (a === '--') { positional = true; continue; }
    if (VALUED.includes(a)) { k++; continue; }
    if (/^--force(=|$)/.test(a)) why.push('push --force — 원격 히스토리를 덮는다');
    else if (/^--force-with-lease(=|$)/.test(a)) why.push('push --force-with-lease — 원격 히스토리를 덮는다(조건부여도 덮기)');
    else if (/^--force-if-includes(=|$)/.test(a)) why.push('push --force-if-includes — 강제 push');
    else if (a === '--mirror') why.push('push --mirror — 원격 ref 전체를 덮고 지운다');
    else if (a === '--prune') why.push('push --prune — 원격 브랜치를 지운다');
    else if (a === '--delete') del = true;
    else if (a === '--no-verify') why.push('push --no-verify — pre-push 훅(히스토리 보호 하한)을 건너뛴다');
    else if (/^-[A-Za-z]+$/.test(a)) { if (a.includes('f')) why.push(`push ${a} — -f는 강제 push`); if (a.includes('d')) del = true; }
  }
  const refspecs = pos.slice(1);   // 첫 위치 인자는 원격
  for (const r of refspecs) {
    if (r.startsWith('+')) why.push(`push ${r} — +refspec은 강제 push`);
    const dst = r.includes(':') ? r.slice(r.lastIndexOf(':') + 1) : r; const src = r.includes(':') ? r.slice(0, r.indexOf(':')) : r;
    if ((del || (r.includes(':') && src.replace(/^\+/, '') === '')) && isProtected(dst)) why.push(`push로 보호 브랜치 ${dst}를 지운다`);
  }
  return why;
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
    // 안전 — 오탐 없음
    ['git push', false], ['git push origin x', false], ['git push -u origin fdr/FDR-261201-x', false], ['git push origin --delete fdr/FDR-261201-x', false], ['git push origin :rep/old', false],
    ['git push --follow-tags origin x', false], ['git push --dry-run origin x', false], ['git push -o ci.skip origin x', false], ['git fetch --force', false], ['git checkout -f x', false], ['git clean -fd', false],
    ['echo git push --force', false], ['echo "git push --force"', false], ["grep -n 'push --force' AGENTS.md", false], ['git log --grep=force', false], ['git pull', false], ['git -c alias.p=push p origin x', false],
  ];
  const ALIASES = { pf: 'push --force' };
  const badP = fp.filter(([c, want]) => (forcePushes(c, { aliases: ALIASES }).length > 0) !== want);
  for (const [c, want] of badP) console.error(`FAIL forcePushes ${c}: want ${want} got ${JSON.stringify(forcePushes(c, { aliases: ALIASES }))}`);
  const ok = okW && okD && okF && !badQ.length && okG && !badP.length;
  console.log(ok ? `self-test OK (쓰기 7 · 파괴 4 · 금지 5 · 따옴표 안 ${q.length} · git config ${gc.length} · force push ${fp.filter((x) => x[1]).length}/안전 ${fp.filter((x) => !x[1]).length})` : `self-test FAIL w=${JSON.stringify(w)} d=${JSON.stringify(d)} f=${okF} q=${badQ.length} g=${okG}`);
  process.exit(ok ? 0 : 1);
}
