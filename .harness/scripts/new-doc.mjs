#!/usr/bin/env node
// new-doc.mjs — 기록 생성기 (.harness/HARNESS.md §3). 템플릿 복사·ID 채번(date-slug)·귀속 머리·manifest·세션 로그를 한 동작으로.
// 사용: node .harness/scripts/new-doc.mjs <종류> <slug> "<제목>" [--agent "<에이전트(모델)>"] [--owner <담당>] [--profile lite|standard|full] [--ref <role>|--root <경로>]
//       귀속 머리에 담당(그 세션을 돌리는 사람)을 붙인다 — `작성: <에이전트(모델)> · 담당 <사람> · <날짜>`. 값은 --owner → HARNESS_OWNER → git config user.name. 모르면 거부. 협업 저장소 기록(mtg·dec)에는 붙이지 않는다
//   종류: adr(→ docs/decisions) rfc(→ docs/research) fdr(→ docs/features) ho(→ docs/handoffs) plan inc retro(→ docs/records) · pg qa hr bl(→ docs/queue) · spec(→ docs/specs) · runbook(→ rules/runbooks) · mtg dec(→ 협업 저장소, --ref collab)
//       node .harness/scripts/new-doc.mjs reply <HO-ID> --agent "<에이전트(모델)>" [--result]   핸드오프 응답(NN-<에이전트>.md) · 결과(result.md)
// 폴더는 늘지 않는다 — 자리는 lib/records.mjs가 정한다. --self-test: 임시 루트에서 전 종류 생성 후 ID·치환·충돌(-2)·거부 확인.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { localDate, localYymmdd } from './lib/dates.mjs';   // 날짜는 로컬로 한 곳에서(실증 O53)
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runResult } from './lib/run.mjs';   // 외부 명령은 셸 없이 인자 배열(lint ㉔)
import { findReference, refPath } from './lib/refs.mjs';
import { RECORD_DIRS, DOCS_DIRS, recordDir, ownerOf, withOwner, ownerConfigMismatch } from './lib/records.mjs';
/** 로컬 ≠ 전역 이름 경고 — 이름 값은 싣지 않는다(출력이 익스텐션 화면에 오를 수 있다 · 값 0 · lib/records.mjs self-test가 값 없음을 본다) */
const s0OwnerSrc = () => { const t = readFileSync(fileURLToPath(import.meta.url), 'utf8'); const i = t.lastIndexOf('if (mm) console.error('); /* 마지막 = 실제 호출(이 줄의 문자열이 먼저 나온다) */ return t.slice(i, t.indexOf(';', i)); };
export const OWNER_MISMATCH_WARN = `경고: 이 저장소의 로컬 git user.name이 전역과 다르다 — 담당을 로컬 이름으로 적는다(값은 싣지 않는다 — 출력은 화면에 오를 수 있다 · 값 0). 의도한 것이 아니면 사람이 \`git config --local --unset user.name\` 후 다시 만들거나 --owner로 정한다 (실증 O45)`;
import { checkShape } from './lib/json-contract.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(HERE, '..', '..');

const KINDS = {
  fdr: { dir: RECORD_DIRS.FDR, prefix: 'FDR' },
  adr: { dir: RECORD_DIRS.ADR, prefix: 'ADR', tpl: 'ADR-template.md' },
  rfc: { dir: RECORD_DIRS.RFC, prefix: 'RFC', tpl: 'RFC-template.md', folder: 'rfc.md' },
  plan: { dir: RECORD_DIRS.PLAN, prefix: 'PLAN', tpl: 'PLAN-template.md' },
  inc: { dir: RECORD_DIRS.INC, prefix: 'INC', tpl: 'INC-template.md' },
  retro: { dir: RECORD_DIRS.RETRO, prefix: 'RETRO', tpl: 'RETRO-template.md' },
  ho: { dir: RECORD_DIRS.HO, prefix: 'HO', tplDir: 'HO', evidence: true },
  pg: { dir: 'docs/queue', prefix: 'PG', tpl: 'PG-template.md' },
  qa: { dir: 'docs/queue', prefix: 'QA', tpl: 'QUEUE-template.md', source: 'qa' },
  hr: { dir: 'docs/queue', prefix: 'HR', tpl: 'QUEUE-template.md', source: 'human-run' },
  bl: { dir: 'docs/queue', prefix: 'BL', tpl: 'QUEUE-template.md', source: 'backlog' },
  runbook: { dir: 'rules/runbooks', prefix: 'RB', tpl: 'runbook-template.md' },
  spec: { dir: 'docs/specs', prefix: 'SPEC', tpl: 'spec-template.md', capability: true },
  mtg: { dir: 'meetings', prefix: 'MTG', tplDir: 'MTG', ref: true },
  dec: { dir: 'decisions', prefix: 'DEC', tpl: 'DEC-template.md', ref: true },
};

