#!/usr/bin/env node
// harness-status.mjs — 세션 시작 컨텍스트 카드 (.harness/HARNESS.md §1 라우터). SessionStart 훅이 부른다.
// 출력은 짧게(≤ 300 토큰). 활성 기록·큐·협업·규칙 예산·다음 ID 형식만. 상세는 각 파일로.
// 세션 시작에 base 브랜치(harness.yaml work.base · 기본 main)를 origin에서 받는다 — fast-forward만. 로컬 커밋이 있거나 갈라졌거나 로컬 변경이 겹치면 받지 않고 경고 한 줄.
//   다른 개발자가 병합한 기록 · 규칙 · 요구를 모른 채 시작하지 않게(ADR-261116-session-sync-base). 네트워크 없음 · 인증 실패 · 시간 초과(5초)는 한 줄 알리고 넘어간다. HARNESS_NO_FETCH=1이면 하지 않는다.
// --json: 기계 출력 한 줄(계약 harnessc.status/1 — ADR-261201-script-json). 글 카드는 그대로.
// --self-test: 빈 저장소 모형에서 출력이 나오는지 · base 받기(받음 · 앞섬 · 갈라짐 · 겹침 · origin 없음 · 다른 브랜치)를 확인.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { localYymmdd } from './lib/dates.mjs';   // 날짜는 로컬로 한 곳에서(실증 O53)
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReferences, refPath, dirtyReadOnlyRefs } from './lib/refs.mjs';
import { listRecords, recordDir } from './lib/records.mjs';
import { hooksPathNote, gitConfigRisks } from './lib/gates.mjs';
import { git as runGit, node as runNode, SAFE_REF } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { checkShape } from './lib/json-contract.mjs';

const ROOT = process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
const records = (root) => listRecords(root);

