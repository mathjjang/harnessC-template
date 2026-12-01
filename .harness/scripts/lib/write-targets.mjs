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
  const ok = okW && okD && okF && !badQ.length;
  console.log(ok ? `self-test OK (쓰기 7 · 파괴 4 · 금지 5 · 따옴표 안 ${q.length})` : `self-test FAIL w=${JSON.stringify(w)} d=${JSON.stringify(d)} f=${okF} q=${badQ.length}`);
  process.exit(ok ? 0 : 1);
}