const today = () => localYymmdd();
const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
const fill = (text, vars) => text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));

function allocate(root, k, slug) {
  const base = `${k.prefix}-${today()}-${slug}`;
  const dir = join(root, k.dir);
  mkdirSync(dir, { recursive: true });
  const folder = Boolean(k.folder || k.tplDir || k.prefix === 'FDR');
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const out = join(dir, folder ? id : `${id}.md`);
    if (existsSync(join(dir, folder ? `${id}.md` : id))) continue;
    try {
      if (folder) mkdirSync(out);
      else writeFileSync(out, '', { flag: 'wx' });
      return { id, collided: n > 1 };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}
function copyDir(src, out, vars) {
  cpSync(src, out, { recursive: true });
  for (const f of readdirSync(out)) if (/\.(md|yaml)$/.test(f)) writeFileSync(join(out, f), fill(readFileSync(join(out, f), 'utf8'), vars));
}

export function create(root, kind, slug, title, { agent = '(모델 미확인)', profile, target } = {}) {
  const k = KINDS[kind];
  if (!k) throw new Error(`종류는 ${Object.keys(KINDS).join('|')}: ${kind}`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error(`slug는 영문 소문자·숫자·하이픈: ${slug}`);
  const tpl = join(root, '.harness', 'templates');
  if (k.ref) {
    if (!target) throw new Error(`${kind}는 협업 저장소에 만든다 — --ref collab (harness.yaml references role: collab) 또는 --root <경로>`);
    if (!existsSync(target)) throw new Error(`협업 저장소 체크아웃 없음: ${target}`);
  }
  const base = k.ref ? target : root;
  const date = localDate();
  const hy = kind === 'fdr' && existsSync(join(root, 'harness.yaml')) ? readFileSync(join(root, 'harness.yaml'), 'utf8') : '';
  const prof = profile || ({ S: 'lite', M: 'standard', L: 'full' }[yamlScalar(hy, 'tier') || 'M'] || 'standard');
  if (kind === 'fdr' && !['lite', 'standard', 'full'].includes(prof)) throw new Error(`--profile은 lite|standard|full: ${prof}`);
  if (k.capability) {
    const out = join(root, k.dir, slug);
    if (existsSync(join(out, 'spec.md'))) throw new Error(`이미 있음: ${out}`);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'spec.md'), fill(readFileSync(join(tpl, k.tpl), 'utf8'), { ID: slug, SLUG: slug, TITLE: title, DATE: date, AGENT: agent }), { flag: 'wx' });
    return { id: slug, path: out, collided: false };
  }
  const { id, collided } = allocate(base, k, slug);
  const vars = { ID: id, SLUG: slug, TITLE: title, DATE: date, AGENT: agent, SOURCE: k.source || '' };
  if (kind === 'fdr') {
    const out = join(root, k.dir, id);
    if (prof === 'lite') {
      mkdirSync(join(out, 'evidence'), { recursive: true });
      writeFileSync(join(out, 'fdr.md'), fill(readFileSync(join(tpl, 'FDR-lite-template.md'), 'utf8'), vars));
      return { id, path: out, collided, profile: prof };
    }
    const src = join(tpl, prof === 'full' ? 'FDR-full' : 'FDR-standard');
    if (!existsSync(src)) throw new Error(`템플릿 없음: ${src} (티어 L 오버레이 필요)`);
    copyDir(src, out, vars);
    mkdirSync(join(out, 'evidence', 'runs'), { recursive: true });
    writeFileSync(join(out, 'session-log.md'), `# ${id} 세션 로그\n\n| 날짜 | 에이전트 | 완료 | 가설 | 미결 | 재개점 |\n|---|---|---|---|---|---|\n| ${date} | ${agent} | 생성 | - | - | 재개점: Stage 1 spec 작성 |\n`);
    return { id, path: out, collided, profile: prof };
  }
  if (k.tplDir) { const out = join(base, k.dir, id); copyDir(join(tpl, k.tplDir), out, vars); if (k.evidence) mkdirSync(join(out, 'evidence'), { recursive: true }); return { id, path: out, collided }; }
  if (k.folder) { const out = join(base, k.dir, id); mkdirSync(join(out, 'evidence'), { recursive: true }); writeFileSync(join(out, k.folder), fill(readFileSync(join(tpl, k.tpl), 'utf8'), vars)); return { id, path: out, collided }; }
  const out = join(base, k.dir, `${id}.md`);
  writeFileSync(out, fill(readFileSync(join(tpl, k.tpl), 'utf8'), vars));
  return { id, path: out, collided };
}

