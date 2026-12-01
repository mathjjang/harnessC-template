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
 * 명령의 각 마디에서 `git … config …` 쓰기 꼴을 찾아 [{ dir, scope, text }]를 돌려준다.
 * - dir: `git -C <dir>` 또는 같은 명령에서 앞선 마지막 `cd <dir>` · 없으면 null(현재 폴더). 판정(이 저장소 안인가)은 부르는 쪽이 한다
 * - scope: 'file'(-f · --file · --blob — 지정 파일) · 'global'(--global · --system) · 'repo'(그 밖 — --local · --worktree · 기본)
 * - 읽기(--get* · --list · -l · get · list · 키 하나)와 `git -c k=v`(그 명령만 — 저장 안 됨)는 쓰기가 아니다
 */
export function gitConfigWrites(cmd) {
  const out = []; let cwd = null;
  for (const seg of String(cmd || '').split(/&&|\|\||[;&|\n]/)) {
    const words = (seg.match(/"[^"]*"|'[^']*'|\S+/g) || []).map(unq);
    let i = 0; while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i])) i++;   // 앞의 VAR=값
    if (words[i] === 'cd' && words[i + 1]) { cwd = words[i + 1]; continue; }
    if (words[i] !== 'git') continue;
    let dir = cwd; i++;
    for (; i < words.length && words[i].startsWith('-'); i++) {   // git 전역 옵션
      if (words[i] === '-C' || words[i] === '--git-dir' || words[i] === '--work-tree') dir = words[++i];
      else if (words[i] === '-c') i++;
    }
    if (words[i] !== 'config') continue;
    const rest = words.slice(i + 1);
    const VALUED = ['-f', '--file', '--blob', '--type', '--default', '--comment'];
    const opts = rest.filter((w) => w.startsWith('-')); const pos = rest.filter((w, k) => !w.startsWith('-') && !VALUED.includes(rest[k - 1]));
    const READ = /^--(get|get-all|get-regexp|get-urlmatch|get-color|get-colorbool|list|show-origin|show-scope|name-only)$|^-l$/;
    const WRITE = /^--(unset|unset-all|add|replace-all|rename-section|remove-section|edit)$|^-e$/;
    const sub = pos[0];
    let write = opts.some((o) => WRITE.test(o)) || ['set', 'unset', 'rename-section', 'remove-section', 'edit'].includes(sub);
    if (!write && !opts.some((o) => READ.test(o)) && !['get', 'list'].includes(sub)) write = pos.length >= 2;   // 키와 값 = 쓰기 · 키 하나 = 읽기
    if (!write) continue;
    const scope = opts.some((o) => /^(-f|--file|--blob)(=|$)/.test(o)) ? 'file' : opts.some((o) => /^--(global|system)$/.test(o)) ? 'global' : 'repo';
    out.push({ dir, scope, text: seg.trim() });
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
  // git config 쓰기(O45) — [명령, 기대(쓰기마다 'scope@dir')]
  const gc = [
    ['git config user.name reviewer', ['repo@']], ['git config --local user.email r@x', ['repo@']], ['git config --global user.name r', ['global@']],
    ['git config --unset user.name', ['repo@']], ['git config set user.name r', ['repo@']], ['git config -e', ['repo@']],
    ['git -C /tmp/clone config user.name t', ['repo@/tmp/clone']], ['cd "D:/x y" && git config user.name t', ['repo@D:/x y']],
    ['git config -f other.cfg a.b c', ['file@']], ['git status; git config core.autocrlf false', ['repo@']], ['GIT_X=1 git config a.b c', ['repo@']],
    ['git config user.name', []], ['git config --get user.name', []], ['git config --list', []], ['git config -l', []], ['git config get user.name', []],
    ['git -c user.name=t -c user.email=t@t commit -m x', []], ['git log --format=%an', []], ['echo git config a b', []],
  ];
  let okG = true;
  for (const [c, want] of gc) { const got = gitConfigWrites(c).map((x) => `${x.scope}@${x.dir ?? ''}`); if (JSON.stringify(got) !== JSON.stringify(want)) { okG = false; console.error('FAIL gitConfigWrites', c, got); } }
  const ok = okW && okD && okF && !badQ.length && okG;
  console.log(ok ? `self-test OK (쓰기 7 · 파괴 4 · 금지 5 · 따옴표 안 ${q.length} · git config ${gc.length})` : `self-test FAIL w=${JSON.stringify(w)} d=${JSON.stringify(d)} f=${okF} q=${badQ.length} g=${okG}`);
  process.exit(ok ? 0 : 1);
}
