// refs.mjs — harness.yaml `references:` 파서 (new-doc · harness-status · guard-reference가 공유).
// 지원 형식: 한 줄 흐름 매핑만.  - { path: ../x, role: collab, trust: external, mode: read-write, writable: [a/, b/], ask_words: [원가] }
import { git as runGit, SAFE_REF } from './run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { dirname, resolve } from 'node:path';

export const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();

/** 기록 머리(manifest.yaml 또는 fdr.md 머리말)의 `base:` — 그 FDR이 병합될 브랜치(work.mjs start --base가 적는다 · lint ⑭ · finish · pre-commit이 같이 읽는다).
 *  비었거나(null · ~ 포함) 대상이 될 수 없으면 '' — 부르는 쪽이 harness.yaml work.base로 읽는다. 맨 앞 칸의 키만(들여 쓴 base:는 아니다) · origin/은 뗀다.
 *  대상이 될 수 없는 값: 브랜치 이름 꼴이 아님 · HEAD · 다른 기록의 브랜치(fdr/* · rfc/* — 그 위에 쌓았을 뿐 병합 대상이 아니다). 그 브랜치가 실제로 있는지는 lint ⑭ · work.mjs가 본다 */
export const recordBaseRaw = (head) => { const v = ((String(head ?? '').match(/^base:[ \t]*([^#\r\n]*?)[ \t]*(#.*)?$/m) || [])[1] || '').replace(/^["']|["']$/g, '').replace(/^origin\//, ''); return v === 'null' || v === '~' ? '' : v; };
export const targetName = (v) => (v && SAFE_REF.test(v) && v !== 'HEAD' && !/^(fdr|rfc)\//.test(v) ? v : '');
export const recordBase = (head) => targetName(recordBaseRaw(head));
/** 이 저장소의 브랜치 이름(로컬 · origin) — 글자 그대로 비교한다(Windows의 ref 조회는 대소문자를 가리지 않는다). git을 못 부르면 null */
export function branchNames(root) {
  try { return new Set(String(runGit(root, ['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/origin/'], { quiet: true })).split('\n').map((r) => r.trim().replace(/^refs\/(heads|remotes\/origin)\//, '')).filter((n) => n && n !== 'HEAD')); } catch { return null; }
}

export function parseReferences(hy) {
  const m = String(hy || '').match(/^references:[^\n]*\n((?:[ \t]+-[^\n]*\n?)*)/m);
  if (!m || !m[1]) return [];
  const out = [];
  for (const line of m[1].split('\n')) {
    const body = (line.match(/^\s*-\s*\{(.*)\}\s*(#.*)?$/) || [])[1];
    if (!body) continue;
    const o = {};
    for (const kv of body.matchAll(/([a-z_]+):\s*(\[[^\]]*\]|[^,}]+)/g)) {
      const v = kv[2].trim();
      o[kv[1]] = v.startsWith('[') ? v.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : v.replace(/^["']|["']$/g, '');
    }
    if (o.path) out.push(o);
  }
  return out;
}

export function findReference(hy, role) { return parseReferences(hy).find((r) => r.role === role) || null; }

/** 주 작업 트리 루트 — worktree(.worktrees/<ID>) 안에서도 형제 체크아웃(../x)은 주 트리 기준이다. git 밖이면 root 그대로 */
export function mainRoot(root) {
  try {
    const q = (a) => resolve(runGit(root, ['rev-parse', '--path-format=absolute', a], { quiet: true }));
    if (q('--show-toplevel').toLowerCase() !== resolve(root).toLowerCase()) return root;   // root가 저장소 루트가 아니다(다른 저장소 안의 임시 폴더 등) — 건드리지 않는다
    const gitDir = q('--git-dir'), common = q('--git-common-dir');
    return gitDir === common ? root : dirname(common);                                    // linked worktree일 때만 주 트리로
  } catch { return root; }
}
/** 참조 저장소의 절대 경로. embedded(개발 저장소 안에 추적되는 폴더)는 작업 트리마다 있으므로 현재 root 기준, 그 밖(형제·중첩 체크아웃)은 주 트리 기준 */
export function refPath(root, ref) { return resolve(String(ref.embedded) === 'true' ? root : mainRoot(root), ref.path); }

/** 읽기 전용 참조 저장소(mode가 read-write가 아니고 embedded가 아닌 것) 중 작업 트리가 더러운 것 — 런타임과 무관한 하한(ADR-261130-runtime-neutral-gates).
 *  훅은 셸 문자열로 판정해 `node -e` 같은 쓰기를 놓치고, 훅 없는 런타임도 있다. 참조 저장소는 별도 git이라 개발 저장소의 pre-commit·CI가 못 본다 — 그래서 상태 자체를 본다.
 *  폴더가 없거나 그 폴더가 git 저장소 루트가 아니면 건너뛴다(CI·새 PC·바깥 저장소의 하위 폴더). 반환 [{ path, count, sample }] */
export function dirtyReadOnlyRefs(root, hy) {
  const out = [];
  // pre-commit의 저장소·색인 경로는 개발 저장소 전용이다. runGit이 병합하는 환경에서 undefined는 자식에 전달되지 않는다.
  const env = { GIT_INDEX_FILE: undefined, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined };
  const q = (args, cwd) => runGit(cwd, args, { quiet: true, env });
  for (const r of parseReferences(hy)) {
    if (String(r.embedded) === 'true' || (r.mode || 'read-only') === 'read-write') continue;
    const abs = refPath(root, r);
    let lines = '';
    try {
      if (resolve(q(['rev-parse', '--show-toplevel'], abs)).toLowerCase() !== abs.toLowerCase()) continue;
      lines = q(['status', '--porcelain', '--untracked-files=all'], abs);
    } catch { continue; }
    if (lines) { const l = lines.split('\n'); out.push({ path: r.path, count: l.length, sample: l.slice(0, 3).map((x) => x.trim()) }); }
  }
  return out;
}

if (process.argv[1] && /refs\.mjs$/.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const { execSync } = await import('./selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const sample = 'tier: S\nreferences:                 # 설명\n  - { path: ../collab, role: collab, trust: external, mode: read-write, writable: [meetings/, decisions/], ask_words: [원가, 공수] }\n  - { path: ../ro, mode: read-only, pin: abc }\nhuman_only: x\n';
  const r = parseReferences(sample);
  let ok = r.length === 2 && r[0].role === 'collab' && r[0].writable.length === 2 && r[0].ask_words[1] === '공수' && r[1].pin === 'abc' && parseReferences('references: []\n').length === 0;
  // recordBase — 기록 머리의 병합 대상: 맨 앞 칸 키만 · 따옴표 · 줄 끝 주석 · origin/ 떼기 · 빈 값 · null · 이름 꼴 아님은 ''(빈 값이 다음 줄을 읽지 않는다)
  for (const [h, want] of [['id: x\nbase: hold/a\n', 'hold/a'], ['base: "origin/hold/a"   # 대상\r\nscope: []\r\n', 'hold/a'], ['base:\nscope: [src/**]\n', ''], ['base:   # 비면 work.base\ncreated: 2026-01-01\n', ''], ['base: null\n', ''], ['base: ~\n', ''], ['  base: dev\n', ''], ['base: --upload-pack=x\n', ''], ['base: a b\n', ''], ['scope: []\n', ''], [undefined, ''], ['base: HEAD\n', ''], ['base: origin/HEAD\n', ''], ['base: fdr/FDR-260101-x\n', ''], ['base: origin/rfc/RFC-260101-x\n', ''], ['base: plan/PLAN-260101-x\n', 'plan/PLAN-260101-x']])
    if (recordBase(h) !== want) { ok = false; console.error('FAIL recordBase', JSON.stringify(h), recordBase(h)); }
  if (recordBaseRaw('base: fdr/FDR-260101-x   # c\n') !== 'fdr/FDR-260101-x' || recordBaseRaw('base: null\n') !== '') { ok = false; console.error('FAIL recordBaseRaw'); }
  // worktree 안에서 형제 참조는 주 트리 기준 · embedded는 현재 트리 기준
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { runResult } = await import('./run.mjs');
  const t = mkdtempSync(join(tmpdir(), 'refs-')); const g = (c, cwd = join(t, 'dev')) => execSync(`git ${c}`, { cwd, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
  let wt = '';
  try {
    execSync('git init -q -b main dev', { cwd: t, stdio: 'ignore' }); writeFileSync(join(t, 'dev', 'a'), 'a'); g('add -A'); g('-c user.email=t@t -c user.name=t commit -q -m i'); g(`worktree add -q -b w "${join(t, 'dev', '.worktrees', 'X')}"`); wt = join(t, 'dev', '.worktrees', 'X');
    const sib = refPath(wt, { path: '../mk' }), emb = refPath(wt, { path: 'mockups', embedded: 'true' });
    const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();   // Windows는 TEMP/Temp처럼 대소문자가 섞여 돌아온다
    if (!same(sib, join(t, 'mk')) || !same(emb, join(wt, 'mockups')) || !same(refPath(join(t, 'dev'), { path: '../mk' }), join(t, 'mk')) || !same(mainRoot(t), t)) ok = false;
    // 읽기 전용 참조의 오염: 깨끗하면 0 · 미추적 파일 하나면 1건 · read-write · 없는 폴더 · 저장소 루트가 아닌 하위 폴더는 대상 아님
    const { mkdirSync } = await import('node:fs');
    execSync('git init -q -b main ro', { cwd: t, stdio: 'ignore' }); writeFileSync(join(t, 'ro', 'r'), 'r'); g('add -A', join(t, 'ro')); g('-c user.email=t@t -c user.name=t commit -q -m i', join(t, 'ro'));
    mkdirSync(join(t, 'rw')); execSync('git init -q rw', { cwd: t, stdio: 'ignore' }); writeFileSync(join(t, 'rw', 'w'), 'w'); mkdirSync(join(t, 'dev', 'sub')); writeFileSync(join(t, 'dev', 'sub', 's'), 's');
    const hy = 'references:\n  - { path: ../ro, mode: read-only }\n  - { path: ../rw, mode: read-write }\n  - { path: ../none }\n  - { path: sub }\n';
    const clean = dirtyReadOnlyRefs(join(t, 'dev'), hy);

    // 실제 linked worktree의 pre-commit에서 Git이 주는 절대 색인 경로로 시험한다.
    const hooks = join(t, 'dev', '.git', 'hooks');
    const hook = join(hooks, 'pre-commit');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nexec node ./check-refs.mjs\n');
    chmodSync(hook, 0o755);
    runGit(join(t, 'dev'), ['config', 'core.hooksPath', hooks]);
    writeFileSync(join(wt, 'check-refs.mjs'), `import { isAbsolute } from 'node:path';
import { dirtyReadOnlyRefs } from ${JSON.stringify(import.meta.url)};
if (!isAbsolute(process.env.GIT_INDEX_FILE || '')) throw new Error('절대 GIT_INDEX_FILE 없음');
const dirty = dirtyReadOnlyRefs(process.cwd(), ${JSON.stringify(hy)});
console.error(JSON.stringify(dirty));
process.exitCode = dirty.length ? 1 : 0;
`);
    const commit = (...paths) => runResult('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'refs pre-commit', ...paths], { cwd: wt });
    const expectCommit = (result, status, refs) => {
      if (result.status === status && result.stderr.split(/\r?\n/).includes(JSON.stringify(refs))) return;
      ok = false;
      console.error('worktree pre-commit', result.status, result.stdout, result.stderr);
    };
    writeFileSync(join(wt, 'a'), 'staged');
    g('add -- a', wt);
    expectCommit(commit(), 0, []);
    writeFileSync(join(wt, 'a'), 'pathspec');
    expectCommit(commit('--', 'a'), 0, []);

    writeFileSync(join(t, 'ro', 'spike.txt'), 'x');
    const dirty = dirtyReadOnlyRefs(wt, hy);   // worktree 안에서도 형제 참조를 주 트리 기준으로 본다
    if (clean.length !== 0 || dirty.length !== 1 || dirty[0].path !== '../ro' || dirty[0].count !== 1 || !/spike\.txt/.test(dirty[0].sample[0])) { ok = false; console.error('dirtyReadOnlyRefs', JSON.stringify({ clean, dirty })); }
    writeFileSync(join(wt, 'a'), 'blocked');
    g('add -- a', wt);
    expectCommit(commit(), 1, [{ path: '../ro', count: 1, sample: ['?? spike.txt'] }]);
  } catch (e) { ok = false; console.error(e.message); }
  try { if (wt) g(`worktree remove --force "${wt}"`); } catch { /* */ } rmSync(t, { recursive: true, force: true });
  console.log(ok ? 'self-test OK (references 2건 파싱 · 참조 경로 · 읽기 전용 참조 오염 · worktree pre-commit: 일반·경로 지정 커밋 통과, 참조 변경 차단)' : 'self-test FAIL ' + JSON.stringify(r));
  process.exit(ok ? 0 : 1);
}
