#!/usr/bin/env node
// guard-scratch.mjs — PreToolUse 훅 (Write|Edit|NotebookEdit · Bash). 임시 파일이 저장소를 어지럽히는 것을 **쓰기 전에** 막는다.
//
// 막는 것:
//   ① 저장소 루트에 새 파일·폴더를 만드는 것 — 허용 목록(git이 추적하는 루트 항목 + 설정 root_allow + 기본 이름) 밖이면 거부.
//      harness.yaml work.product(소스 위치)를 선언한 프로젝트는 막지 않는다 — 제품 경로가 정해져 있어 루트에 문서 폴더를 두어도 섞이지 않는다(HARNESS §11)
//   ② 임시 패턴 이름(.tmp* · tmp-* · *.log · probe-* · sweep-* · watch-* · *.bak · scratch* · *~ · *-test2.*)을
//      허용 구역(.scratch/ · evidence/ · **/evidence/** · **/_assets/** · 세션 scratchpad_dir) 밖에 만드는 것
//   ③ Bash의 리다이렉션·tee·touch·cp·mv·mkdir·Out-File·Set-Content·New-Item 대상이 위 ①②에 해당하는 것
// 막지 않는 것: 기존 파일 편집 · 허용 구역 · node_modules/.git · 저장소 밖 경로(scratchpad 포함)
// 설정: harness.yaml `scratch:` 또는 .harness/scripts/clutter-config.json (없으면 기본값). 우회 플래그 없음 — 갈 곳을 바꾸는 것이 시정이다.
// 자기 검사: node .claude/hooks/guard-scratch.mjs --self-test
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { writeTargets, gitConfigWrites } from '../../.harness/scripts/lib/write-targets.mjs';
import { DOCS_DIRS } from '../../.harness/scripts/lib/records.mjs';
import { parseWork, badProductEntry } from '../../.harness/scripts/check-branch-record.mjs';

const TEMP_RE = /^(\.?tmp[-_.]?|probe-|sweep-|watch-|scratch)|(\.log|\.bak|~|-test\d+\.[a-z]+)$/i;
const DEFAULT_ROOT_ALLOW = ['.gitignore', '.gitattributes', '.editorconfig', 'README.md', 'LICENSE', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', '.env.example', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'harness.yaml', 'init.mjs', '.scratch', '.worktrees', '.harness', 'rules', 'docs', 'src', 'app', 'tests', 'scripts', 'config', 'mockups', '.claude', '.agents', '.gemini', '.github', '.vscode', '.harnessc'];   // .harnessc — 익스텐션 장치 폴더(에이전트 정의 .harnessc/agents/ · git으로 공유 · 템플릿은 비워 둠)
const ALLOWED_DIR_RE = /(^|[\\/])(\.scratch|evidence|_assets|node_modules|\.git)([\\/]|$)/;
const DOCS_ALLOW = [...DOCS_DIRS];   // docs/ 하위 폴더는 고정(lib/records.mjs) — 기록은 자기 자리, 도메인 자료는 specs/ 파일 (lint ⑬과 동일)
const RULES_ALLOW = ['product.md', 'human-only.yaml', 'runbooks', 'domain', 'README.md'];

function loadConfig(root) {
  const cfg = { rootAllow: [], scratchDir: '.scratch', allowDirs: [] };
  const hy = existsSync(resolve(root, 'harness.yaml')) ? readFileSync(resolve(root, 'harness.yaml'), 'utf8') : '';
  const m = hy.match(/^scratch:[^\n]*\n((?:[ \t]+.*\n?)*)/m);
  if (m) { const list = m[1].match(/root_allow:\s*\[([^\]]*)\]/); if (list) cfg.rootAllow = list[1].split(',').map((s) => s.trim()).filter(Boolean); const d = m[1].match(/dir:\s*(\S+)/); if (d) cfg.scratchDir = d[1]; }
  try { cfg.productDeclared = parseWork(hy).product.some((s) => !badProductEntry(s)); } catch { cfg.productDeclared = false; }
  const jp = resolve(root, '.harness', 'clutter-config.json');
  if (existsSync(jp)) { try { const j = JSON.parse(readFileSync(jp, 'utf8')); cfg.rootAllow.push(...(j.rootAllow || [])); cfg.allowDirs.push(...(j.allowDirs || [])); if (j.scratchDir) cfg.scratchDir = j.scratchDir; } catch { /* 무시 */ } }
  return cfg;
}
function trackedRoot(root) {
  try { return new Set(execSync('git -c core.quotepath=false ls-files --cached --others --exclude-standard', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean).map((p) => p.split('/')[0])); } catch { return new Set(); }
}