/** 핸드오프 응답: docs/handoffs/<HO-ID>/NN-<에이전트>.md (NN = 기존 응답 수 + 1). --result면 result.md. 남의 파일은 고치지 않으므로 항상 새 파일. */
export function reply(root, hoId, { agent = '(모델 미확인)', result = false } = {}) {
  const dir = join(root, recordDir(hoId), hoId);
  if (!/^HO-/.test(hoId) || !existsSync(join(dir, 'request.md'))) throw new Error(`핸드오프 없음: ${recordDir(hoId)}/${hoId}/request.md`);
  const date = localDate();
  const tpl = join(root, '.harness', 'templates');
  if (result) {
    const out = join(dir, 'result.md');
    if (existsSync(out)) throw new Error(`이미 있음: ${out}`);
    writeFileSync(out, fill(readFileSync(join(tpl, 'HO-result.md'), 'utf8'), { ID: hoId, DATE: date, AGENT: agent }));
    return { id: hoId, path: out };
  }
  const nn = String(readdirSync(dir).filter((f) => /^\d{2}-/.test(f)).length + 1).padStart(2, '0');
  const who = (String(agent).toLowerCase().match(/[a-z0-9]+/) || ['agent'])[0];
  const out = join(dir, `${nn}-${who}.md`);
  writeFileSync(out, fill(readFileSync(join(tpl, 'HO-reply.md'), 'utf8'), { ID: hoId, NN: nn, DATE: date, AGENT: agent }));
  return { id: `${hoId}/${nn}-${who}`, path: out };
}