function activeFdrs(root) {
  const out = [];
  for (const r of records(root).filter((r) => r.name.startsWith('FDR-'))) {
    const n = r.name; const base = r.path;
    const head = rd(join(base, 'manifest.yaml')) || rd(join(base, 'fdr.md')) || rd(base);
    const status = yamlScalar(head, 'status') || '?';
    if (['closed', 'abandoned'].includes(status)) continue;
    const resume = ((rd(join(base, 'session-log.md')) || rd(join(base, 'fdr.md')).split(/^## 세션 로그[^\n]*$/m)[1] || '').match(/재개점[:：]\s*(.+)/g) || []).pop() || '';   // lite는 본문 안 표에서
    // resume · stage: 없으면 null · 세션 로그 표 칸을 자른 찌꺼기(끝 「 |」)는 뗀다 — 계약 값이 되므로(리뷰 P2)
    out.push({ id: n.replace(/\.md$/, ''), status, stage: yamlScalar(head, 'current_stage') || null, resume: resume.replace(/재개점[:：]\s*/, '').replace(/\s*\|.*$/, '').trim().slice(0, 60) || null });
  }
  return out;
}
/** 큐(열림 · 차단)와 닫히지 않은 핸드오프 상태별 수 — queue는 docs/queue가 없으면 빈 객체 */
function queueData(root) {
  const q = join(root, 'docs', 'queue');
  const queue = {};
  if (existsSync(q)) for (const k of ['PG', 'QA', 'HR', 'BL']) {
    let open = 0, blocking = 0;
    for (const f of readdirSync(q).filter((f) => f.startsWith(k + '-') && f.endsWith('.md'))) { const t = rd(join(q, f)); if (!/^state:\s*(decided|closed|done)/m.test(t)) { open++; if (/^blocking:\s*true/m.test(t)) blocking++; } }
    queue[k] = { open, blocking };
  }
  const handoffs = {};
  for (const r of records(root).filter((r) => r.name.startsWith('HO-'))) { const s = (rd(join(r.path, 'request.md')).match(/^- 상태:\s*(\S+)/m) || [])[1] || '?'; if (s !== 'closed') handoffs[s] = (handoffs[s] || 0) + 1; }
  return { queue, handoffs };
}
function queueLine({ queue, handoffs }) {
  const parts = Object.entries(queue).map(([k, { open, blocking }]) => `${k} ${open}${blocking ? `(차단 ${blocking})` : ''}`);
  if (Object.keys(handoffs).length) parts.push(`핸드오프 ${Object.entries(handoffs).map(([s, n]) => `${s} ${n}`).join('/')}`);
  return parts.length ? `큐: ${parts.join(' · ')}` : '큐: 비어 있음';
}
function collabLines(root, hy) {
  return parseReferences(hy).filter((r) => r.role === 'collab').map((r) => {
    const p = refPath(root, r);
    if (!existsSync(p)) return `협업: ${r.path} (체크아웃 없음 — clone 필요)`;
    const mt = join(p, 'meetings');
    const last = existsSync(mt) ? readdirSync(mt).filter((f) => /^MTG-/.test(f)).sort().pop() : undefined;
    const confirmed = last && /\[x\]\s*우리/i.test(rd(join(mt, last, 'minutes.md')));
    const open = (rd(join(p, 'questions', 'open-questions.md')).match(/\|\s*open\s*\|/g) || []).length;
    const dd = join(p, 'decisions');
    const proposed = existsSync(dd) ? readdirSync(dd).filter((f) => /^DEC-/.test(f) && /^- 상태:\s*proposed/m.test(rd(join(dd, f)))).length : 0;
    return `협업: ${r.path} · 최근 회의 ${last || '없음'}${last && !confirmed ? '(회의록 미확인)' : ''} · 미답 질문 ${open} · 미합의 DEC ${proposed}`;
  });
}
function mockupLines(root, hy) {
  return parseReferences(hy).filter((r) => r.role === 'mockup').map((r) => {
    const p = refPath(root, r);
    if (!existsSync(p)) return `목업: ${r.path} (체크아웃 없음 — clone 필요)`;
    const base = join(p, 'screens'); const st = { confirmed: 0, ready: 0, draft: 0, reopened: 0 };
    if (existsSync(base)) for (const m of readdirSync(base, { withFileTypes: true })) { if (!m.isDirectory() || m.name.startsWith('_')) continue; for (const s of readdirSync(join(base, m.name))) { const v = yamlScalar(rd(join(base, m.name, s, 'rev.yaml')), 'visual_status'); if (v in st) st[v]++; } }
    const qa = join(p, 'qa'); const open = existsSync(qa) ? readdirSync(qa).filter((n) => /^QA-/.test(n) && /^state:\s*(open|reopened)/m.test(rd(join(qa, n, 'report.md')))).length : 0;
    return `목업: ${r.path} · 확정 ${st.confirmed} · 확정 대기 ${st.ready} · 초안 ${st.draft}${st.reopened ? ` · 재개 ${st.reopened}` : ''}${open ? ` · QA 열림 ${open}` : ''}`;
  });
}
/** 상시 규칙의 파일별 크기와 경로 범위 규칙 — files: 상시 로드(예산에 듦) · scoped: 머리말 paths가 있는 .claude/rules/*.md(그 경로를 다룰 때만 로드 · 예산 밖) */
function rulesFiles(root) {
  const files = []; const scoped = []; const kb1 = (n) => Math.round(n / 102.4) / 10;
  for (const f of ['.harness/HARNESS.md', 'rules/product.md', 'AGENTS.md', 'CLAUDE.md']) if (existsSync(join(root, f))) files.push({ path: f, bytes: statSync(join(root, f)).size });
  const rules = join(root, '.claude', 'rules');
  if (existsSync(rules)) for (const f of readdirSync(rules).filter((n) => n.endsWith('.md')).sort()) {
    const t = rd(join(rules, f)); const head = t.startsWith('---') ? t.split('---')[1] || '' : '';
    if (/^paths:/m.test(head)) scoped.push({ path: `.claude/rules/${f}`, paths: [...(head.split(/^paths:\s*$/m)[1] || '').matchAll(/^\s*-\s*["']?([^"'\n]+?)["']?\s*$/gm)].map((m) => m[1]) });
    else files.push({ path: `.claude/rules/${f}`, bytes: t.length });
  }
  return { bytes: files.reduce((a, x) => a + x.bytes, 0), files: files.map((x) => ({ path: x.path, kb: kb1(x.bytes) })), scoped };
}
function alwaysOnKb(root) { return Math.round(rulesFiles(root).bytes / 1024); }

/** 런타임과 무관한 하한의 상태(ADR-261130-runtime-neutral-gates) — 문제가 있을 때만 줄을 낸다.
 *  G0 pre-commit이 꺼져 있으면(core.hooksPath 미설정) 게이트 없이 일하게 된다 · R3 읽기 전용 참조 저장소가 더럽다(lint ㉑과 같은 판정) */
export function gateLines(root, hy) {
  const out = [];
  const g0 = hooksPathNote(root); if (g0) out.push(g0);
  out.push(...gitConfigRisks(root));   // G1 로컬 git 설정 위험 키(O45 — 쓰기 전 훅이 못 본 길의 결과)
  const dirty = dirtyReadOnlyRefs(root, hy);
  if (dirty.length) out.push(`⚠ 읽기 전용 참조 저장소에 고친 흔적: ${dirty.map((d) => `${d.path} ${d.count}건`).join(' · ')} — 커밋 전에 lint ㉑이 막는다. 되돌리거나 그 저장소 담당에게`);
  return out;
}

/** 카드의 데이터 — 글 카드(card)와 기계 출력(--json · 계약 harnessc.status/1 · ADR-261201-script-json)이 같은 원천을 쓴다.
 *  키 추가는 같은 버전에서 허용, 제거 · 이름 · 뜻 변경은 /2로 */
export function statusData(root) {
  const hy = rd(join(root, 'harness.yaml'));
  const budget = Number(yamlScalar(hy, 'always_on_kb') || 25);
  const kb = alwaysOnKb(root);
  const today = localYymmdd();
  const wtDir = ((hy.match(/^work:[^\n]*\n((?:[ \t]+.*\n?)*)/m) || [])[1] || '').match(/^\s*dir:\s*(\S+)/m)?.[1] || '.worktrees';
  const wts = existsSync(join(root, wtDir)) ? readdirSync(join(root, wtDir)).filter((n) => existsSync(join(root, wtDir, n, '.git'))) : [];
  const stale = wts.filter((n) => { const h = rd(join(root, recordDir(n), n, 'manifest.yaml')) || rd(join(root, recordDir(n), n, 'fdr.md')) || rd(join(root, recordDir(n), n, 'rfc.md')); return /^(closed|abandoned|concluded)$/i.test(yamlScalar(h, 'status') || (h.match(/^- 상태:\s*(\S+)/m) || [])[1] || ''); });
  let clutter; try { clutter = String(runNode(root, ['.harness/scripts/check-clutter.mjs', '--report'], { quiet: true })).trim(); } catch { clutter = '잡동사니: (check-clutter 없음)'; }
  return {
    schema: 'harnessc.status/1',
    harness: yamlScalar(hy, 'harness') || null, tier: yamlScalar(hy, 'tier') || null,
    rules: (() => { const rf = rulesFiles(root); return { kb, budgetKb: budget, over: kb > budget, files: rf.files, scoped: rf.scoped }; })(),
    activeFdrs: activeFdrs(root),
    ...queueData(root),
    collab: collabLines(root, hy), mockup: mockupLines(root, hy),
    worktrees: { open: wts, stale },
    clutter, gates: gateLines(root, hy),
    nextId: `<TYPE>-${today}-<slug>`,
  };
}

function card(root, d = statusData(root)) {
  const lines = [];
  lines.push(`harnessC ${d.harness || '?'} · tier ${d.tier || '?'} · 규칙 ${d.rules.kb}KB/${d.rules.budgetKb}KB${d.rules.over ? ' ⚠초과' : ''}`);
  const fdrs = d.activeFdrs.filter((f) => f.status !== 'shipped');
  lines.push(fdrs.length ? `활성 FDR ${fdrs.length}: ` + fdrs.slice(0, 5).map((f) => `${f.id}(${f.status}${f.stage ? ' s' + f.stage : ''})${f.resume ? ' 재개점: ' + f.resume : ''}`).join(' · ') : '활성 FDR 없음');
  const shipped = d.activeFdrs.length - fdrs.length;
  if (shipped) lines.push(`shipped ${shipped}건 · 종결 확인`);
  lines.push(queueLine(d));
  lines.push(...d.collab);
  lines.push(...d.mockup);
  const { open: wts, stale } = d.worktrees;
  if (wts.length) lines.push(`worktree ${wts.length}: ${wts.join(' · ')}${stale.length ? ` ⚠ 닫힌 기록 ${stale.length} → work.mjs gc --apply` : ''}`);
  lines.push(d.clutter);
  lines.push(...d.gates);
  lines.push(`새 ID ${d.nextId} (node .harness/scripts/new-doc.mjs) · 기록 docs/{decisions,research,features,handoffs,records} · 스펙 docs/specs/index.md · 규칙 .harness/HARNESS.md`);
  return lines.join('\n');
}

/** base를 origin에서 받는다(ff만). 카드에 넣을 한 줄 또는 ''(git 아님 · origin 없음 · 끔). 저장소 상태는 ff 말고 바꾸지 않는다 */
export function syncBase(root, { timeout = 5000 } = {}) {
  if (process.env.HARNESS_NO_FETCH === '1') return '';
  const hy = rd(join(root, 'harness.yaml'));
  const base = ((hy.match(/^work:[^\n]*\n((?:[ \t]+.*\n?)*)/m) || [])[1] || '').match(/^\s*base:\s*([^\s#]+)/m)?.[1] || 'main';
  const env = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' };
  const g = (args, t = 3000) => runGit(root, args, { timeout: t, env });   // 인자 배열(셸 없음 — lib/run.mjs)
  if (!SAFE_REF.test(base)) return `⚠ harness.yaml work.base(${JSON.stringify(base)})가 브랜치 이름 꼴이 아니다 — 원격을 받지 않았다`;
  try { g(['rev-parse', '--is-inside-work-tree']); g(['remote', 'get-url', 'origin']); } catch { return ''; }
  try { g(['fetch', '-q', 'origin', base], timeout); }
  catch (e) { return `원격: origin/${base}를 받지 못함(${e.signal === 'SIGTERM' || /ETIMEDOUT/.test(String(e.code)) ? '시간 초과' : '네트워크 · 인증'}) — 최신이 아닐 수 있다. git pull 뒤 시작`; }
  let behind = 0, ahead = 0;
  try { [behind, ahead] = g(['rev-list', '--left-right', '--count', `origin/${base}...${base}`]).split(/\s+/).map(Number); } catch { return ''; }
  let head = ''; try { head = g(['symbolic-ref', '-q', '--short', 'HEAD']); } catch { /* detached */ }
  if (!behind && !ahead) return '';
  if (behind && ahead) return `⚠ 원격: ${base}가 origin과 갈라짐(뒤 ${behind} · 앞 ${ahead}) — 받지 않았다. 병합 · 푸시를 정리한 뒤 시작`;
  if (ahead) return `원격: ${base}가 origin보다 ${ahead} 앞 — 푸시 안 됨`;
  if (head !== base) return `⚠ 원격: ${base}가 origin보다 ${behind} 뒤 — 지금 브랜치(${head || 'detached'})라 받지 않았다. 새 작업은 최신 origin/${base}에서`;
  try { g(['merge', '--ff-only', '-q', `origin/${base}`], 15000); return `원격: ${base} ← origin ${behind}개 받음(ff)`; }
  catch { return `⚠ 원격: ${base}가 origin보다 ${behind} 뒤 — 받지 못함(로컬 변경이 겹침). 로컬 변경을 정리하고 git pull 뒤 시작`; }
}

/** 로컬 전용 생성 인덱스만 다시 만든다(build-index --local) — 추적 생성물(specs/index.md)은 건드리지 않는다. 실패해도 카드는 낸다 */
export function refreshLocalIndexes(root) { try { const bi = join(root, '.harness', 'scripts', 'build-index.mjs'); if (existsSync(bi)) runNode(root, [bi, '--root', root, '--local'], { quiet: true, timeout: 20000 }); } catch { /* */ } }

if (process.argv.includes('--self-test')) {
  const { execSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const out = card(ROOT);
  const n = out.split('\n').length;
  let ok = /harnessC/.test(out) && n >= 5 && n <= 8;
  // 세션 시작이 로컬 인덱스를 만든다(--local — 추적 생성물은 그대로): 스크립트 사본을 둔 모형 저장소에서
  const { mkdirSync, rmSync, writeFileSync, copyFileSync } = await import('node:fs');
  const t = join(ROOT, '.harness', '.status-selftest'); rmSync(t, { recursive: true, force: true });
  for (const d of ['.harness/scripts/lib', 'docs/queue', 'docs/specs']) mkdirSync(join(t, d), { recursive: true });
  for (const f of ['build-index.mjs', 'lib/records.mjs', 'lib/generated-index.mjs', 'lib/json-contract.mjs', 'lib/run.mjs', 'lib/dates.mjs']) copyFileSync(join(ROOT, '.harness', 'scripts', f), join(t, '.harness', 'scripts', f));
  writeFileSync(join(t, 'docs', 'specs', 'index.md'), '손댐\n'); refreshLocalIndexes(t);
  const made = existsSync(join(t, 'docs', 'INDEX.generated.md')) && existsSync(join(t, 'docs', 'queue', 'INDEX.generated.md')) && readFileSync(join(t, 'docs', 'specs', 'index.md'), 'utf8') === '손댐\n';
  rmSync(t, { recursive: true, force: true }); if (!made) ok = false;
  // base 받기 — 맨 저장소(origin) · 내 복제 · 남의 복제로
  const sfail = [];
  { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const w = mkdtempSync(join(tmpdir(), 'status-sync-')); const x = (c, cwd) => execSync(`git -c user.name=t -c user.email=t@t -c init.defaultBranch=main ${c}`, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
    const commit = (cwd, f, s) => { writeFileSync(join(cwd, f), s); x(`add ${f}`, cwd); x(`commit -q -m ${f}`, cwd); };
    try {
      const o = join(w, 'o.git'); const me = join(w, 'me'); const you = join(w, 'you');
      x(`init -q --bare "${o}"`, w); x(`clone -q "${o}" me`, w); writeFileSync(join(me, 'harness.yaml'), 'work:\n  base: main\n'); x('add harness.yaml', me); x('commit -q -m init', me); x('push -q origin main', me); x(`clone -q "${o}" you`, w);
      const was = process.env.HARNESS_NO_FETCH; delete process.env.HARNESS_NO_FETCH;
      if (syncBase(me) !== '') sfail.push('최신인데 줄을 냈다');
      // G0 — pre-commit 파일이 있는데 core.hooksPath가 없으면 경고 · 켜면 조용 · pre-commit 파일이 없는 저장소는 대상 아님
      if (gateLines(me, '').length) sfail.push('G0: 게이트 파일 없는 저장소에 경고');
      mkdirSync(join(me, '.harness', 'scripts', 'git-hooks'), { recursive: true }); writeFileSync(join(me, '.harness', 'scripts', 'git-hooks', 'pre-commit'), '#!/bin/sh\n');
      if (!/pre-commit 꺼짐/.test(gateLines(me, '').join(''))) sfail.push('G0: 꺼짐을 못 봄');
      x('config core.hooksPath C:/Users/SECRETUSER/hooks', me); { const l = gateLines(me, '').join(''); if (!/pre-commit 꺼짐/.test(l) || /SECRETUSER/.test(l)) sfail.push('G0: 다른 자리를 못 보거나 값(경로)을 실음(값 0): ' + l); }
      x('config core.hooksPath .harness/scripts/git-hooks', me); if (gateLines(me, '').length) sfail.push('G0: 켜졌는데 경고');
      rmSync(join(me, '.harness'), { recursive: true, force: true }); x('config --unset core.hooksPath', me);
      commit(you, 'a.md', 'a\n'); x('push -q origin main', you);
      writeFileSync(join(me, 'loose.txt'), '안 겹치는 미추적\n');
      const r1 = syncBase(me); if (!/1개 받음/.test(r1) || !existsSync(join(me, 'a.md')) || !existsSync(join(me, 'loose.txt'))) sfail.push('ff 받기: ' + r1);
      commit(me, 'b.md', 'b\n'); if (!/1 앞/.test(syncBase(me))) sfail.push('앞섬');
      commit(you, 'c.md', 'c\n'); x('push -q origin main', you); const head = x('rev-parse HEAD', me);
      if (!/갈라짐/.test(syncBase(me)) || x('rev-parse HEAD', me) !== head) sfail.push('갈라짐인데 바꿈');
      x('reset -q --hard origin/main~1', me); x('fetch -q origin', me); writeFileSync(join(me, 'c.md'), '내 미커밋\n');
      const r4 = syncBase(me); if (!/겹침/.test(r4) || readFileSync(join(me, 'c.md'), 'utf8') !== '내 미커밋\n') sfail.push('겹침: ' + r4);
      rmSync(join(me, 'c.md')); x('checkout -q -b fdr/x', me); if (!/지금 브랜치\(fdr\/x\)/.test(syncBase(me))) sfail.push('다른 브랜치');
      x('remote remove origin', me); if (syncBase(me) !== '') sfail.push('origin 없음');
      process.env.HARNESS_NO_FETCH = '1'; x(`remote add origin "${o}"`, me); if (syncBase(me) !== '') sfail.push('끔');
      if (was === undefined) delete process.env.HARNESS_NO_FETCH; else process.env.HARNESS_NO_FETCH = was;
    } catch (e) { sfail.push('예외: ' + e.message.split('\n')[0]); }
    rmSync(w, { recursive: true, force: true }); }
  if (sfail.length) ok = false;
  // --json 계약(harnessc.status/1): 첫 키 schema · 필수 키 · 글 카드와 같은 원천 · CLI가 한 줄 JSON을 낸다
  const jfail = [];
  // 활성 FDR이 있는 모형 — 템플릿 자신은 activeFdrs가 []라 원소 모양이 검사되지 않았다(리뷰 잔여 P1). 원소 키 · stage · resume(찌꺼기 뗌 · 없으면 null)까지
  { const { mkdtempSync, mkdirSync: md, writeFileSync: wf, rmSync: rm } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'status-fdr-'));
    try {
      md(join(t, 'docs', 'features', 'FDR-000000-a'), { recursive: true }); md(join(t, 'docs', 'features', 'FDR-000000-b'), { recursive: true });
      wf(join(t, 'harness.yaml'), 'harness: 0\ntier: S\n');
      wf(join(t, 'docs', 'features', 'FDR-000000-a', 'manifest.yaml'), 'id: FDR-000000-a\nstatus: in-progress\ncurrent_stage: 2\n');
      wf(join(t, 'docs', 'features', 'FDR-000000-a', 'session-log.md'), '| 날짜 | 재개점: §2 구현 | 남은 일 |\n');
      wf(join(t, 'docs', 'features', 'FDR-000000-b', 'fdr.md'), '---\nid: FDR-000000-b\nstatus: draft\n---\n# b\n');
      const d = statusData(t); jfail.push(...checkShape(d, 'harnessc.status/1').map((e) => '활성 FDR 모형: ' + e));
      const a = d.activeFdrs.find((f) => f.id === 'FDR-000000-a'); const b = d.activeFdrs.find((f) => f.id === 'FDR-000000-b');
      if (!a || a.status !== 'in-progress' || a.stage !== '2' || a.resume !== '§2 구현' || !b || b.stage !== null || b.resume !== null) jfail.push('activeFdrs 원소 값: ' + JSON.stringify(d.activeFdrs));
    } catch (e) { jfail.push('활성 FDR 모형 예외: ' + e.message.split(String.fromCharCode(10))[0]); }
    rm(t, { recursive: true, force: true }); }
  // G1 연결 — 로컬 user.name이 전역과 다르면 세션 카드 gates에 경고가 실린다(O45 결과 쪽 하한 · 판정 자체는 lib/gates.mjs --self-test)
  { const { mkdtempSync, writeFileSync: wf, rmSync: rm } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'status-g1-')); const saved = { g: process.env.GIT_CONFIG_GLOBAL, n: process.env.GIT_CONFIG_NOSYSTEM };
    try {
      process.env.GIT_CONFIG_GLOBAL = join(t, 'global.cfg'); process.env.GIT_CONFIG_NOSYSTEM = '1'; wf(join(t, 'global.cfg'), '[user]\n\tname = kim\n');
      execSync('git init -q && git config --local user.name reviewer', { cwd: t, stdio: 'ignore', shell: true });   // shell-ok: self-test 임시 저장소 · 고정 값
      if (!gateLines(t, '').some((l) => /유효 user\.name가 전역과 다르다/.test(l) && !l.includes('reviewer'))) jfail.push('세션 카드 gates에 로컬 이름 경고 없음(G1 연결)');
    } catch (e) { jfail.push('G1 연결 예외: ' + e.message.split(String.fromCharCode(10))[0]); }
    for (const [k, v] of [['GIT_CONFIG_GLOBAL', saved.g], ['GIT_CONFIG_NOSYSTEM', saved.n]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rm(t, { recursive: true, force: true }); }
  { const d = statusData(ROOT); jfail.push(...checkShape(d, 'harnessc.status/1'));   // 정확한 키 집합(중첩 포함) — lib/json-contract.mjs
    if (!d.rules.files.some((f) => f.path === '.harness/HARNESS.md' && f.kb > 0)) jfail.push('rules.files에 HARNESS.md 없음');
    if (existsSync(join(ROOT, '.claude', 'rules', 'docs.md')) && !d.rules.scoped.some((s) => s.path === '.claude/rules/docs.md' && s.paths.includes('docs/**'))) jfail.push('rules.scoped에 docs.md(docs/**) 없음');
    if (d.rules.files.some((f) => d.rules.scoped.some((s) => s.path === f.path))) jfail.push('scoped 규칙이 files(예산)에도 듦');
    if (card(ROOT, d) !== out) jfail.push('글 카드 ≠ 데이터로 그린 카드');
    try { const j = JSON.parse(execSync(`"${process.execPath}" "${fileURLToPath(import.meta.url)}" --root "${ROOT}" --json`, { encoding: 'utf8', env: { ...process.env, HARNESS_NO_FETCH: '1' } }).trim());   // shell-ok: self-test 임시 저장소 · 고정 값
      if (!('sync' in j)) jfail.push('CLI --json: sync 없음'); jfail.push(...checkShape(j, 'harnessc.status/1').map((e) => 'CLI ' + e)); } catch (e) { jfail.push('CLI --json: ' + e.message.split('\n')[0]); } }
  if (jfail.length) ok = false;
  console.log(ok ? `self-test OK (카드 ${n}줄 · 로컬 인덱스 생성·추적 생성물 그대로 · G0 3 · base 받기 7(최신·ff·앞섬·갈라짐·겹침·다른 브랜치·origin 없음·끔) · --json 계약 harnessc.status/1)` : 'self-test FAIL\n' + out + (made ? '' : '\n로컬 인덱스 미생성 또는 추적 생성물을 고침') + (sfail.length ? '\nbase 받기: ' + sfail.join(' · ') : '') + (jfail.length ? '\n--json: ' + jfail.join(' · ') : ''));
  process.exit(ok ? 0 : 1);
}
// base를 먼저 받는다(카드가 받은 뒤 상태를 보이게). 로컬 전용 생성 인덱스(docs/INDEX.generated.md 등 — git에 없다)를 세션마다 새로 만든다. 실패해도 카드는 낸다
const synced = syncBase(ROOT);
refreshLocalIndexes(ROOT);
// --json: 기계 출력 한 줄(계약 harnessc.status/1 · sync = 원격 받기 한 줄 또는 null) — 글 카드와 같은 원천
if (process.argv.includes('--json')) console.log(JSON.stringify({ ...statusData(ROOT), sync: synced || null }));
else console.log((synced ? synced + '\n' : '') + card(ROOT));