/** 경로 하나를 판정한다. 반환 null = 허용, 문자열 = 거부 사유 */
export function judge(path, { root, cwd, scratchpad, config, tracked }) {
  if (!path) return null;
  const norm = (p) => p.replace(/^\/([a-zA-Z])\/(.*)$/, (m, d, r) => `${d.toUpperCase()}:/${r}`); // MSYS /d/x → D:/x
  path = norm(path);
  const abs = isAbsolute(path) ? path : resolve(cwd || root, path);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;                 // 저장소 밖 (scratchpad 포함)
  if (scratchpad && !relative(scratchpad, abs).startsWith('..')) return null;
  const relPosix = rel.split(sep).join('/');
  // 중첩 체크아웃(자기 .git을 가진 폴더 — mockup-template/ · collab/ …) 안은 그 저장소의 규칙에 맡긴다
  const segs = relPosix.split('/'); for (let i = 1; i < segs.length; i++) { const d = segs.slice(0, i).join('/'); if ((config.nested || []).includes(d) || existsSync(resolve(root, d, '.git'))) return null; }
  if (ALLOWED_DIR_RE.test(relPosix)) return null;
  if ((config.allowDirs || []).some((d) => relPosix === d || relPosix.startsWith(d.replace(/\/$/, '') + '/'))) return null;
  const top = relPosix.split('/')[0];
  const name = basename(relPosix);
  if (TEMP_RE.test(name)) return `임시 파일 이름(${name})은 ${config.scratchDir}/ 또는 세션 scratchpad에만 만든다 — 증거면 evidence/, 보존 자산이면 _assets/`;
  if (!relPosix.includes('/') && !config.productDeclared) {
    const allow = new Set([...DEFAULT_ROOT_ALLOW, ...config.rootAllow, ...tracked]);
    if (!allow.has(top) && !existsSync(abs)) return `저장소 루트에 새 항목(${top})을 만들지 않는다 — 임시면 ${config.scratchDir}/, 영구면 rules/·docs/·src/ 아래. 루트가 필요하면 harness.yaml scratch.root_allow에 등재(ADR)`;
  }
  const seg = relPosix.split('/');
  if (seg[0] === 'docs' && seg.length > 1 && !DOCS_ALLOW.includes(seg[1]) && !(seg.length === 2 && /\.md$/.test(seg[1]))) return `docs/${seg[1]}/는 만들지 않는다 — docs/ 폴더는 ${DOCS_DIRS.join('·')}뿐. 기록은 자기 자리(ADR→decisions · RFC→research · FDR→features · HO→handoffs · 그 밖→records), 도메인 조건은 docs/specs/<name>.md`;
  if (seg[0] === 'rules' && seg.length > 1 && !RULES_ALLOW.includes(seg[1])) return `rules/${seg[1]}는 만들지 않는다 — rules/는 ${RULES_ALLOW.slice(0, 4).join('·')}뿐. 방법론은 .harness/ (템플릿에서만 고친다)`;
  return null;
}

/**
 * 실제 저장소의 git 설정을 바꾸는 명령을 거부한다(실증 O45 — 리뷰 세션이 .git/config에 user.name을 심어 이후 커밋 작성자가 오염).
 * 대상 폴더(-C · 앞선 cd · 없으면 cwd)가 이 저장소 안이면 거부 · --global/--system은 어디서든 거부(모든 저장소의 작성자가 바뀜).
 * 시험 clone(저장소 밖 폴더) · -f 지정 파일 · `git -c k=v`(그 명령만)는 허용.
 */
export function judgeGitConfig(cmd, { root, cwd }) {
  for (const w of gitConfigWrites(cmd)) {
    if (w.scope === 'file') continue;
    if (w.scope === 'global') return `git 전역 설정을 바꾸지 않는다(${w.text}) — 모든 저장소의 커밋 작성자 · 설정이 바뀐다. 한 명령에만 필요하면 \`git -c 키=값 …\`, 시험이면 시험 clone 안에서 --local로 (실증 O45)`;
    const abs = resolve(cwd, w.dir ?? '.'); const rel = relative(root, abs);
    if (!rel.startsWith('..') && !isAbsolute(rel)) return `이 저장소의 git 설정을 바꾸지 않는다(${w.text}) — 커밋 작성자 · 동작이 사람 모르게 바뀐다. 한 명령에만 필요하면 \`git -c 키=값 …\`, 시험이면 저장소 밖 임시 clone에서(\`git -C <임시 폴더> config …\`). 꼭 바꿔야 하면 사람이 직접 (실증 O45)`;
  }
  return null;
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `[guard-scratch] ${reason}` } }));
}