// 라이브러리로 import될 때(work.mjs promote 등)는 CLI·self-test를 돌리지 않는다
/** --json 기계 출력(계약 harnessc.new-doc/1 — ADR-261201-script-json). path는 저장소 기준 상대(/ 구분) */
export function jsonOut(r, root) { return { schema: 'harnessc.new-doc/1', id: r.id, path: relative(root, r.path).split(sep).join('/'), collided: Boolean(r.collided) }; }
const IS_MAIN = Boolean(process.argv[1]) && /new-doc\.mjs$/.test(process.argv[1]);
/** Git Bash(MSYS)가 `/`로 시작하는 인자를 설치 경로로 바꾼 흔적 — 「/init 정리」가 「C:/Program Files/Git/init 정리」가 된다(실증 O51). 보이면 그 조각, 없으면 null */
export function msysMangled(s) { const m = String(s ?? '').match(/[A-Za-z]:[\\/](?:[^"'`\n]*?[\\/])?Git[\\/](?:usr[\\/]|mingw64[\\/]|bin[\\/])?[^\s"'`]*/i); return m ? m[0] : null; }
if (IS_MAIN && process.argv.includes('--self-test')) {
  const tmp = join(HERE, '..', '.newdoc-selftest');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(tmp, 'docs'), { recursive: true });
  cpSync(join(DEFAULT_ROOT, '.harness', 'templates'), join(tmp, '.harness', 'templates'), { recursive: true });
  writeFileSync(join(tmp, 'harness.yaml'), 'tier: M\n');
  const fails = [];
  const noVars = (p) => /\{\{(ID|TITLE|DATE|SOURCE)\}\}/.test(readFileSync(p, 'utf8'));
  try {
    for (const kind of ['adr', 'plan', 'inc', 'retro', 'pg', 'qa', 'hr', 'bl', 'runbook']) {
      const r = create(tmp, kind, 'sample', '제목', { agent: 'test' });
      if (!existsSync(r.path) || noVars(r.path)) fails.push(`${kind} 미생성/치환 누락`);
      const want = { pg: 'docs/queue', qa: 'docs/queue', hr: 'docs/queue', bl: 'docs/queue', runbook: 'rules/runbooks' }[kind] || RECORD_DIRS[kind.toUpperCase()];
      if (!r.path.replace(/\\/g, '/').includes(`/${want}/`)) fails.push(`${kind} 자리 오류: ${r.path}`);
    }
    const rfc = create(tmp, 'rfc', 'q', '탐구', { agent: 'test' });
    if (!existsSync(join(rfc.path, 'rfc.md')) || !existsSync(join(rfc.path, 'evidence')) || !rfc.path.replace(/\\/g, '/').includes('/docs/research/')) fails.push('rfc 폴더(docs/research · rfc.md+evidence) 아님');
    const f1 = create(tmp, 'fdr', 'sample', '제목', { agent: 'test' });
    if (!existsSync(join(f1.path, 'manifest.yaml')) || !existsSync(join(f1.path, 'evidence', 'runs')) || !f1.path.replace(/\\/g, '/').includes('/docs/features/')) fails.push('fdr standard(docs/features) manifest/evidence 없음');
    const f2 = create(tmp, 'fdr', 'sample', '제목', { agent: 'test' });
    if (!f2.collided || !/-2$/.test(f2.id)) fails.push('같은 날 같은 slug -2 미부여');
    const lite = create(tmp, 'fdr', 'lite-one', '제목', { agent: 'test', profile: 'lite' });
    if (!existsSync(join(lite.path, 'fdr.md')) || !existsSync(join(lite.path, 'evidence'))) fails.push('lite 폴더(fdr.md+evidence) 아님');
    const sp = create(tmp, 'spec', 'cap-one', '역량', { agent: 'test' });
    if (!existsSync(join(sp.path, 'spec.md'))) fails.push('spec 미생성');
    try { create(tmp, 'adr', 'Bad Slug', 'x'); fails.push('잘못된 slug 통과'); } catch { /* 기대 */ }
    try { create(tmp, 'fdr', 'bad-prof', 'x', { profile: 'llm' }); fails.push('미정의 profile 통과'); } catch { /* 기대 */ }
    const collab = join(tmp, 'collab'); mkdirSync(collab, { recursive: true });
    try { create(tmp, 'mtg', 'kick', '회의', { agent: 'test' }); fails.push('mtg가 target 없이 통과'); } catch { /* 기대 */ }
    const m = create(tmp, 'mtg', 'kick', '회의', { agent: 'test', target: collab });
    if (!existsSync(join(m.path, 'agenda.md')) || !existsSync(join(m.path, 'minutes.md')) || noVars(join(m.path, 'minutes.md'))) fails.push('mtg 폴더 미생성/치환 누락');
    const d = create(tmp, 'dec', 'budget', '예산', { agent: 'test', target: collab });
    if (!d.path.startsWith(join(collab, 'decisions')) || noVars(d.path)) fails.push('dec 미생성/치환 누락');
    const h = create(tmp, 'ho', 'review', '리뷰 요청', { agent: 'Claude Code (test)' });
    const req = join(h.path, 'request.md');
    if (!/^HO-\d{6}-review$/.test(h.id) || !/^- 상태: open$/m.test(readFileSync(req, 'utf8')) || noVars(req) || !existsSync(join(h.path, 'evidence')) || !h.path.replace(/\\/g, '/').includes('/docs/handoffs/')) fails.push('ho 미생성(docs/handoffs)/치환 누락');
    const r1 = reply(tmp, h.id, { agent: 'Codex (GPT-6)' }); const r2 = reply(tmp, h.id, { agent: 'Claude Code (test)' });
    if (!r1.path.endsWith('01-codex.md') || !r2.path.endsWith('02-claude.md') || /\{\{NN\}\}/.test(readFileSync(r1.path, 'utf8'))) fails.push('reply 채번/치환 오류');
    if (!existsSync(reply(tmp, h.id, { agent: 'x', result: true }).path)) fails.push('result 미생성');
    try { reply(tmp, h.id, { result: true }); fails.push('result 중복 생성 통과'); } catch { /* 기대 */ }
    try { reply(tmp, 'HO-000000-none', {}); fails.push('없는 HO 통과'); } catch { /* 기대 */ }
    { const j = jsonOut(h, tmp); if (checkShape(j, 'harnessc.new-doc/1').length || j.id !== h.id || j.path !== `docs/handoffs/${h.id}` || j.collided !== false) fails.push('--json 형식: ' + JSON.stringify(j)); }
    const top = readdirSync(join(tmp, 'docs')).filter((d) => !DOCS_DIRS.includes(d));
    if (top.length) fails.push(`docs/ 폴더가 늘었다: ${top.join(',')}`);
  } catch (e) { fails.push('예외: ' + e.message); }
  // 값 0 — 로컬 ≠ 전역 이름 경고는 고정 문구(이름 값을 받지 않는다 · 출력이 익스텐션 화면에 오를 수 있다)
  if (!/user\.name이 전역과 다르다/.test(OWNER_MISMATCH_WARN) || /\$\{/.test(OWNER_MISMATCH_WARN) || s0OwnerSrc() !== 'if (mm) console.error(OWNER_MISMATCH_WARN)') fails.push('담당 이름 경고에 값이 실림(값 0)');
  // O51 — Git Bash 경로 변환 흔적
  for (const [s, want] of [['C:/Program Files/Git/init 정리', true], ['D:\\Tools\\Git\\usr\\bin\\x 정리', true], ['C:/Program Files/Git/mingw64/x', true], ['/init 정리', false], ['GitHub 연동 · C:/work 경로', false], ['init-setup', false]]) if (Boolean(msysMangled(s)) !== want) fails.push(`O51 msysMangled 「${s}」 기대 ${want}`);
  { const code = runResult(process.execPath, [fileURLToPath(import.meta.url), 'adr', 'x', 'C:/Program Files/Git/init 정리', '--owner', 't'], { quiet: true }).status; if (code !== 2) fails.push('O51 CLI가 바뀐 제목을 거부하지 않음(' + code + ')'); }
  rmSync(tmp, { recursive: true, force: true });
  { const k = kindsJson(); const e = checkShape(k, 'harnessc.new-doc-kinds/1'); const names = k.kinds.map((x) => x.kind);
    if (e.length || !Object.keys(KINDS).every((n) => names.includes(n)) || !names.includes('reply') || !k.kinds.find((x) => x.kind === 'fdr').options.includes('--profile') || !k.kinds.find((x) => x.kind === 'mtg').requiresRef) fails.push('--kinds --json: ' + e.join(' · ')); }
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : `self-test OK (${Object.keys(KINDS).length}종 생성·자리·치환·충돌·거부·핸드오프 응답·docs 폴더 불변·--json 계약 harnessc.new-doc/1 · --kinds harnessc.new-doc-kinds/1)`);
  process.exit(fails.length ? 1 : 0);
}

/** --kinds --json 기계 출력(계약 harnessc.new-doc-kinds/1 — ADR-261201-script-json) — 만들 수 있는 종류와 필요한 인자 */
export function kindsJson() {
  const base = ['--agent', '--owner'];
  return { schema: 'harnessc.new-doc-kinds/1', kinds: [
    ...Object.entries(KINDS).map(([kind, k]) => ({ kind, prefix: k.prefix, dir: k.dir, args: ['slug', 'title'],
      options: [...(k.ref ? ['--ref'] : base), ...(kind === 'fdr' ? ['--profile'] : [])], requiresRef: Boolean(k.ref), external: Boolean(k.ref) })),
    { kind: 'reply', prefix: null, dir: `${RECORD_DIRS.HO}/<HO-ID>`, args: ['ho-id'], options: [...base, '--result'], requiresRef: false, external: false },
  ] };
}

if (IS_MAIN && !process.argv.includes('--self-test') && process.argv.includes('--kinds')) {
  const j = kindsJson();
  if (process.argv.includes('--json')) console.log(JSON.stringify(j)); else for (const k of j.kinds) console.log(`${k.kind} ${k.args.map((a) => `<${a}>`).join(' ')} ${k.options.map((o) => `[${o}]`).join(' ')} → ${k.dir}`);
  process.exit(0);
}

if (IS_MAIN && !process.argv.includes('--self-test')) {
  const argv = process.argv.slice(2);
  const [kind, slug, title] = argv;
  // O51 — Git Bash가 바꾼 인자로 기록을 만들지 않는다(제목 · slug · 옵션 값 모두)
  { const bad = argv.map(msysMangled).find(Boolean); if (bad) { console.error(`인자에 Git Bash가 바꾼 경로가 있다(${bad}) — \`/\`로 시작하는 낱말을 MSYS가 설치 경로로 바꿨다. MSYS_NO_PATHCONV=1 node .harness/scripts/new-doc.mjs … 로 다시 부르거나 제목에서 앞의 /를 빼거나 //로 쓴다 (O51)`); process.exit(2); } }
  const opt = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const bare = opt('--agent') || process.env.HARNESS_AGENT || '(모델 미확인)';
  // 담당 — 개발 저장소 기록 전부. 협업 저장소(다른 조직이 본다)에 만드는 종류는 붙이지 않는다
  const external = !!(KINDS[kind] && KINDS[kind].ref);
  const agent = external ? bare : withOwner(bare, ownerOf(DEFAULT_ROOT, opt('--owner')));
  // 담당을 git에서 읽었고 저장소 로컬 이름이 전역과 다르면 경고(실증 O45 — 세션이 심은 로컬 이름이 담당이 됐다). 막지는 않는다
  if (!external && !opt('--owner') && !process.env.HARNESS_OWNER) { const mm = ownerConfigMismatch(DEFAULT_ROOT); if (mm) console.error(OWNER_MISMATCH_WARN); }
  if (!external && (kind === 'reply' || (kind && slug && title)) && !/·\s*담당\s+\S/.test(agent)) { console.error('담당을 알 수 없다 — git config user.name을 정하거나 --owner <담당>(또는 HARNESS_OWNER)을 준다. 기록 머리에 누가 한 일인지 남긴다(HARNESS §8)'); process.exit(2); }
  if (kind === 'reply') {
    try { const r = reply(DEFAULT_ROOT, slug, { agent, result: argv.includes('--result') }); console.log(argv.includes('--json') ? JSON.stringify(jsonOut(r, DEFAULT_ROOT)) : `${r.id} → ${r.path}`); } catch (e) { console.error(e.message); process.exit(2); }
    process.exit(0);
  }
  if (!kind || !slug || !title) { console.error(`사용: node .harness/scripts/new-doc.mjs <${Object.keys(KINDS).join('|')}> <slug> "<제목>" [--agent "<에이전트(모델)>"] [--owner <담당>] [--profile lite|standard|full] [--ref <role>|--root <경로>]\n     node .harness/scripts/new-doc.mjs reply <HO-ID> --agent "<에이전트(모델)>" [--owner <담당>] [--result] [--json]`); process.exit(2); }
  let target = opt('--root') ? resolve(DEFAULT_ROOT, opt('--root')) : undefined;
  if (opt('--ref')) {
    const ref = findReference(existsSync(join(DEFAULT_ROOT, 'harness.yaml')) ? readFileSync(join(DEFAULT_ROOT, 'harness.yaml'), 'utf8') : '', opt('--ref'));
    if (!ref) { console.error(`harness.yaml references에 role: ${opt('--ref')} 항목이 없다`); process.exit(2); }
    target = refPath(DEFAULT_ROOT, ref);
  }
  let r;
  try { r = create(DEFAULT_ROOT, kind, slug, title, { agent, profile: opt('--profile'), target }); } catch (e) { console.error(e.message); process.exit(2); }
  if (argv.includes('--json')) { console.log(JSON.stringify(jsonOut(r, DEFAULT_ROOT))); process.exit(0); }
  console.log(`${r.id} → ${r.path}${r.collided ? '  ⚠ 같은 날 같은 슬러그가 있어 -2 부여 (같은 일을 둘이 시작했는지 확인)' : ''}`);
}