if (process.argv.includes('--self-test')) {
  const root = resolve('/repo');
  const ctx = { root, cwd: root, scratchpad: resolve('/tmp/sp'), config: { rootAllow: ['Makefile'], scratchDir: '.scratch', nested: ['mockup-template'] }, tracked: new Set(['src', 'README.md']) };
  const cases = [
    ['mockup-template/qa/QA-1/.tmp-probe.log', null], ['mockup-template/docs/newdir/x.md', null],   // 중첩 저장소 안은 그 저장소 규칙
    ['src/a.ts', null], ['.tmp-probe.mjs', 'deny'], ['.harness/scripts/probe-x.mjs', 'deny'], ['.scratch/probe-x.mjs', null], ['docs/features/FDR-1/evidence/run.log', null], ['docs/prompts/x.md', 'deny'], ['docs/decisions/ADR-1.md', null], ['docs/research/RFC-1/rfc.md', null], ['docs/handoffs/HO-1/request.md', null], ['docs/records/INC-1.md', null], ['docs/README.md', null], ['rules/packs/x.md', 'deny'], ['rules/domain/x.md', null],
    ['newfile.txt', 'deny'], ['.harnessc/agents/dev.md', null], ['.harnessc', null], ['.harnessc2', 'deny'], ['.harnessd', 'deny'], ['Makefile', null], ['README.md', null], ['/tmp/sp/x.log', null], ['../outside/x.log', null], ['app/build.log', 'deny'], ['docs/x/_assets/a.log', null],
  ];
  let fail = 0;
  for (const [p, want] of cases) { const got = judge(p, ctx) ? 'deny' : null; if (got !== want) { fail++; console.error(`FAIL ${p}: want ${want} got ${got}`); } }
  const ctxP = { ...ctx, config: { ...ctx.config, productDeclared: true } };
  for (const [p, want] of [['newdir', null], ['newfile.txt', null], ['.tmp-probe.mjs', 'deny'], ['docs/prompts/x.md', 'deny'], ['rules/packs/x.md', 'deny']]) { const got = judge(p, ctxP) ? 'deny' : null; if (got !== want) { fail++; console.error(`FAIL work.product 선언 ${p}: want ${want} got ${got}`); } }
  const bt = writeTargets('node x.mjs > .tmp-out.log 2>&1; echo hi | tee -a app/build.log; cp a b.txt; mkdir -p .scratch/s; Out-File -FilePath C:\\x\\y.log');
  const wantT = ['.tmp-out.log', 'app/build.log', 'b.txt', '.scratch/s', 'C:\\x\\y.log'];
  if (JSON.stringify([...bt].sort()) !== JSON.stringify([...wantT].sort())) { fail++; console.error('FAIL targets', bt); }
  // git config 쓰기(O45) — 이 저장소 안 · 전역은 거부 / 저장소 밖 시험 clone · -f · git -c · 읽기는 허용
  const gcases = [
    ['git config user.name reviewer', 'deny'], ['git config --local user.email r@example.invalid', 'deny'], ['git config --global user.name r', 'deny'],
    ['git -C src config a.b c', 'deny'], ['cd sub && git config a.b c', 'deny'], ['git -C /tmp/t1 config user.name t', null], ['cd ../clone && git config user.name t', null],
    ['git config -f /tmp/x.cfg a.b c', null], ['git -c user.name=t commit -m x', null], ['git config --get user.name', null], ['git config user.name', null],
  ];
  for (const [c, want] of gcases) { const got = judgeGitConfig(c, ctx) ? 'deny' : null; if (got !== want) { fail++; console.error(`FAIL git config ${c}: want ${want} got ${got}`); } }
  console.log(fail ? `self-test FAIL (${fail})` : `self-test OK (경로 ${cases.length} · Bash 대상 추출 · git config ${gcases.length})`);
  process.exit(fail ? 1 : 0);
}

let raw = ''; try { raw = readFileSync(0, 'utf8'); } catch { /* */ }
let input = {}; try { input = JSON.parse(raw || '{}'); } catch { process.exit(0); }
const cwd = input.cwd || process.cwd();
let root = cwd; try { root = execSync('git rev-parse --show-toplevel', { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git 밖 */ }
const ctx = { root, cwd, scratchpad: input.scratchpad_dir || process.env.CLAUDE_SCRATCHPAD_DIR || '', config: loadConfig(root), tracked: trackedRoot(root) };
const tool = input.tool_name || '';
const ti = input.tool_input || {};
let reason = null;
if (/^(Write|Edit|NotebookEdit)$/.test(tool)) reason = judge(ti.file_path || ti.notebook_path, ctx);
else if (tool === 'Bash') {
  reason = judgeGitConfig(ti.command, ctx);
  if (!reason) for (const t of writeTargets(ti.command)) { reason = judge(t, ctx); if (reason) break; }
}
if (process.env.GUARD_SCRATCH_DEBUG) console.error(JSON.stringify({ tool, root, cwd, scratchpad: ctx.scratchpad, trackedCount: ctx.tracked.size, reason }));
if (reason) deny(reason);
process.exit(0);
