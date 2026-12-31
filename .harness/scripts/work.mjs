#!/usr/bin/env node
// work.mjs — FDR 하나 = 브랜치 하나 = worktree 하나.
//
//   start   <FDR-ID> [--base <ref>]        미병합 worktree 상한을 확인하고 fdr/<ID> + .worktrees/<ID> 생성, 로컬 재료 링크, setup 실행. --base가 work.base 아닌 브랜치(격리 · plan/*)면 기록 머리에 base:(병합 대상)를 적는다 — finish · lint ⑭ · pre-commit이 읽는다
//           [--takeover] [--no-claim]      원격(origin)이 있으면 착수 = 원격 점유: origin에 그 브랜치가 이미 있으면 멈추고(다른 곳에서 착수 — 이어받기는 --takeover · origin 브랜치를 그대로 받는다),
//                                          없으면 만들자마자 push한다(두 곳이 동시에 눌러도 늦은 쪽 push가 거부된다). --no-claim은 원격을 보지도 올리지도 않는다(오프라인 · 혼자 쓰는 저장소)
//   finish  <ID>                           worktree가 깨끗하면: rfc·ho·mtg → 기록 폴더만 main에 반입(코드는 병합 안 함) · fdr·plan → 게이트 통과 후 ff 병합(work.merge=ff) 또는 PR 안내(pr). 그 뒤 worktree·브랜치 제거
//   finish  <ID> --draft                   (merge: pr) 상태를 바꾸지 않고 push + 초안 PR — 구현 전 FDR(standard current_stage spec·design·ui-flow·prototype)의 설계 검토용. 구현 전 FDR은 --draft 없이 finish하지 않는다
//   promote <RFC-ID> <slug> "<제목>"        RFC를 FDR로 승격: FDR 생성 → main에서 fdr 브랜치·worktree → rfc 브랜치를 squash 재기반(커밋 1개). 승격 전에 RFC를 finish해 기록을 main에 두는 것이 순서다
//   list                                   열린 worktree와 기록 상태
//   gc [--apply]                           기록이 닫혔거나 PR이 병합된(gh) worktree·브랜치 정리(깨끗한 것만)
//   protect [--reviews N] [--dry-run]      원격 기본 브랜치 보호 — 필수 검사 harness · 필수 승인(티어 기본 S0·M1·L2) · 직접/force push·삭제 금지 (gh api)
//   pr-body <ID>                           PR 본문(기록에서 생성)을 출력
// merge: pr 이면 finish가 base 위로 rebase → push → gh pr create(있으면 본문 갱신). 리뷰 판정·scope는 CI(.harness/scripts/ci.mjs)가 PR에서 다시 묻는다.
//
// 자리: harness.yaml work: { dir: .worktrees, base: main, merge: ff|pr, link: [.env.local …], setup: "pnpm install" }
// 브랜치 이름은 ID에서 나온다 — 따로 선언하지 않는다. main에는 제품 코드를 직접 커밋하지 않는다(check-branch-record).
// --self-test: 임시 git 저장소에서 start→finish(rfc 기록만 반입)→promote(squash)→finish(ff)→gc 를 끝까지 돈다.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync, linkSync, symlinkSync, appendFileSync } from 'node:fs';
import { localDate } from './lib/dates.mjs';   // 날짜는 로컬로 한 곳에서(실증 O53)
import { dirname, join, resolve, relative, basename, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RECORD_DIRS, recordDir, recordRel, ownerOf, withOwner } from './lib/records.mjs';
import { LOCAL_INDEXES, TRACKED_INDEXES } from './lib/generated-index.mjs';
import { reviewProblems, commitHistory, highSignoffOfYaml, roundCapFromOfYaml } from './ci.mjs';   // ff 병합 전 리뷰 조건 — PR 모드의 CI와 같은 판정(⑦·⑧)
import { parseWork, nonProductOfYaml } from './check-branch-record.mjs';
import { recordBase, targetName, branchNames } from './lib/refs.mjs';
import { findMissing } from './check-session-log.mjs';   // finish의 session-log 보고 — Stop 훅과 같은 판정(훅 없는 런타임도 받는다)
import { specMergeProblem, specMergeWarning, enforceFromOf, beforeEnforce } from './lib/spec-merge.mjs';   // O72 — shipped 전 스펙 병합(lint ⑩과 같은 판정)

import { hooksPathNote } from './lib/gates.mjs';   // G0 — 세션 카드와 같은 판정
import { checkShape } from './lib/json-contract.mjs';
import { git as runGit, gitPaths, gh as runGh, node as runNode, assertRef, assertDir, SAFE_REF, SAFE_DIR } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { runProjectSetup } from './lib/project-command.mjs';   // harness.yaml work.setup 원문만(㉔ 예외 · 들이는 파일은 work.mjs 하나)

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(HERE, '..', '..');
const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');

/** harness.yaml work 절 — pre-commit·ci·lint와 같은 해석(check-branch-record parseWork). 읽지 못한 줄이 있으면 멈춘다(lint ⑲와 같은 사유) — 그 키가 조용히 기본값(dir .worktrees·merge ff 등)으로 떨어지지 않게 */
export function config(root) {
  const w = parseWork(rd(join(root, 'harness.yaml')));
  if (w.errors.length) throw new Error(`harness.yaml work 절을 읽지 못했다 — 고친 뒤 다시(lint ⑲):\n- ${w.errors.join('\n- ')}`);
  const v = (k, d) => (Object.prototype.hasOwnProperty.call(w.values, k) ? w.values[k] : d);
  // base · dir은 git 인자 · 경로가 된다 — 브랜치 · 폴더 이름 꼴만(인자 주입 · 메타 문자 · 상위 폴더 거부 — lib/run.mjs)
  return { dir: assertDir(v('dir', '.worktrees'), 'harness.yaml work.dir'), base: assertRef(v('base', 'main'), 'harness.yaml work.base'), merge: v('merge', 'ff'), link: w.lists.link || [], setup: v('setup', ''), maxOpen: Number(v('max_open', '5')) };
}
export const branchOf = (id) => `${id.split('-')[0].toLowerCase()}/${id}`;
export function record(root, id) {
  const dir = join(root, recordDir(id), id); const file = join(root, recordDir(id), `${id}.md`);
  const main = existsSync(dir) ? ['manifest.yaml', 'fdr.md', 'rfc.md', 'request.md', 'brief.md'].map((f) => join(dir, f)).find(existsSync) : existsSync(file) ? file : null;
  if (!main) return null;
  const t = rd(main);
  const status = yamlScalar(t, 'status').replace(/^["']|["']$/g, '') || (t.match(/^- 상태:\s*(\S+)/m) || [])[1] || '';   // 따옴표 · 줄 끝 주석 허용(O66)
  return { id, type: id.split('-')[0], path: existsSync(dir) ? dir : file, main, status, closed: /^(closed|abandoned|concluded)$/i.test(status) };
}
/** 기록 머리 — manifest.yaml 원문 또는 fdr.md 머리말 */
const headOf = (rec) => (!rec?.main ? '' : /manifest\.yaml$/.test(rec.main) ? rd(rec.main) : (rd(rec.main).match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '');
/** FDR의 병합 대상 브랜치 — 기록 머리 base:(start --base가 적는다) · 없으면 work.base. lint ⑭ · pre-commit과 같은 해석(lib/refs.mjs recordBase) */
export const targetOf = (rec, c) => (rec?.type === 'FDR' && recordBase(headOf(rec))) || c.base;
/** 대상 브랜치를 가리키는 ref — work.base는 예전처럼 이름 그대로, 그 밖은 로컬 브랜치가 있으면 그것, 없으면 origin/ */
const targetRef = (root, t, c) => (t === c.base || branchExists(root, t) ? t : `origin/${t}`);
/** 기록 머리에 base: <대상>을 적는다 — 칸이 있으면 값만(주석은 그대로), 없으면 scope: 줄 앞에(여러 줄 scope: [ … ] 안에 끼지 않게). 적을 자리를 못 찾으면 false */
export function setRecordBase(main, tgt) {
  const t = rd(main); const m = /manifest\.yaml$/.test(main) ? [t] : t.match(/^---\r?\n[\s\S]*?\r?\n---/); if (!m) return false;
  let h = m[0];
  if (/^base:/m.test(h)) h = h.replace(/^base:[^#\r\n]*?([ \t]*#[^\r\n]*)?(\r?)$/m, (_, cm = '', cr = '') => `base: ${tgt}${cm}${cr}`);
  else if (/^scope:/m.test(h)) h = h.replace(/^(scope:[^\r\n]*)(\r?\n)/m, (_, s, nl) => `base: ${tgt}   # 병합 대상 브랜치 — 비면 harness.yaml work.base (work.mjs start --base)${nl}${s}${nl}`);
  else return false;
  if (h === m[0]) return recordBase(h) === tgt;
  writeFileSync(main, t.replace(m[0], () => h)); return true;
}
// git · gh · node는 인자 배열로(셸 없음 — lib/run.mjs · lint ㉔). 고정 명령은 문자열도 받는다(값을 끼워 넣지 않는다)
const git = (root, cmd, opts = {}) => runGit(root, cmd, opts);
const branchExists = (root, b) => git(root, ['branch', '--list', b]).length > 0;
const hasOrigin = (root) => git(root, ['remote']).split('\n').map((x) => x.trim()).includes('origin');
const isAncestor = (root, a, b) => { try { git(root, ['merge-base', '--is-ancestor', a, b], { quiet: true }); return true; } catch { return false; } };
/** 원격 점유 조회 — origin에 그 브랜치가 있으면 sha · 없으면 '' · 원격(origin)이 없는 저장소면 null. origin에 닿지 못하면 멈춘다(모르는 채 시작하지 않는다) */
export function remoteClaim(root, branch) {
  if (!hasOrigin(root)) return null;
  try { return git(root, ['ls-remote', '--heads', 'origin', branch], { quiet: true }).split(/\s+/)[0] || ''; }
  catch { throw new Error(`origin에 닿지 못해 ${branch}가 다른 곳에서 이미 착수됐는지 알 수 없다 — 네트워크를 확인한다. 오프라인이거나 혼자 쓰는 저장소면 --no-claim(원격 점유 없이 시작 — 다른 곳과 겹칠 수 있다)`); }
}
const clean = (dir) => git(dir, ['status', '--porcelain', '--untracked-files=all']) === '';
/** 작업 트리 상태를 추적 파일 변경(staged · unstaged)과 미추적 경로로 나눈다(-z — 따옴표 · 탈출 없이) */
export function treeStatus(dir) {
  const parts = String(git(dir, ['status', '--porcelain', '--untracked-files=all', '-z'], { raw: true })).split('\0'); const tracked = [], untracked = [];
  for (let i = 0; i < parts.length; i++) { const e = parts[i]; if (!e) continue; const xy = e.slice(0, 2), p = e.slice(3); if (xy === '??') untracked.push(p); else { tracked.push(p); if (/[RC]/.test(xy) && parts[i + 1]) tracked.push(parts[++i]); } }   // R · C는 옛 이름도(#48 리뷰 P3 — staged 이름 바꾸기의 옛 경로가 병합 경로와 겹쳤다)
  return { tracked, untracked };
}
/** finish가 본 트리에서 막을 것(O56 · O69) — 병합/반입이 건드릴 경로와 겹치는 추적 변경 · 미추적 경로. 겹치지 않는 것(다른 세션이 막 만든 기록 · 받은 쪽이 고쳐 둔 HO request.md 등)은 그대로 둔다.
 *  O69 — 추적 변경 전부를 막아, 다른 세션 리뷰어가 받은 HO의 request.md(taken/answered — 커밋은 보낸 쪽)를 고쳐 두면 남의 finish가 줄줄이 멈췄다.
 *  본 트리 커밋은 모두 경로를 지정하고(-- 경로) ff 병합은 건드릴 경로만 쓰므로 겹치지 않는 변경은 그대로 남는다 */
export function rootBlockers(root, touched) {
  const { tracked, untracked } = treeStatus(root);
  const under = (a, b) => a === b || a.startsWith(b.replace(/\/?$/, '/'));
  const hit = (p) => touched.some((t) => under(p, t) || under(t, p));
  const overlap = untracked.filter(hit);
  return { tracked: tracked.filter(hit), trackedOthers: tracked.filter((p) => !hit(p)), overlap, others: untracked.filter((p) => !overlap.includes(p)) };
}

function ensureIgnored(root, dir) {
  const gi = join(root, '.gitignore');
  const t = rd(gi);
  if (t.split('\n').some((l) => l.trim() === `${dir}/` || l.trim() === `/${dir}/` || l.trim() === dir)) return;
  appendFileSync(gi, `${t.endsWith('\n') || !t ? '' : '\n'}${dir}/\n`);
  try { git(root, ['add', '--', '.gitignore']); git(root, ['commit', '-q', '-m', `${dir}/ gitignore 등재 (work.mjs)`, '--', '.gitignore'], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true }); } catch { /* 커밋 불가 환경이면 작업 트리 변경으로 남긴다 */ }
}
/** worktree를 지우기 전에 무시된 파일(.scratch 등 — git worktree remove가 말없이 지운다)을 본 트리 .scratch/<ID>-worktree/로 옮긴다(O61 — 다음 단계 patch가 사라짐).
 *  다시 만들 수 있거나 본 트리에서 이어 온 것은 옮기지 않는다: node_modules · 빌드 · 캐시 · 런타임 입구 생성물 · 로컬 인덱스 · work.link 항목 · 링크.
 *  discard면 옮기지 않고 목록만. 반환: { moved: [상대 경로], dest } */
//   중첩은 node_modules · __pycache__만 — bin · obj는 맨 위만(#44 재확인 P3: 무시된 하위 tools/bin/run.sh 같은 손 파일이 worktree와 함께 사라졌다)
//   #44 리뷰 P3: .NET bin · obj · Dart · CocoaPods · Terraform · SvelteKit · Angular · Vite · vendor(의존성 설치물)도 재생성물
const REGEN = /^(node_modules|dist|build|out|coverage|\.next|\.nuxt|\.turbo|\.cache|\.parcel-cache|\.venv|venv|__pycache__|target|\.pytest_cache|\.mypy_cache|\.gradle|bin|obj|\.dart_tool|Pods|\.terraform|\.svelte-kit|\.angular|\.vite|vendor)(\/|$)|(^|\/)(node_modules|__pycache__)(\/|$)|^(\.claude\/skills|\.agents\/skills|\.gemini\/commands)(\/|$)/;
/** 비밀일 수 있는 이름(#44 리뷰 P3 — 옮긴 사본에 들어가면 알린다) */
const SECRET = /(^|\/)(\.env(\.[^/]*)?|[^/]*\.(pem|key|pfx|p12|jks|keystore)|id_(rsa|ed25519|ecdsa|dsa)[^/]*|credentials[^/]*|secrets?\.[^/]+)$/i;
/** 옮기는 크기 상한 — 넘으면 옮기지 않고 worktree를 남긴다(#44 리뷰 P3 · 사람이 확인 뒤 --discard-ignored). 항목마다 50MB
 *  반환: { moved, dropped, failed: [{ path, error }], large, secrets, dest } — failed · large가 있으면 부른 쪽은 worktree를 지우지 않는다 */
const RESCUE_LIMIT = 50 * 1024 * 1024;
export function rescueIgnored(root, wt, id, { link = [], discard = false, limit = RESCUE_LIMIT } = {}) {
  const none = { moved: [], dropped: [], failed: [], large: [], secrets: [], dest: '' };
  let list = []; try { list = String(git(wt, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { raw: true })).split('\0').filter(Boolean); } catch (e) { return { ...none, failed: [{ path: '(목록)', error: String(e.message || e).split('\n')[0] }] }; }
  const skip = (p) => { const q = p.replace(/\/$/, ''); return REGEN.test(q) || LOCAL_INDEXES.includes(q) || link.some((l) => q === l || q.startsWith(l.replace(/\/$/, '') + '/')); };
  const keep0 = list.map((p) => p.replace(/\/$/, '')).filter((p) => p && !skip(p)).filter((p) => { try { return !lstatSync(join(wt, p)).isSymbolicLink(); } catch { return false; } });
  const keep = keep0.filter((p) => !keep0.some((q) => q !== p && p.startsWith(q + '/')));   // 조상이 이미 있으면 뺀다(--directory가 폴더와 그 안을 함께 낼 때)
  // 같은 ID로 두 번(#44 리뷰 P3) — 앞서 옮긴 곳을 덮지 않게 -2 · -3 꼬리
  let dest = join(root, '.scratch', `${id}-worktree`); for (let n = 2; existsSync(dest); n++) dest = join(root, '.scratch', `${id}-worktree-${n}`);
  const rel = relative(root, dest).split(sep).join('/');
  if (discard || !keep.length) return { ...none, dropped: discard ? keep : [], dest: rel };
  // 크기 · 비밀 이름 — 링크는 따라가지 않는다
  const walk = (abs, relp, acc) => { let st; try { st = lstatSync(abs); } catch { return; } if (st.isSymbolicLink()) return; if (SECRET.test(relp)) acc.secrets.push(relp);
    if (st.isDirectory()) { for (const n of readdirSync(abs)) walk(join(abs, n), `${relp}/${n}`, acc); } else acc.size += st.size; };
  const moved = []; const failed = []; const large = []; const secrets = [];
  for (const p of keep) {
    const acc = { size: 0, secrets: [] }; walk(join(wt, p), p, acc);
    if (acc.size > limit) { large.push(`${p} (${Math.round(acc.size / 1024 / 1024)}MB)`); continue; }
    // 옮기다 실패해도(Windows 긴 경로 · 잠긴 파일 · 권한) 던지지 않는다 — 실패 목록을 돌려주고 부른 쪽은 worktree를 지우지 않는다(#44 리뷰 P2 · 보존 우선)
    try { const d = join(dest, p); mkdirSync(dirname(d), { recursive: true }); cpSync(join(wt, p), d, { recursive: true, dereference: false, verbatimSymlinks: true, force: false, errorOnExist: false }); moved.push(p); secrets.push(...acc.secrets); }
    catch (e) { failed.push({ path: p, error: `${e.code || ''} ${String(e.message || e).split('\n')[0]}`.trim() }); }
  }
  return { moved, dropped: [], failed, large, secrets, dest: rel };
}
/** rescueIgnored 결과 → 알림 줄(finish · gc 같은 문구) */
export function rescueNotes(rs) {
  const n = []; const few = (a) => `${a.slice(0, 3).join(' · ')}${a.length > 3 ? ' …' : ''}`;
  if (rs.moved.length) n.push(`worktree의 무시 파일 ${rs.moved.length}개(${few(rs.moved)})를 ${rs.dest}/로 옮겼다 — worktree를 지우면 사라지기 때문(O61)`);
  if (rs.secrets?.length) n.push(`옮긴 사본에 비밀일 수 있는 파일 ${rs.secrets.length}개(${few(rs.secrets)})가 있다 — .scratch는 무시라 새지 않지만, 확인 뒤 지울 것`);
  if (rs.large?.length) n.push(`크기 상한을 넘어 옮기지 않은 무시 항목 ${rs.large.length}개(${few(rs.large)}) — worktree에 그대로 있다. 필요 없으면 finish --discard-ignored`);
  if (rs.failed?.length) n.push(`옮기다 실패한 무시 항목 ${rs.failed.length}개(${few(rs.failed.map((f) => `${f.path}: ${f.error}`))}) — worktree에 그대로 있다`);
  if (rs.dropped?.length) n.push(`--discard-ignored: worktree의 무시 파일 ${rs.dropped.length}개를 옮기지 않고 지웠다`);
  return n;
}
function linkMaterials(root, wt, items) {
  for (const rel of items) {
    const src = join(root, rel); const dst = join(wt, rel);
    if (!existsSync(src) || existsSync(dst)) continue;
    mkdirSync(dirname(dst), { recursive: true });
    if (statSync(src).isDirectory()) symlinkSync(src, dst, 'junction'); else linkSync(src, dst);
  }
}

/** 빌드 도구가 .worktrees/ 안으로 들어가지 않게 ignore 설정에 등재한다 (.gitignore를 읽지 않는 도구들 — tsc·eslint·prettier). 바꾼 파일 목록을 돌려준다 */
export function ensureToolIgnores(root, dir) {
  const changed = [];
  const ts = join(root, 'tsconfig.json');
  if (existsSync(ts)) { try { const j = JSON.parse(rd(ts)); const ex = Array.isArray(j.exclude) ? j.exclude : []; if (!ex.some((e) => e.includes(dir))) { j.exclude = [...ex, dir]; writeFileSync(ts, JSON.stringify(j, null, 2) + '\n'); changed.push('tsconfig.json'); } } catch { /* JSON 아님(주석 포함) — 손으로 */ } }
  for (const f of ['.eslintignore', '.prettierignore', '.dockerignore']) { const p = join(root, f); if (existsSync(p) && !rd(p).split('\n').some((l) => l.trim().replace(/^\//, '').replace(/\/$/, '') === dir)) { appendFileSync(p, `${rd(p).endsWith('\n') ? '' : '\n'}${dir}/\n`); changed.push(f); } }
  return changed;
}

export function start(root, id, options = {}) {
  const r = record(root, id);
  if (!r) throw new Error(`기록이 없다: ${recordRel(id)} — 먼저 node .harness/scripts/new-doc.mjs로 만든다`);
  if (r.type !== 'FDR') throw new Error(`${id}: 새 worktree는 FDR만 연다 — 기록은 main, RFC 실험은 .scratch/ 격리 사본에서 진행한다`);
  if (r.closed) throw new Error(`${id}는 ${r.status} — 닫힌 기록은 열지 않는다`);
  return openWorktree(root, id, config(root), options);
}

/** ff로 병합이 끝났는가 — 기록이 shipped이고 브랜치가 그 FDR의 대상 브랜치 안. worktree(브랜치)의 기록과 본 트리의 기록 가운데 하나라도 그러면 끝난 것:
 *  격리 브랜치로 간 FDR은 본 트리(main)의 사본에 shipped도 base:도 없고(#74 리뷰 F9), 손으로 병합해 본 트리에서 shipped로 고친 FDR은 worktree 사본이 옛 상태다(#74 재리뷰 N2) */
export function ffMerged(root, id, c) {
  const branch = branchOf(id); if (!branchExists(root, branch)) return false;
  const wt = join(root, c.dir || '.worktrees', id);
  return [existsSync(wt) ? record(wt, id) : null, record(root, id)].some((rec) => rec?.status === 'shipped' && isAncestor(root, branch, targetRef(root, targetOf(rec, c), c)));
}
function outstandingWorktrees(root, base, merged, c = { base }) {
  const refs = git(root, ['worktree', 'list', '--porcelain', '-z'], { raw: true }).split('\0');
  return refs.filter((line) => line.startsWith('branch refs/heads/fdr/')).map((line) => line.slice('branch refs/heads/'.length))
    .filter((branch) => {
      const state = record(root, branch.slice('fdr/'.length));
      return !state?.closed && !merged.has(branch) && !ffMerged(root, branch.slice('fdr/'.length), c);
    });
}

function openWorktree(root, id, c, { base, claim = true, takeover = false } = {}) {
  const worktreeBase = assertRef(base || c.base, 'start --base');
  const wt = join(root, c.dir, id);
  if (existsSync(wt)) throw new Error(`이미 열려 있다: ${relative(root, wt)}`);
  const merged = c.merge === 'pr' ? mergedPrBranches(root) : new Set();
  const checkCapacity = () => {
    const open = outstandingWorktrees(root, c.base, merged, c);
    if (open.length >= c.maxOpen) throw new Error(`미병합 FDR ${open.length}개 / 상한 ${c.maxOpen}개 — 먼저 finish하거나 보류한다: ${open.join(', ')}`);
  };
  if (id.startsWith('FDR-')) checkCapacity();
  ensureIgnored(root, c.dir);
  const ign = ensureToolIgnores(root, c.dir);
  if (ign.length) { try { git(root, ['add', '--', ...ign]); git(root, ['commit', '-q', '-m', `${c.dir}/ 를 빌드 도구 ignore에 등재 (work.mjs: ${ign.join(', ')})`, '--', ...ign], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true }); } catch { /* 작업 트리 변경으로 남긴다 */ } }
  const branch = branchOf(id);
  // 착수 = 원격 점유 — 「기록 = 브랜치」는 push 전에는 이 PC 안에서만 참이다. 다른 PC·다른 사람이 같은 기록을 따로 구현하지 않게 원격을 보고, 올린다
  const remote = claim ? remoteClaim(root, branch) : null;
  const had = branchExists(root, branch);
  if (remote) {
    git(root, ['fetch', '-q', 'origin', branch], { quiet: true });
    const mine = had ? git(root, ['rev-parse', branch]) : '';
    const related = !!mine && (mine === remote || isAncestor(root, mine, remote) || isAncestor(root, remote, mine));   // 내가 올린 브랜치를 다시 여는 것
    if (mine && !related) throw new Error(`로컬 ${branch}가 origin/${branch}(${remote.slice(0, 7)})와 갈라져 있다 — 같은 기록을 두 곳에서 구현했다. 덮어쓰지 않는다: 사람이 어느 쪽이 계속할지 정하고, 멈추는 쪽은 구현을 핸드오프로 남긴 뒤 로컬 브랜치를 지운다`);
    if (!mine && !takeover) {
      let who = ''; try { who = git(root, ['log', '-1', '--format=%an · %cd', '--date=format:%Y-%m-%d %H:%M', `origin/${branch}`], { quiet: true }); } catch { /* */ }
      throw new Error(`${id}는 이미 다른 곳에서 착수했다 — origin/${branch} ${remote.slice(0, 7)}${who ? ` (${who})` : ''}. 그 담당과 맞춘 뒤 이어받으려면 --takeover (origin 브랜치를 그대로 받아 연다)`);
    }
  }
  const lock = resolve(root, git(root, ['rev-parse', '--git-common-dir']), 'harness-start.lock');
  try { mkdirSync(lock); } catch (error) {
    if (error.code === 'EEXIST') throw new Error('다른 worktree 착수를 처리 중이다 — 작업 목록을 확인하고 다시 시도한다');
    throw error;
  }
  try {
    if (id.startsWith('FDR-')) checkCapacity();
    mkdirSync(join(root, c.dir), { recursive: true });
    if (had) git(root, ['worktree', 'add', wt, branch], { quiet: true });
    else git(root, ['worktree', 'add', '-b', branch, wt, remote ? `origin/${branch}` : worktreeBase], { quiet: true });
  } finally {
    rmdirSync(lock);
  }
  let claimed = remote ? 'remote' : 'none';
  if (remote === '') {   // 원격은 있는데 그 브랜치는 없다 — 지금 올려 점유한다
    try { git(root, ['push', '-q', '-u', 'origin', branch], { quiet: true }); claimed = 'pushed'; }
    catch {
      try { git(root, ['worktree', 'remove', '--force', wt], { quiet: true }); if (!had) git(root, ['branch', '-D', branch], { quiet: true }); } catch { /* 손으로 */ }
      throw new Error(`${branch}를 origin에 올리지 못했다 — 그 사이 다른 곳이 착수했거나 push 권한이 없다. git fetch 뒤 다시 start(이미 있으면 그 담당과 맞춘다) · 원격 점유 없이 시작하려면 --no-claim`);
    }
  } else if (remote) { try { git(root, ['branch', '-q', `--set-upstream-to=origin/${branch}`, branch], { quiet: true }); } catch { /* */ } }
  linkMaterials(root, wt, c.link);
  if (c.setup) runProjectSetup(root, wt);   // harness.yaml work.setup 원문을 그대로(lib/project-command.mjs — 명령을 인자로 받지 않는다 · ㉔ 예외 · 들이는 파일은 work.mjs 하나)
  // --base가 work.base 아닌 브랜치(격리 브랜치 · plan/* 통합 브랜치)면 그곳이 이 FDR의 병합 대상이다 — 기록 머리에 적어 lint ⑭ · finish · pre-commit이 같은 곳을 보게 한다.
  //   대상은 이 저장소에 실제로 있는 브랜치 이름이어야 한다(글자 그대로 — HEAD · 태그 · 커밋 · 대소문자만 다른 이름은 아니다). 다른 FDR 브랜치(fdr/*) 위에 쌓으면 그 FDR의 대상을 이어받는다(#74 리뷰 F4).
  //   이미 있던 브랜치를 다시 여는 것은 기록을 건드리지 않고 지금 대상만 알린다
  let baseNote = '';
  const given = id.startsWith('FDR-') && base ? worktreeBase.replace(/^origin\//, '') : '';
  const parent = (given.match(/^fdr\/(FDR-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*)$/) || [])[1];
  const tgt = !given || !(branchNames(root) || new Set()).has(given) ? '' : parent ? targetOf(record(wt, parent), c) : targetName(given);
  if (tgt && (had || remote)) { const now = targetOf(record(wt, id), c); if (now !== tgt) baseNote = `이미 있던 브랜치를 다시 열었다 — --base는 쓰이지 않았고 기록의 병합 대상은 ${now}다. ${tgt}로 보내려면 기록 머리에 「base: ${tgt}」를 적는다`; }
  else if (tgt && tgt !== c.base) {
    const wr = record(wt, id);
    baseNote = wr && setRecordBase(wr.main, tgt) ? `병합 대상 ${tgt} — 기록 머리에 base: ${tgt}를 적었다(미커밋 · 첫 커밋에 넣는다). finish는 ${tgt} 위로 올리고 lint ⑭는 대상이 같은 FDR끼리만 막는다`
      : `병합 대상 ${tgt} — 이 worktree에 기록(${recordRel(id)})이 없거나 머리에 scope: 줄이 없어 적지 못했다. 기록 머리에 「base: ${tgt}」 한 줄을 적는다(없으면 ${c.base}로 읽는다)`;
  }
  return { id, branch, path: wt, claimed, notes: [hooksPathNote(root), baseNote].filter(Boolean) };
}

/** PR 본문 — FDR에서 만든다(정본은 FDR · 본문은 요약과 링크). scope · AC · 시험(RUN) · 목업 대조 · 리뷰 판정 */
export function prBody(root, id) {
  const r = record(root, id); if (!r) return `${id}`;
  const dir = r.path; const lite = existsSync(join(dir, 'fdr.md')); const t = rd(r.main);
  const head = lite ? ((t.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '') : rd(join(dir, 'manifest.yaml'));
  const title = (yamlScalar(head, 'title') || (t.match(/^#\s+[^·\n]*·\s*(.+)$/m) || [])[1] || '').replace(/^"|"$/g, '');
  const scope = (head.match(/^scope:\s*\[([^\]]*)\]/m) || [])[1] || '';
  const body = lite ? t : ['01-spec.md', '04-unit.md', '05-integration.md'].map((f) => rd(join(dir, f))).join('\n');
  const ac = [...body.matchAll(/^\s*-\s*(AC-\d+[^\n]*)$/gm)].map((m) => m[1]).filter((l) => !/…/.test(l));
  const rows = [...body.matchAll(/^\|\s*AC-[^\n]*\|$/gm)].map((m) => m[0]);
  const rev = (() => { const p = lite ? (t.split(/^## 5\. Review[^\n]*$/m)[1] || '').split(/^## /m)[0] : rd(join(dir, '06-review.md')); const v = p.split('\n').find((l) => /^\s*-\s*(판정[:：]\s*)?(통과|재작업|조건부)/.test(l) && !/통과\s*\|/.test(l)); return v ? v.replace(/^\s*-\s*/, '') : '미기입 — 리뷰어(다른 세션 또는 리뷰 서브에이전트) 판정 전에는 CI가 병합을 막는다'; })();
  const mk = (() => { const d = join(dir, 'evidence', 'mockup-diff'); if (!existsSync(d)) return ''; const revs = readdirSync(d).filter((n) => /^rev\d+$/.test(n)).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3))); const last = revs.pop(); if (!last) return ''; try { const j = JSON.parse(rd(join(d, last, 'results.json'))); return `목업 대조 ${last}: 실행 ${j.summary.run} · 통과 ${j.summary.pass} · 초과 ${j.summary.fail} · 오류 ${j.summary.error} · 제외 ${j.summary.excluded}`; } catch { return ''; } })();
  const rel = relative(root, dir).split(sep).join('/');
  return [`## ${id}${title ? ` · ${title}` : ''}`, '', `- 기록(정본): \`${rel}/\` · 상태 ${r.status || '?'} · risk ${yamlScalar(head, 'risk') || '?'}`, `- scope: \`${scope || '(없음)'}\``, '', '### AC', ...(ac.length ? ac.map((a) => `- ${a}`) : ['- (기록에 AC 없음)']), '', '### 시험 (RUN — 원문은 기록의 evidence/)', ...(rows.length ? ['| AC | … |', '|---|---|', ...rows] : ['- (시험 표에 행 없음 — 미검증)']), ...(mk ? ['', `- ${mk}`] : []), '', '### 리뷰', `- ${rev}`, '', '_이 본문은 `work.mjs finish`가 기록에서 생성한다 — 고칠 것은 기록이다._'].join('\n');
}
/** gh로 PR을 열거나(없으면) 본문을 갱신한다(있으면). gh가 없으면 안내만 */
export function openPr(root, id, { branch, base, gh = true, draft = false } = {}) {
  const wt = join(root, config(root).dir, id);
  const body = prBody(existsSync(wt) ? wt : root, id);   // 본문은 브랜치(worktree)의 기록에서 — main에는 아직 없는 시험·리뷰가 거기 있다
  const tmp = join(root, '.git', `PR_BODY_${id}.md`); writeFileSync(tmp, body);
  if (!gh) return { note: `PR 본문 생성(${relative(root, tmp)}) — gh 없이 실행 · ${branch} → ${base}`, body, base };
  try { runGh(root, ['--version'], { quiet: true }); } catch { return { note: `gh가 없다 — GitHub에서 PR을 연다: ${branch} → ${base} (본문: .git/PR_BODY_${id}.md)`, body }; }
  const r = record(root, id); const title = `${id}${r ? ` · ${((rd(r.main).match(/^#\s+[^·\n]*·\s*(.+)$/m) || [])[1] || '').trim()}` : ''}`;
  try {
    const url = runGh(root, ['pr', 'view', branch, '--json', 'url,state', '-q', 'select(.state=="OPEN") | .url'], { quiet: true }).trim();
    if (url) { runGh(root, ['pr', 'edit', branch, '--base', base, '--body-file', tmp], { quiet: true }); return { note: `PR 본문 갱신 ${url}`, body, url }; }   // base도 — 기록의 병합 대상이 바뀌었으면 열린 PR도 따라간다(#74 리뷰 F8)
  } catch { /* 없음 */ }
  try { const url = runGh(root, ['pr', 'create', ...(draft ? ['--draft'] : []), '--base', base, '--head', branch, '--title', title, '--body-file', tmp]).trim().split('\n').pop(); return { note: `PR 생성 ${url}`, body, url }; }
  catch (e) { return { note: `PR 생성 실패(${String(e.stderr || e.message).trim().split('\n').pop()}) — GitHub에서 연다: ${branch} → ${base}`, body }; }
}

/** 구현 전 단계 — standard·full FDR의 manifest current_stage가 구현(impl) 앞이면 그 이름, 아니면 null. lite는 단계 칸이 없어 보지 않는다 */
export const PRE_IMPL_STAGES = ['spec', 'design', 'ui-flow', 'prototype'];
export function preImplStage(recordPath) {
  const f = join(recordPath, 'manifest.yaml'); if (!existsSync(f)) return null;
  const st = yamlScalar(rd(f), 'current_stage'); return PRE_IMPL_STAGES.includes(st) ? st : null;
}

/** 브랜치(worktree)의 FDR 기록을 draft|in-progress → shipped로 올리고 커밋한다(이미 shipped·closed면 그대로) */
export function markShipped(wt, id, root = wt) {
  if (!/^FDR-/.test(id)) return false;
  const r = record(wt, id); if (!r || !/^(draft|in-progress)$/.test(r.status)) return false;
  const f = existsSync(join(r.path, 'manifest.yaml')) ? join(r.path, 'manifest.yaml') : join(r.path, 'fdr.md');
  writeFileSync(f, rd(f).replace(/^status:\s*["']?(draft|in-progress)["']?(?=\s|$)/m, 'status: shipped').replace(/^updated:.*$/m, `updated: ${localDate()}`));
  const rel = relative(wt, f).split(sep).join('/');
  const paths = [rel];
  // 추적하는 생성물만 같이 커밋한다 — 두 *.generated.md는 로컬 전용(lib/generated-index.mjs · 커밋하면 브랜치끼리 충돌).
  // 본 트리(root)의 build-index로 만든다 — 이행 전 브랜치에 남은 옛 스크립트는 머리 줄에 날짜를 써 main과 같은 줄에서 충돌한다
  const bi = [root, wt].map((d) => join(d, '.harness', 'scripts', 'build-index.mjs')).find(existsSync);
  if (bi) { runNode(wt, [bi, '--root', wt], { quiet: true }); for (const g2 of TRACKED_INDEXES) if (existsSync(join(wt, g2))) paths.push(g2); }
  git(wt, ['add', '--', ...paths]);
  try { git(wt, ['commit', '-q', '-m', `${id} shipped (work.mjs finish)`, '--', ...paths], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true }); }
  catch (e) {   // shipped의 조건(예: 목업 대조 기록 — lint ⑯)을 못 채웠다 — 되돌리고 무엇이 막았는지 그대로
    try { git(wt, ['reset', '-q', '--', ...paths]); git(wt, ['checkout', '--', ...paths]); } catch { /* */ }
    const why = `${e.stdout || ''}${e.stderr || ''}`.split('\n').filter((l) => /위반|- |거부|낡은/.test(l)).slice(0, 6).join('\n  ');
    throw new Error(`${id}를 shipped로 올릴 수 없다 — 병합 전에 채울 것:\n  ${why || e.message}\n(목업이 있는 FDR은 worktree에서 mockup-diff.mjs run → 기록 커밋 → finish)`);
  }
  return true;
}

/** 제품 경로 판정(np) — base 쪽 harness.yaml의 work.root_files. base에서 읽지 못하면(ref·파일 없음) 코어 기본만(막는 쪽) — 작업 트리(head) 것으로 대신하지 않는다 */
export function baseNp(wt, base) {
  let by = ''; try { by = git(wt, ['show', `${base}:harness.yaml`], { raw: true }); } catch { /* 코어 기본만 */ }
  return nonProductOfYaml(by);
}

/** ff 병합 전 리뷰 조건 — PR 모드의 CI와 같은 판정(ci.mjs reviewProblems): 통과·조건부+조건 · 리뷰어≠작성자 · risk high 사인오프 · 판정 뒤 제품 코드 변경이면 판정 무효(⑧). 제품 경로는 CI처럼 base 쪽 harness.yaml의 work.root_files로 본다(브랜치가 스스로 등재한 루트 파일은 면제되지 않는다). 우회 플래그 없음 */
export function reviewGuard(wt, id, base) {
  const h = commitHistory(wt, [`${base}..HEAD`]); if (!h.commits) throw new Error(`${id} 커밋 이력을 읽지 못했다(${base}..HEAD)`);   // 브랜치·scope는 pre-commit이 커밋마다 봤다 — 여기서는 리뷰 판정만(변경 파일 목록이 필요 없다)
  let by = ''; try { by = git(wt, ['show', `${base}:harness.yaml`], { raw: true }); } catch { /* 코어 기본 */ }
  const rv = reviewProblems(wt, { head: branchOf(id), ...h, np: baseNp(wt, base), highSignoff: highSignoffOfYaml(by), roundCapFrom: roundCapFromOfYaml(by) });
  if (rv.length) throw new Error(`${id} 병합 불가 — 리뷰 조건을 못 채웠다(리뷰어는 다른 세션 또는 risk low·medium의 리뷰 서브에이전트):\n- ${rv.join('\n- ')}`);
}

/** 이행 전에 연 브랜치(REP local-generated-index): 브랜치가 아직 추적하는 로컬 생성 인덱스의 작업 트리 변경(세션 카드·markShipped가 다시 만든 것)은 버린다 — 커밋할 대상이 아니다 */
function settleLocalIndexes(wt) {
  const dirty = LOCAL_INDEXES.filter((r) => git(wt, ['ls-files', '--', r]) && git(wt, ['status', '--porcelain', '--', r]));
  if (dirty.length) git(wt, ['checkout', '--', ...dirty], { quiet: true });
}

/** base 위로 rebase. 생성 인덱스만 충돌하면 스스로 풀고 계속한다(REP local-generated-index 전환기):
 *  - 로컬 인덱스(base가 추적 해제 — modify/delete): 지우는 쪽으로
 *  - 추적 인덱스(specs/index.md — 생성물이라 어느 쪽도 정본이 아니다): base 쪽을 택하고, rebase가 끝나면 본 트리 build-index로 다시 만들어 차이가 있으면 커밋
 *  그 커밋이 인덱스만 고쳤으면 빈 커밋이 되어 건너뛴다. 다른 파일이 충돌하거나 rebase가 시작조차 못 하면 되돌리고 멈춘다(예전과 같다) */
function rebaseOnto(root, wt, base) {
  // O50 — 브랜치가 이미 base를 품으면(main을 merge로 받았거나 최신) rebase하지 않는다: rebase는 병합 커밋을 풀어 옛 커밋을 다시 얹다 충돌하고, 판정 기준 커밋의 해시를 바꾼다.
  // 브랜치에 병합 커밋이 있으면(쌓은 브랜치 — 「푸시된 브랜치는 merge로 base를 받는다」) base가 더 나아갔어도 rebase 대신 merge로 받는다
  if (isAncestor(wt, base, 'HEAD')) return 'already';
  if (git(wt, ['rev-list', '--merges', `${base}..HEAD`])) {
    try { git(wt, ['merge', '--no-edit', base], { env: { GIT_EDITOR: 'true', HARNESS_WORK_FINISH: '1' }, quiet: true }); return 'merge'; }
    catch { try { git(wt, ['merge', '--abort'], { quiet: true }); } catch { /* */ } throw new Error(`${base}를 merge로 받다 충돌 — worktree ${relative(root, wt)}에서 git merge ${base}로 풀고 커밋한 뒤 다시 finish(병합 커밋이 있는 브랜치는 rebase하지 않는다)`); }
  }
  const env = { GIT_EDITOR: 'true' };
  const stop = () => { try { git(wt, ['rebase', '--abort'], { quiet: true }); } catch { /* */ } return new Error(`${base} 위로 rebase 충돌 — worktree ${relative(root, wt)}에서 풀고 다시 finish`); };
  const inRebase = () => ['rebase-merge', 'rebase-apply'].some((d) => existsSync(resolve(wt, git(wt, ['rev-parse', '--git-path', d]))));
  const list = (cmd) => gitPaths(wt, cmd);   // -z(O57)
  try { git(wt, ['rebase', base], { quiet: true }); return 'rebase'; } catch { if (!inRebase()) throw stop(); }   // 시작 전 거부(덮어쓸 미추적 파일 등)는 충돌이 아니다 — 넘기지 않는다
  let regen = false;
  for (let i = 0; i < 1000 && inRebase(); i++) {
    const un = list(['diff', '--name-only', '--diff-filter=U']);
    if (un.some((f) => !LOCAL_INDEXES.includes(f) && !TRACKED_INDEXES.includes(f))) throw stop();
    const lo = un.filter((f) => LOCAL_INDEXES.includes(f)), tr = un.filter((f) => TRACKED_INDEXES.includes(f));
    if (lo.length) {   // 작업 파일까지 지운다 — 남겨 두면 다음 커밋의 충돌에서 git이 그 자리를 비켜 "<경로>~<sha> …"로 써 worktree가 더러워진다. 로컬 인덱스는 build-index가 다시 만든다
      git(wt, ['rm', '-q', '-f', '--', ...lo], { quiet: true });
      for (const f of lo) { const d = join(wt, dirname(f)); if (existsSync(d)) for (const n of readdirSync(d)) if (n.startsWith(basename(f) + '~')) rmSync(join(d, n), { force: true }); }
    }
    if (tr.length) { git(wt, ['checkout', '--ours', '--', ...tr], { quiet: true }); git(wt, ['add', '--', ...tr], { quiet: true }); regen = true; }   // rebase 중 ours = base
    try { git(wt, ['rebase', '--continue'], { env, quiet: true }); }
    catch { if (!list(['diff', '--name-only', '--diff-filter=U']).length && !list(['diff', '--cached', '--name-only']).length) { try { git(wt, ['rebase', '--skip'], { env, quiet: true }); } catch { /* 다음 커밋에서 또 멈췄다 — 되풀이 */ } } }
  }
  if (inRebase()) throw stop();
  if (regen) {   // base 쪽을 택한 추적 인덱스를 브랜치 기록 기준으로 다시 만든다
    const bi = [root, wt].map((d) => join(d, '.harness', 'scripts', 'build-index.mjs')).find(existsSync);
    if (bi) runNode(wt, [bi, '--root', wt], { quiet: true });
    const changed = TRACKED_INDEXES.filter((f) => existsSync(join(wt, f)) && git(wt, ['status', '--porcelain', '--', f]));
    if (changed.length) git(wt, ['commit', '-q', '-m', `생성 인덱스 다시 만듦 — ${base} 위 rebase 뒤 (work.mjs finish)`, '--', ...changed], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true });
  }
  return 'rebase';
}
/** worktree 브랜치에 base를 merge로 받는다(O65 재시도). 충돌이 생성 인덱스뿐이면 rebaseOnto와 같이 푼다 — 추적 인덱스는 base 쪽을 받고 다시 만들어 커밋 · 로컬 인덱스는 지움.
 *  그 밖 파일이 충돌하면 abort하고 { ok: false, conflicts }(#51 리뷰 P3 — 스펙을 함께 바꾼 FDR 둘이 거의 같이 finish하면 docs/specs/index.md가 늘 충돌했다) */
export function mergeBaseRegen(root, wt, base, env = {}) {
  try { git(wt, ['merge', '--no-edit', base], { env, quiet: true }); return { ok: true, regen: null }; } catch { /* 아래 */ }
  const un = gitPaths(wt, ['diff', '--name-only', '--diff-filter=U']);
  const abort = () => { try { git(wt, ['merge', '--abort'], { quiet: true }); } catch { /* */ } };
  if (!un.length || un.some((f) => !LOCAL_INDEXES.includes(f) && !TRACKED_INDEXES.includes(f))) { abort(); return { ok: false, conflicts: un.length ? un : ['(시작 전 거부)'] }; }
  const lo = un.filter((f) => LOCAL_INDEXES.includes(f)), tr = un.filter((f) => TRACKED_INDEXES.includes(f));
  if (lo.length) git(wt, ['rm', '-q', '-f', '--', ...lo], { quiet: true });
  if (tr.length) { git(wt, ['checkout', '--theirs', '--', ...tr], { quiet: true }); git(wt, ['add', '--', ...tr], { quiet: true }); }   // merge 중 theirs = base
  git(wt, ['commit', '-q', '--no-edit'], { env: { ...env, HARNESS_WORK_FINISH: '1' }, quiet: true });
  const bi = [root, wt].map((d) => join(d, '.harness', 'scripts', 'build-index.mjs')).find(existsSync);
  if (bi) runNode(wt, [bi, '--root', wt], { quiet: true });
  const changed = TRACKED_INDEXES.filter((f) => existsSync(join(wt, f)) && git(wt, ['status', '--porcelain', '--', f]));
  if (changed.length) git(wt, ['commit', '-q', '-m', `생성 인덱스 다시 만듦 — ${base} merge 뒤 (work.mjs finish)`, '--', ...changed], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true });
  return { ok: true, regen: un };
}

const syncNote = (mode, base) => (mode === 'already' ? `${base}를 이미 품음 — rebase 건너뜀(커밋 해시 그대로)` : mode === 'merge' ? `병합 커밋이 있는 브랜치 — ${base}를 merge로 받음(rebase 안 함)` : '');

const FF_RETRIES = 2;   // O65 — ff 직전 base가 나아가면 merge로 받고 다시 검사하는 횟수 상한
export function finish(root, id, { gates = true, gh = true, draft = false, discardIgnored = false, rescueLimit = 0, beforeFf = null, gateRunner = null } = {}) {   // beforeFf · gateRunner: self-test 전용(O65)
  const c = config(root);
  const r = record(root, id) || { id, type: id.split('-')[0] };
  // 구현 전 FDR을 finish가 shipped로 올리면 안 된다 — 설계 검토는 상태를 두고 초안 PR로(--draft)
  // 단계는 worktree(브랜치)의 기록에서 읽는다 — 본 트리(main)의 사본은 착수 때 그대로라 spec으로 남아 있다
  const wr = existsSync(join(root, c.dir, id)) ? record(join(root, c.dir, id), id) : null;
  const sr = wr || r;
  const pre = sr.type === 'FDR' && sr.path ? preImplStage(sr.path) : null;
  if (draft && (r.type !== 'FDR' || c.merge !== 'pr')) throw new Error(`--draft는 FDR이고 work.merge: pr일 때만 — 초안 PR로 설계 검토를 받는 길이다`);
  if (pre && !draft) throw new Error(`${id}는 아직 ${pre} 단계다 — finish는 구현·시험을 마친 뒤에 한다(shipped로 올린다). 설계 검토를 받으려면: node .harness/scripts/work.mjs finish ${id} --draft (상태는 그대로 · 초안 PR)`);
  const branch = branchOf(id);
  const wt = join(root, c.dir, id);
  if (!existsSync(wt)) throw new Error(`열린 worktree가 없다: ${relative(root, wt)}`);
  settleLocalIndexes(wt);
  if (!clean(wt)) throw new Error(`worktree에 미커밋 변경이 있다 — 커밋하거나 버린 뒤 finish`);
  // 병합 대상 — FDR 기록 머리의 base:(없으면 work.base). 올릴 자리 · PR base · 리뷰 하한의 기준이 모두 이 브랜치다. ff로 병합할 때는 본 트리가 그 브랜치여야 한다(PR은 본 트리를 쓰지 않는다 — 예전처럼 work.base)
  const tgt = targetOf(sr, c); const onto = targetRef(root, tgt, c);
  if (tgt !== c.base) { try { git(root, ['rev-parse', '-q', '--verify', `${onto}^{commit}`], { quiet: true }); } catch { throw new Error(`${id}의 병합 대상 ${tgt}가 이 저장소에 없다(로컬 · origin) — 기록 머리의 base:를 고치거나 git fetch 뒤 다시 finish(상태는 바꾸지 않았다)`); } }
  const rootNeed = !draft && r.type === 'FDR' && c.merge !== 'pr' ? tgt : c.base;
  if (git(root, ['branch', '--show-current']) !== rootNeed) throw new Error(`본 트리가 ${rootNeed}가 아니다: ${git(root, ['branch', '--show-current'])}`);
  // 본 트리 검사(O56) — 여러 세션이 한 본 트리를 같이 쓴다. 다른 세션이 new-doc으로 막 만든 미추적 기록 때문에 남의 finish가 막히지 않게,
  // 이 finish가 본 트리에 실제로 쓰는 경우(ff 병합 · 기록만 반입)에 추적 파일 변경 전부와 건드릴 경로에 겹치는 미추적만 막는다. PR(병합은 서버)은 본 트리를 쓰지 않는다
  const rootNotes = [];
  const writesRoot = !draft && !(['FDR', 'PLAN'].includes(r.type) && c.merge === 'pr');
  if (writesRoot) {
    const isFlow = ['FDR', 'PLAN'].includes(r.type);
    const touched = isFlow ? git(root, ['diff', '--name-only', '-z', `${onto}...${branch}`], { raw: true }).split('\0').filter(Boolean)
      : [recordRel(id), `${recordRel(id)}.md`];
    const b = rootBlockers(root, touched);
    if (b.tracked.length) throw new Error(`본 트리의 추적 파일 변경이 이 병합이 쓸 경로와 겹친다 — 병합 전에 커밋하거나 되돌린다: ${b.tracked.slice(0, 5).join(', ')}${b.tracked.length > 5 ? ` 외 ${b.tracked.length - 5}` : ''}`);
    if (b.overlap.length) throw new Error(`본 트리의 미추적 경로가 이 병합이 쓸 경로와 겹친다 — 옮기거나 지운 뒤 finish: ${b.overlap.slice(0, 5).join(', ')}`);
    if (b.trackedOthers.length) rootNotes.push(`본 트리의 추적 파일 변경 ${b.trackedOthers.length}개(예: ${b.trackedOthers[0]})는 이 병합과 겹치지 않아 그대로 두고 병합한다 — 다른 세션이 고쳐 둔 것일 수 있다(커밋은 그쪽이)`);
    if (b.others.length) rootNotes.push(`본 트리의 미추적 경로 ${b.others.length}개(예: ${b.others[0]})는 이 병합과 겹치지 않아 그대로 둔다 — 다른 세션의 새 기록일 수 있다`);
  }
  // R11 — 이 브랜치가 고친 기록에 오늘 세션 로그 행이 없으면 보고(막지 않는다 · 강제 등급 report). Stop 훅이 없는 런타임도 여기서 받는다
  let logMissing = [];
  try { logMissing = findMissing(wt, gitPaths(root, ['diff', '--name-only', `${onto}...${branchOf(id)}`], { quiet: true })); } catch { /* base가 없음 등 — 보고만이라 넘어간다 */ }
  const notes = [hooksPathNote(root), logMissing.length ? `세션 로그 미기록: ${logMissing.join(', ')} — 오늘 행(완료·가설·미결·재개점)을 남기면 다음 세션이 이어받는다` : '', ...rootNotes].filter(Boolean);
  const env = { HARNESS_WORK_FINISH: '1' };
  let merged = 'none';
  if (draft) {   // 상태를 바꾸지 않는다 — rebase · lint · push · 초안 PR
    { const sn = syncNote(rebaseOnto(root, wt, onto), onto); if (sn) notes.push(sn); }
    if (gates) runNode(wt, ['.harness/scripts/lint.mjs'], { stdio: 'inherit' });
    git(root, ['push', '-u', '--force-with-lease', 'origin', branch], { quiet: true, env: { HARNESS_WORK_FINISH: '1' } });   // pre-push(check-push.mjs)가 자기 기록 브랜치 재push로 알아본다(O58)
    const pr = openPr(root, id, { branch, base: tgt, gh, draft: true });
    return { id, branch, merged: 'draft', notes, note: `${pr.note} · 상태 그대로(${pre || r.status}) — 구현·시험을 마친 뒤 --draft 없이 finish` };
  }
  if (['FDR', 'PLAN'].includes(r.type)) {
    // O72 — shipped로 올리기 전에 스펙 병합: §1 델타가 있으면 이 브랜치의 docs/specs/<capability>/spec.md에 병합 흔적(ID) 또는 「- 스펙 영향 없음: <사유>」(lint ⑩과 같은 판정)
    //   specs.enforce_from보다 앞선 ID는 알림만(옛 기록 이행) — 없으면 전부 막는다
    if (r.type === 'FDR') { const wr = record(wt, id); const sm = wr ? specMergeProblem(wt, wr.path, id) : '';
      if (sm) { if (beforeEnforce(id, enforceFromOf(rd(join(wt, 'harness.yaml'))))) notes.push(`스펙 병합 미완(specs.enforce_from 앞 기록이라 막지 않음): ${sm}`); else throw new Error(`스펙 병합 전에는 finish하지 않는다 — ${sm} (O72 · 런북 「스펙 병합 → 07-close → finish」)`); }
      else if (wr) { const sw = specMergeWarning(wt, wr.path, id); if (sw) notes.push(`스펙 병합 확인(막지 않음 — 이름 일치는 리뷰 몫): ${sw}`); } }
    markShipped(wt, id, root);   // 병합되면 main에서 이 기록은 shipped — 활성 FDR로 남아 scope 겹침(lint ⑭)·카드에 걸리지 않게. ff면 곧바로, pr이면 병합될 때 main에 닿는다
    // rebase 먼저 — lint가 main의 최신 기록(다른 FDR의 shipped 등)을 보고 판정해야 한다
    settleLocalIndexes(wt);   // markShipped의 build-index가 브랜치가 아직 추적하는 로컬 인덱스를 다시 썼다 — 버려야 rebase가 시작된다
    { const sn = syncNote(rebaseOnto(root, wt, onto), onto); if (sn) notes.push(sn); }
    const runGates = gateRunner || (() => { runNode(wt, ['.harness/scripts/lint.mjs'], { stdio: 'inherit' }); if (c.merge !== 'pr') reviewGuard(wt, id, onto); });   // O65 — 처음과 재시도가 같은 검사
    if (gates) runGates('first');   // ff(S)에도 PR과 같은 하한 — 혼자여도 검사는 다른 세션(또는 risk low·medium 리뷰 서브에이전트)이 한다
    if (c.merge === 'pr') {
      git(root, ['push', '-u', '--force-with-lease', 'origin', branch], { quiet: true, env: { HARNESS_WORK_FINISH: '1' } });   // pre-push(check-push.mjs)가 자기 기록 브랜치 재push로 알아본다(O58)   // 자기 기록 브랜치만 — rebase 뒤 재push
      const pr = openPr(root, id, { branch, base: tgt, gh });
      return { id, branch, merged: 'pr', notes, note: `${pr.note} · CI(harness)가 리뷰 판정까지 묻는다 — 리뷰어가 판정을 쓰면 커밋 후 다시 finish(PR 본문 갱신) · 병합 뒤 node .harness/scripts/work.mjs gc --apply` };
    }
    // O65 — shipped 커밋 · rebase · 검사 뒤 ff 직전에 다른 세션이 base에 커밋하면 --ff-only가 멈췄다(여러 세션이 main에 커밋).
    //   그러면 브랜치에 base를 merge로 받고(rebase 아님 — 판정 기준은 내용 비교라 유지) lint · 리뷰 하한을 다시 돌린 뒤 한 번 더 ff. 상한 FF_RETRIES
    for (let attempt = 0; ; attempt++) {
      if (beforeFf) beforeFf(attempt);   // self-test 전용 — ff 직전 base를 옮겨 본다
      { // #48 리뷰 P3 — 처음 잰 겹침은 rebase · shipped 표시 · 재생성 인덱스 커밋 전이다. ff가 실제로 쓸 경로로 다시 재서 git 오류 대신 사유로 멈춘다
        const b2 = rootBlockers(root, git(root, ['diff', '--name-only', '-z', `${onto}...${branch}`], { raw: true }).split('\0').filter(Boolean));
        if (b2.tracked.length || b2.overlap.length) throw new Error(`본 트리의 변경이 ff 병합이 쓸 경로와 겹친다(rebase · shipped 표시 뒤 다시 잼) — 커밋 · 되돌리기 · 옮긴 뒤 다시 finish: ${[...b2.tracked, ...b2.overlap].slice(0, 5).join(', ')}`); }
      try { git(root, ['merge', '--ff-only', branch], { env, quiet: true }); break; }
      catch (e) {
        if (isAncestor(root, onto, branch)) throw e;   // base가 나아간 것이 아니다 — 다른 까닭(작업 트리 덮어쓰기 등)은 그대로
        // 상한 — 마지막 ff 오류 원문을 붙인다: ff를 막은 것이 base 나아감이 아니라 본 트리 상태(겹치는 dirty 등)여도 가려지지 않게(#51 리뷰 P3)
        if (attempt >= FF_RETRIES) throw new Error(`ff 병합 직전 ${onto}가 계속 나아간다(${attempt + 1}회) — 잠시 뒤 다시 finish (O65) · 마지막 ff 오류: ${String(e.stderr || e.message).trim().split('\n').filter(Boolean).slice(-1)[0] || '(원문 없음)'}`);
        const mr = mergeBaseRegen(root, wt, onto, env);
        if (!mr.ok) throw new Error(`ff 병합 직전 ${onto}가 나아갔고 merge로 받다 충돌(${mr.conflicts.slice(0, 3).join(' · ')}) — worktree ${relative(root, wt)}에서 git merge ${onto}로 풀고 커밋한 뒤 다시 finish (O65)`);
        if (mr.regen) notes.push(`merge 중 생성 인덱스(${mr.regen.join(' · ')})만 충돌 — ${onto} 쪽을 받아 다시 만들었다(#51 리뷰 P3)`);
        notes.push(`ff 직전 ${onto}가 나아가 merge로 받고 lint · 리뷰 하한을 다시 돌렸다(${attempt + 1}회 · O65)`);
        if (gates) runGates('retry');
      }
    }
    merged = 'ff';
  } else {
    // rfc·ho·mtg·inc·retro: 기록 폴더만 main에. 코드(spike)는 병합하지 않는다 — 결론의 증거이지 제품이 아니다
    const relRec = existsSync(join(root, recordDir(id), id)) || git(root, ['ls-tree', '-d', branch, '--', recordRel(id)]) ? recordRel(id) : `${recordRel(id)}.md`;
    git(root, ['checkout', branch, '--', relRec], { quiet: true });
    try { git(root, ['commit', '-q', '-m', `${id} 기록 반입 (${branch} — 코드는 병합하지 않음)`, '--', relRec], { env, quiet: true }); merged = 'records-only'; } catch { merged = 'records-unchanged'; }
  }
  const rs = rescueIgnored(root, wt, id, { link: c.link, discard: discardIgnored, ...(rescueLimit ? { limit: rescueLimit } : {}) });
  notes.push(...rescueNotes(rs));
  // 옮기지 못한 것(실패 · 크기 상한)이 있으면 worktree · 브랜치를 지우지 않는다(#44 리뷰 P2 — 지울 수 없는 것을 말없이 지우지 않는다). 병합은 끝났다 — 확인 뒤 gc --apply 또는 finish --discard-ignored
  const keepWt = rs.failed.length || rs.large.length;
  if (keepWt) notes.push(`worktree ${relative(root, wt).split(sep).join('/')}와 브랜치 ${branch}를 지우지 않고 남겼다 — 옮기지 못한 무시 파일을 확인한 뒤 work.mjs gc --apply(다시 옮김) 또는 손으로 지운다`);
  else { git(root, ['worktree', 'remove', wt], { quiet: true }); git(root, ['branch', '-D', branch], { quiet: true }); }
  // start가 올린 원격 점유 브랜치 — 여기(ff 병합·기록만 반입)는 PR이 없어 아무도 지우지 않는다. 남으면 다음 start가 「이미 착수」로 읽는다
  try { if (hasOrigin(root) && git(root, ['ls-remote', '--heads', 'origin', branch], { quiet: true })) git(root, ['push', '-q', 'origin', '--delete', branch], { quiet: true }); } catch { /* 원격에 닿지 못함 — 손으로 */ }
  return { id, branch, merged, notes };
}

export async function promote(root, rfcId, slug, title, { agent = '(모델 미확인)' } = {}) {
  const r = record(root, rfcId);
  if (!r || r.type !== 'RFC') throw new Error(`RFC가 아니다: ${rfcId}`);
  const rfcBranch = branchOf(rfcId);
  if (!branchExists(root, rfcBranch)) throw new Error(`spike 브랜치가 없다: ${rfcBranch} (promote는 finish 전에 — 기록 반입은 finish, 코드 승격은 promote)`);
  const { create } = await import('./new-doc.mjs');
  const fdr = create(root, 'fdr', slug, title, { agent });
  for (const f of ['fdr.md', 'manifest.yaml']) { const p = join(fdr.path, f); if (existsSync(p)) writeFileSync(p, rd(p).replace(/^source_rfc:.*$/m, `source_rfc: ${rfcId}`)); }
  const fdrRel = relative(root, fdr.path).replace(/\\/g, '/');
  git(root, ['add', '--', fdrRel]);
  git(root, ['commit', '-q', '-m', `${fdr.id} 생성 — ${rfcId} 승격`, '--', fdrRel], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true });
  const w = start(root, fdr.id);
  try { git(w.path, ['merge', '--squash', rfcBranch], { quiet: true }); } catch { throw new Error(`squash 병합 충돌 — ${relative(root, w.path)}에서 풀고 커밋`); }
  // RFC 기록 폴더 자체는 main에 이미 있거나 finish가 반입한다 — spike 커밋에 섞여 들어온 RFC 폴더 변경은 되돌린다
  try { git(w.path, ['reset', '-q', 'HEAD', '--', recordRel(rfcId)], { quiet: true }); git(w.path, ['checkout', '--', recordRel(rfcId)], { quiet: true }); } catch { /* 변경 없음 */ }
  git(w.path, ['commit', '-q', '-m', `${fdr.id}: ${rfcId} spike 재기반 (squash)`, '--allow-empty'], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true });
  return { fdr: fdr.id, branch: w.branch, path: w.path, from: rfcBranch };
}

export function list(root) {
  const c = config(root); const d = join(root, c.dir);
  if (!existsSync(d)) return [];
  // 닫힘은 main 체크아웃의 기록으로만 본다. start로 연 기록은 finish(PR 병합) 전까지 브랜치에만 있다 — main에 없다고 닫힘으로 보면 활성 worktree를 지운다
  return readdirSync(d).filter((n) => existsSync(join(d, n, '.git'))).map((n) => {
    const wt = join(d, n); const r = record(root, n); const rb = r ? null : record(wt, n);
    return { id: n, status: r ? r.status : rb ? `${rb.status} (기록이 브랜치에만)` : '(기록 없음)', closed: r ? r.closed : false, unknown: !r && !rb, dirty: !clean(wt) };
  });
}
/** --json 기계 출력(ADR-261201-script-json) — 계약 harnessc.work-list/1 · work-start/1 · work-finish/1. 키 추가는 같은 버전, 제거 · 이름 · 뜻 변경은 /2로 */
export function jsonOut(cmd, r, root) {
  if (cmd === 'list') return { schema: 'harnessc.work-list/1', worktrees: r.map((w) => ({ id: w.id, status: w.status, dirty: Boolean(w.dirty), closed: Boolean(w.closed) })) };
  if (cmd === 'start') return { schema: 'harnessc.work-start/1', id: r.id, branch: r.branch, path: relative(root, r.path).split(sep).join('/'), claimed: r.claimed || null, notes: r.notes || [] };
  if (cmd === 'finish') return { schema: 'harnessc.work-finish/1', id: r.id, merged: r.merged, note: r.note || null, notes: r.notes || [] };
  throw new Error('--json 없는 명령: ' + cmd);
}
const onBranch = (root, b, id) => { try { return git(root, ['ls-tree', '--name-only', b, '--', recordRel(id)], { quiet: true }).length > 0; } catch { return false; } };
/**
 * 원격 기본 브랜치 보호(gh api) — 직접 push 금지 · 필수 검사 harness(.github/workflows/harness.yml) · 필수 승인 N(티어 기본 S 0 · M 1 · L 2) · force-push·삭제 금지.
 * GitHub Free의 비공개 저장소는 보호 규칙을 쓸 수 없다(403) — 그때도 CI 실패 표시는 남지만 병합을 막지는 못한다고 알린다.
 */
export function protect(root, { reviews, dryRun = false } = {}) {
  const c = config(root); const tier = yamlScalar(rd(join(root, 'harness.yaml')), 'tier') || 'M';
  const n = reviews ?? ({ S: 0, M: 1, L: 2 }[tier] ?? 1);
  const rule = { required_status_checks: { strict: true, contexts: ['harness'] }, enforce_admins: false, required_pull_request_reviews: n ? { required_approving_review_count: n, dismiss_stale_reviews: true } : null, restrictions: null, allow_force_pushes: false, allow_deletions: false };
  if (dryRun) return { base: c.base, rule, applied: false };
  const f = join(root, '.git', 'BRANCH_PROTECTION.json'); writeFileSync(f, JSON.stringify(rule));
  try { runGh(root, ['api', '-X', 'PUT', `repos/{owner}/{repo}/branches/${c.base}/protection`, '--input', f]); return { base: c.base, rule, applied: true }; }
  catch (e) { const msg = String(e.stderr || e.message); if (/403|Upgrade to GitHub Pro|not available/i.test(msg)) throw new Error(`보호 규칙을 쓸 수 없다(GitHub Free의 비공개 저장소) — CI(harness)는 PR에 실패를 표시하지만 병합을 막지는 못한다. 저장소를 공개하거나 Team/Pro로 올린 뒤 다시 protect`); throw new Error(`gh api 실패: ${msg.trim().split('\n').pop()}`); }
}
/** 원격에서 병합된 PR의 head 브랜치 집합 — gh가 없으면 빈 집합(기록 상태로만 판정) */
export function mergedPrBranches(root) {
  try { const out = String(runGh(root, ['pr', 'list', '--state', 'merged', '--limit', '200', '--json', 'headRefName', '-q', '.[].headRefName'], { quiet: true })); return new Set(out.split('\n').map((s) => s.trim()).filter(Boolean)); } catch { return new Set(); }
}
export function gc(root, { apply = false, merged = mergedPrBranches(root), rescueLimit = 0 } = {}) {
  const c = config(root);
  const out = [];
  // ff로 병합된 shipped(브랜치가 이미 base 안)도 끝난 것 — finish가 옮기지 못한 무시 파일 때문에 남긴 worktree(#44 리뷰 P2)를 gc가 다시 옮기고 지운다
  const ffDone = (x) => ffMerged(root, x.id, c);
  for (const w of list(root).map((x) => (merged.has(branchOf(x.id)) ? { ...x, closed: true, status: `${x.status} · PR 병합됨` } : ffDone(x) ? { ...x, closed: true, status: `shipped · ${targetOf((existsSync(join(root, c.dir, x.id)) && record(join(root, c.dir, x.id), x.id)) || record(root, x.id), c)}에 병합됨` } : x))) if (!w.closed && w.unknown) out.push({ ...w, action: 'skip(기록 없음 — 손으로 확인)' }); else if (w.closed) { if (w.dirty) out.push({ ...w, action: 'skip(dirty)' }); else {
    if (!apply) { out.push({ ...w, action: 'would-remove' }); continue; }
    // 한 worktree의 옮기기 실패가 나머지를 막지 않는다 · 옮기지 못한 것이 있으면 그 worktree는 지우지 않는다(#44 리뷰 P2)
    const rs = rescueIgnored(root, join(root, c.dir, w.id), w.id, { link: c.link, ...(rescueLimit ? { limit: rescueLimit } : {}) });
    const extra = { ...(rs.moved.length ? { rescued: `${rs.dest}/ (${rs.moved.length})` } : {}), ...(rescueNotes(rs).length ? { notes: rescueNotes(rs) } : {}) };
    if (rs.failed.length || rs.large.length) { out.push({ ...w, action: 'kept(무시 파일을 옮기지 못함 — 확인 뒤 다시 gc --apply 또는 손으로)', ...extra }); continue; }
    try { git(root, ['worktree', 'remove', join(root, c.dir, w.id)], { quiet: true }); if (branchExists(root, branchOf(w.id))) git(root, ['branch', '-D', branchOf(w.id)], { quiet: true }); out.push({ ...w, action: 'removed', ...extra }); }
    catch (e) { out.push({ ...w, action: `kept(지우지 못함 — ${String(e.message || e).split('\n')[0]})`, ...extra }); }
  } }
  for (const b of git(root, ['branch', '--list', 'fdr/*', 'rfc/*', 'ho/*', 'plan/*', 'mtg/*']).split('\n').map((s) => s.replace(/^\*?\s*/, '')).filter(Boolean)) {
    const id = b.split('/')[1]; const r = record(root, id);
    if (existsSync(join(root, c.dir, id))) continue;   // worktree가 있는 브랜치는 위 고리가 판정한다
    if ((r && r.closed) || merged.has(b)) { if (apply) git(root, ['branch', '-D', b], { quiet: true }); out.push({ id, status: r ? r.status : '(기록 없음) · PR 병합됨', action: apply ? 'branch-deleted' : 'would-delete-branch' }); }
    else if (!r) out.push({ id, status: onBranch(root, b, id) ? '(기록이 브랜치에만)' : '(기록 없음)', action: 'skip(main에 기록 없음 — 손으로 확인)' });   // 지우는 쪽을 기본으로 두지 않는다 — push 안 한 커밋은 reflog에만 남는다
  }
  return out;
}

if (process.argv.includes('--self-test')) {
  const { execSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const tmp = join(HERE, '..', '.work-selftest'); rmSync(tmp, { recursive: true, force: true });
  const RFC_DIR = RECORD_DIRS.RFC, FDR_DIR = RECORD_DIRS.FDR;
  mkdirSync(join(tmp, RFC_DIR), { recursive: true }); mkdirSync(join(tmp, '.harness', 'scripts'), { recursive: true });
  for (const f of ['new-doc.mjs', 'build-index.mjs', 'lib/refs.mjs', 'lib/records.mjs', 'lib/upstream.mjs', 'lib/generated-index.mjs', 'lib/json-contract.mjs', 'lib/run.mjs', 'lib/dates.mjs']) { mkdirSync(dirname(join(tmp, '.harness', 'scripts', f)), { recursive: true }); writeFileSync(join(tmp, '.harness', 'scripts', f), readFileSync(join(HERE, f))); }
  execSync(`xcopy /E /I /Q "${join(DEFAULT_ROOT, '.harness', 'templates')}" "${join(tmp, '.harness', 'templates')}" >nul 2>&1 || cp -r "${join(DEFAULT_ROOT, '.harness', 'templates')}" "${join(tmp, '.harness', 'templates')}"`, { shell: true, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
  writeFileSync(join(tmp, 'harness.yaml'), 'tier: S\nwork:   # 머리 줄 주석도 허용\n  dir: .worktrees\n  base: main\n  merge: ff\n  link: [.env.local]\n');
  writeFileSync(join(tmp, '.env.local'), 'SECRET=1\n'); writeFileSync(join(tmp, '.gitignore'), ['.env.local', ...LOCAL_INDEXES].join('\n') + '\n');
  writeFileSync(join(tmp, 'tsconfig.json'), '{ "compilerOptions": {}, "exclude": ["node_modules"] }\n'); writeFileSync(join(tmp, '.eslintignore'), 'dist/\n');
  mkdirSync(join(tmp, RFC_DIR, 'RFC-260101-spike'), { recursive: true }); writeFileSync(join(tmp, RFC_DIR, 'RFC-260101-spike', 'rfc.md'), '# RFC\n\n- 상태: Open\n- 작성: t\n');
  const g = (c, cwd = tmp) => execSync(`git ${c}`, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
  g('init -q -b main'); g('config user.email t@t'); g('config user.name t'); g('config core.autocrlf false'); g('add -A'); g('commit -q -m init');
  const fails = [];
  try {
    try { start(tmp, 'RFC-260101-spike'); fails.push('문서 RFC에 새 worktree 착수'); } catch (error) { if (!/FDR만/.test(error.message)) throw error; }
    const w = openWorktree(tmp, 'RFC-260101-spike', config(tmp));
    if (!existsSync(join(w.path, '.git')) || w.branch !== 'rfc/RFC-260101-spike') fails.push('start: worktree/브랜치');
    if (!existsSync(join(w.path, '.env.local'))) fails.push('start: 로컬 재료 링크');
    if (!/\.worktrees\//.test(rd(join(tmp, '.gitignore')))) fails.push('start: gitignore');
    if (!JSON.parse(rd(join(tmp, 'tsconfig.json'))).exclude.includes('.worktrees') || !/\.worktrees\//.test(rd(join(tmp, '.eslintignore')))) fails.push('start: 빌드 도구 ignore 등재');
    if (!clean(tmp)) fails.push('start: ignore 등재가 커밋되지 않음');
    try { start(tmp, 'FDR-000000-none'); fails.push('없는 기록 통과'); } catch { /* 기대 */ }
    mkdirSync(join(w.path, 'src'), { recursive: true }); writeFileSync(join(w.path, 'src', 'spike.ts'), 'export const x = 1;\n');
    writeFileSync(join(w.path, RFC_DIR, 'RFC-260101-spike', 'rfc.md'), '# RFC\n\n- 상태: Concluded\n- 작성: t\n결론: 된다\n');
    g('add -A', w.path); g('commit -q -m spike', w.path);
    const p = await promote(tmp, 'RFC-260101-spike', 'feature', '기능', { agent: 't' });
    if (!existsSync(join(p.path, 'src', 'spike.ts'))) fails.push('promote: spike 코드 재기반');
    if (!/source_rfc: RFC-260101-spike/.test(rd(join(p.path, FDR_DIR, p.fdr, 'fdr.md')))) fails.push('promote: source_rfc');
    if (!existsSync(join(tmp, FDR_DIR, p.fdr))) fails.push('promote: FDR 자리(docs/features) 아님');
    if (g('log --oneline main..HEAD', p.path).split('\n').length !== 1) fails.push('promote: squash 1커밋 아님');
    { const hy = join(tmp, 'harness.yaml'); const original = rd(hy);
      const queued = 'FDR-260101-limit'; const dir = join(tmp, FDR_DIR, queued);
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'fdr.md'), '---\nstatus: draft\n---\n');
      writeFileSync(hy, original + '  max_open: 1\n');
      try { start(tmp, queued, { claim: false }); fails.push('미병합 WIP 상한 초과 착수'); } catch (error) { if (!/상한 1개/.test(error.message)) throw error; }
      if (existsSync(join(tmp, '.worktrees', queued)) || branchExists(tmp, branchOf(queued))) fails.push('상한 거부가 Git 작업을 남김');
      writeFileSync(hy, original); rmSync(dir, { recursive: true, force: true });
    }
    const f1 = finish(tmp, 'RFC-260101-spike', { gates: false });
    if (!(f1.notes || []).some((x) => /세션 로그 미기록: docs\/research\/RFC-260101-spike/.test(x))) fails.push('finish: 세션 로그 없는 기록을 보고하지 않음(R11) ' + JSON.stringify(f1.notes));
    if (f1.merged !== 'records-only' || existsSync(join(tmp, 'src', 'spike.ts')) || !/Concluded/.test(rd(join(tmp, RFC_DIR, 'RFC-260101-spike', 'rfc.md')))) fails.push(`finish(rfc): 기록만 반입이어야 함 (${f1.merged})`);
    if (g('branch --list rfc/RFC-260101-spike')) fails.push('finish: rfc 브랜치 잔존');
    // r3 R3-4 — config는 parseWork와 같은 해석: CRLF·절 안 빈 줄에서도 base·merge를 읽는다(옛 정규식은 main·ff로 떨어졌다)
    { const cd = join(tmp, '.scratch', 'cfg'); mkdirSync(cd, { recursive: true }); writeFileSync(join(cd, 'harness.yaml'), 'work:\r\n  dir: wt\r\n\r\n  base: dev\r\n  merge: pr\r\n  link:\r\n    - .env.local\r\n'); const c = config(cd); if (c.base !== 'dev' || c.merge !== 'pr' || c.dir !== 'wt' || c.link.join() !== '.env.local' || c.setup !== '') fails.push('config: CRLF·빈 줄·블록 목록 해석 ' + JSON.stringify(c));
      writeFileSync(join(cd, 'harness.yaml'), 'work:\n  base: main\n   merge: pr\n'); try { config(cd); fails.push('config: 읽지 못한 줄(merge)을 기본값 ff로 넘김'); } catch (e) { if (!/work 절을 읽지 못했다/.test(e.message)) fails.push('config 거부 사유: ' + e.message); }
      // base · dir은 git 인자 · 경로가 된다 — 인자 주입 · 셸 메타 문자 · 상위 폴더는 거부(lib/run.mjs SAFE_REF · SAFE_DIR)
      for (const [k, v] of [['base', '--upload-pack=x'], ['base', 'm$(x)'], ['base', 'a;b'], ['dir', '../out'], ['dir', '-x'], ['dir', 'a b']]) {
        writeFileSync(join(cd, 'harness.yaml'), `work:\n  ${k}: "${v}"\n`); try { config(cd); fails.push(`config: work.${k} ${v}를 받음`); } catch (e) { if (!/꼴이 아니다/.test(e.message)) fails.push(`config work.${k} 거부 사유: ` + e.message); }
      }
      writeFileSync(join(cd, 'harness.yaml'), 'work:\n  base: release/1.2\n  dir: work/trees\n'); try { const cc = config(cd); if (cc.base !== 'release/1.2' || cc.dir !== 'work/trees') fails.push('config 정상 값 ' + JSON.stringify(cc)); } catch (e) { fails.push('config 정상 값 거부: ' + e.message); }
      rmSync(cd, { recursive: true, force: true }); }
    // ff에도 리뷰 하한 — 판정 없이 gates로 finish하면 거부, 판정(리뷰어≠작성자)을 적으면 통과. lint는 임시 저장소에서 못 돌므로 리뷰 검사만 보는 경로로
    const fdrMd = join(p.path, FDR_DIR, p.fdr, 'fdr.md');
    try { reviewGuard(p.path, p.fdr, "main"); fails.push('ff: 판정 없이 통과'); } catch (e) { if (!/판정 없음/.test(e.message)) fails.push('ff 리뷰 거부 사유: ' + e.message); }
    writeFileSync(fdrMd, rd(fdrMd).replace(/^## 5\. Review[^\n]*\n/m, (m) => `${m}\n- 리뷰어(모델): reviewer(b)\n- 판정: 통과\n`)); g('add -A', p.path); g('commit -q -m review', p.path);
    try { reviewGuard(p.path, p.fdr, "main"); } catch (e) { fails.push('ff: 판정 뒤에도 거부 — ' + e.message); }
    // ⑧ 판정 뒤 제품 코드가 바뀌면 판정 무효(ff도 PR과 같은 하한) · 다시 판정하면 통과
    writeFileSync(join(p.path, 'src', 'spike.ts'), 'export const x = 2;\n'); g('add -A', p.path); g('commit -q -m "after verdict"', p.path);
    try { reviewGuard(p.path, p.fdr, "main"); fails.push('ff: 판정 뒤 코드 변경 통과'); } catch (e) { if (!/판정 뒤에 제품 코드/.test(e.message)) fails.push('ff ⑧ 거부 사유: ' + e.message); }
    const rawR = (n, body) => { const ev = join(p.path, FDR_DIR, p.fdr, 'evidence', 'review'); mkdirSync(ev, { recursive: true }); writeFileSync(join(ev, n), body); };   // 재판정 원문(판정 줄 포함 — ci ⑧ #29 P2)
    writeFileSync(fdrMd, rd(fdrMd).replace('- 판정: 통과\n', '- 판정: 통과 (재판정 2026-01-02 · spike.ts 재확인)\n')); rawR('re-2.md', '# 재리뷰\n- 통과 — spike.ts 재확인\n'); g('add -A', p.path); g('commit -q -m review2', p.path);   // 재판정은 판정 줄 자체를 다시 쓴다 — 메모만 덧붙이면 판정이 바뀐 것이 아니다
    try { reviewGuard(p.path, p.fdr, "main"); } catch (e) { fails.push('ff: 재판정 뒤에도 거부 — ' + e.message); }
    // r3 R3-5 — 브랜치가 스스로 root_files에 등재한 루트 파일도 판정 뒤에 바꾸면 무효(base 쪽 root_files로 판정 — CI와 같다) · 다시 판정하면 통과
    writeFileSync(join(p.path, 'harness.yaml'), rd(join(p.path, 'harness.yaml')).replace('  link: [.env.local]\n', '  link: [.env.local]\n  root_files: [pyproject.toml]\n')); writeFileSync(join(p.path, 'pyproject.toml'), 'x\n'); g('add -A', p.path); g('commit -q -m "self-registered root file"', p.path);
    try { reviewGuard(p.path, p.fdr, "main"); fails.push('ff: 스스로 등재한 루트 파일의 판정 뒤 변경 통과'); } catch (e) { if (!/판정 뒤에 제품 코드/.test(e.message)) fails.push('ff ⑧(스스로 등재) 거부 사유: ' + e.message); }
    writeFileSync(fdrMd, rd(fdrMd).replace(/- 판정: 통과 \(재판정[^\n]*\n/, '- 판정: 통과 (재판정 2026-01-03 · pyproject.toml 재확인)\n')); rawR('re-3.md', '# 재리뷰\n- 통과 — pyproject.toml 재확인\n'); g('add -A', p.path); g('commit -q -m review3', p.path);
    try { reviewGuard(p.path, p.fdr, "main"); } catch (e) { fails.push('ff: 세 번째 판정 뒤에도 거부 — ' + e.message); }
    // r4 R4-2 — base에서 harness.yaml을 못 읽으면 코어 기본만(작업 트리가 등재한 pyproject.toml도 제품) · 읽으면 base 것
    if (baseNp(p.path, 'no-such-ref').test('pyproject.toml') || !baseNp(p.path, 'no-such-ref').test('README.md')) fails.push('baseNp: base를 못 읽을 때 작업 트리 root_files를 씀');
    if (baseNp(p.path, 'HEAD').test('pyproject.toml') !== true) fails.push('baseNp: 그 ref의 harness.yaml을 읽지 않음');
    // 구현 전 FDR(standard current_stage: design)은 --draft 없이 finish하지 않는다 · ff 저장소의 --draft는 거부 · 구현 뒤(impl)는 막지 않는다
    { const sd = join(tmp, FDR_DIR, 'FDR-260101-stdpre'); mkdirSync(sd, { recursive: true }); writeFileSync(join(sd, 'manifest.yaml'), 'id: FDR-260101-stdpre\nstatus: draft\ncurrent_stage: design\n');
      try { finish(tmp, 'FDR-260101-stdpre', { gates: false }); fails.push('finish: 구현 전 FDR을 받음'); } catch (e) { if (!/design 단계다/.test(e.message)) fails.push('finish 구현 전 거부 사유: ' + e.message); }
      try { finish(tmp, 'FDR-260101-stdpre', { gates: false, draft: true }); fails.push('finish --draft: ff 저장소에서 받음'); } catch (e) { if (!/--draft는/.test(e.message)) fails.push('finish --draft(ff) 거부 사유: ' + e.message); }
      if (preImplStage(sd) !== 'design') fails.push('preImplStage: design 미검출');
      writeFileSync(join(sd, 'manifest.yaml'), 'id: FDR-260101-stdpre\nstatus: draft\ncurrent_stage: impl\n'); if (preImplStage(sd) !== null) fails.push('preImplStage: impl을 구현 전으로 봄');
      // 단계는 worktree의 기록에서 읽는다 — 본 트리 사본이 spec이어도 worktree가 review면 거부하지 않고, 그 반대면 거부한다
      const wd = join(tmp, '.worktrees', 'FDR-260101-stdpre', FDR_DIR, 'FDR-260101-stdpre'); mkdirSync(wd, { recursive: true });
      writeFileSync(join(sd, 'manifest.yaml'), 'id: FDR-260101-stdpre\nstatus: draft\ncurrent_stage: spec\n'); writeFileSync(join(wd, 'manifest.yaml'), 'id: FDR-260101-stdpre\nstatus: in-progress\ncurrent_stage: review\n');
      try { finish(tmp, 'FDR-260101-stdpre', { gates: false }); } catch (e) { if (/단계다/.test(e.message)) fails.push('finish: 본 트리 사본(spec)으로 거부 — worktree는 review'); }
      writeFileSync(join(sd, 'manifest.yaml'), 'id: FDR-260101-stdpre\nstatus: draft\ncurrent_stage: impl\n'); writeFileSync(join(wd, 'manifest.yaml'), 'id: FDR-260101-stdpre\nstatus: draft\ncurrent_stage: design\n');
      try { finish(tmp, 'FDR-260101-stdpre', { gates: false }); fails.push('finish: worktree가 design인데 본 트리 사본(impl)으로 받음'); } catch (e) { if (!/design 단계다/.test(e.message)) fails.push('finish worktree 단계 거부 사유: ' + e.message); }
      rmSync(join(tmp, '.worktrees', 'FDR-260101-stdpre'), { recursive: true, force: true });
      rmSync(sd, { recursive: true, force: true }); }
    // O56 · O69 — 본 트리: 병합이 쓸 경로와 겹치는 추적 변경 · 미추적은 막고 · 겹치지 않는 것(다른 세션의 새 기록 · 받은 HO request.md 변경)은 막지 않는다
    { const bt = gitPaths(tmp, ['diff', '--name-only', `main...${branchOf(p.fdr)}`]).filter((x) => x && existsSync(join(tmp, x)));
      if (!bt.length) fails.push('O69 시험 준비: 브랜치가 고친 본 트리 추적 파일이 없다');
      else { const fp = join(tmp, bt[0]); const keep0 = readFileSync(fp); writeFileSync(fp, Buffer.concat([keep0, Buffer.from('\n<!-- 본 트리에서 손댐 -->\n')]));
        try { finish(tmp, p.fdr, { gates: false }); fails.push('O69 finish: 병합이 쓸 경로의 추적 변경을 넘김'); } catch (e) { if (!/추적 파일 변경이 이 병합이 쓸 경로와 겹친다/.test(e.message)) fails.push('O69 겹친 추적 변경 거부 사유: ' + e.message); }
        writeFileSync(fp, keep0); }
      mkdirSync(join(tmp, 'src'), { recursive: true }); writeFileSync(join(tmp, 'src', 'spike.ts'), 'untracked same path');
      try { finish(tmp, p.fdr, { gates: false }); fails.push('O56 finish: 병합이 쓸 경로의 미추적 파일을 넘김'); } catch (e) { if (!/겹친다/.test(e.message)) fails.push('O56 겹침 거부 사유: ' + e.message); }
      rmSync(join(tmp, 'src', 'spike.ts')); }
    // O72 — §1에 이름 있는 델타가 있는데 스펙 병합 흔적도 「스펙 영향 없음」도 없으면 finish(shipped로 올리기 전) 거부 · enforce_from 앞 ID면 알림만 · 「스펙 영향 없음: 사유」면 통과(아래 본 finish)
    { const wfp = join(tmp, '.worktrees', p.fdr, FDR_DIR, p.fdr, 'fdr.md'); const keep72 = rd(wfp);
      writeFileSync(wfp, keep72.replace(/^## 1\.[^\n]*$/m, (h) => `${h}\n\n### ADDED Requirement: 새 동작\n#### Scenario: x`)); g('add -A', join(tmp, '.worktrees', p.fdr)); g('commit -q -m delta', join(tmp, '.worktrees', p.fdr));
      try { finish(tmp, p.fdr, { gates: false }); fails.push('O72 finish: §1 델타가 있는데 스펙 병합 없이 shipped'); } catch (e) { if (!/스펙 병합 전에는 finish하지 않는다/.test(e.message)) fails.push('O72 거부 사유: ' + e.message); }
      if (/^status: shipped/m.test(rd(wfp))) fails.push('O72 finish: 거부했는데 기록을 shipped로 올림');
      writeFileSync(wfp, rd(wfp) + '\n- 스펙 영향 없음: 시험 — 동작 바뀜 없음\n'); g('add -A', join(tmp, '.worktrees', p.fdr)); g('commit -q -m no-spec-impact', join(tmp, '.worktrees', p.fdr)); }
    const otherRec = join(tmp, FDR_DIR, 'FDR-260101-othersession'); mkdirSync(otherRec, { recursive: true }); writeFileSync(join(otherRec, 'fdr.md'), '다른 세션이 new-doc으로 막 만든 기록(미커밋)\n');
    // O61 — worktree의 무시 파일(.scratch 작업물)은 finish가 worktree를 지우기 전에 본 트리 .scratch/<ID>-worktree/로 옮긴다 · node_modules 같은 재생성물은 옮기지 않는다
    mkdirSync(join(tmp, '.git', 'info'), { recursive: true }); appendFileSync(join(tmp, '.git', 'info', 'exclude'), '\n.scratch/*\nnode_modules/\n');   // 시험 저장소에 템플릿과 같은 무시 규칙(worktree가 같이 쓴다)
    const w2p = join(tmp, '.worktrees', p.fdr); mkdirSync(join(w2p, '.scratch', '261202-next'), { recursive: true }); writeFileSync(join(w2p, '.scratch', '261202-next', 'step2.patch'), '다음 단계 patch\n');
    mkdirSync(join(w2p, 'node_modules', 'x'), { recursive: true }); writeFileSync(join(w2p, 'node_modules', 'x', 'i.js'), '');
    appendFileSync(join(tmp, '.git', 'info', 'exclude'), 'huge/\n'); mkdirSync(join(w2p, 'huge'), { recursive: true }); writeFileSync(join(w2p, 'huge', 'f.bin'), 'x'.repeat(4096));   // #44 P2 — 상한(1KB로 줄여 시험)을 넘는 무시 항목
    // O69 — 다른 세션 리뷰어가 받은 HO의 request.md(추적)를 고쳐 둠 → 이 병합과 겹치지 않으니 막지 않고 그대로 둔다(커밋에 쓸어 담지 않음)
    const hoRel = 'docs/handoffs/HO-260101-o69/request.md'; const hoAbs = join(tmp, ...hoRel.split('/'));
    mkdirSync(dirname(hoAbs), { recursive: true }); writeFileSync(hoAbs, 'status: sent\n');
    git(tmp, ['add', '--', hoRel]); git(tmp, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'HO 보냄(시험)', '--', hoRel], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true });
    writeFileSync(hoAbs, 'status: taken\n');
    // O65 — ff 직전 다른 세션이 main에 커밋: 늘 나아가면 상한에서 멈추고(worktree · 브랜치 그대로) · 한 번이면 base를 merge로 받고 다시 ff
    let o65n = 0; const advanceMain = () => { o65n++; const rel = `docs/o65-${o65n}.md`; writeFileSync(join(tmp, ...rel.split('/')), `다른 세션 커밋 ${o65n}\n`); git(tmp, ['add', '--', rel]); git(tmp, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', `다른 세션 ${o65n}`, '--', rel], { env: { HARNESS_WORK_FINISH: '1' }, quiet: true }); };
    { // #48 리뷰 P3 — 처음 검사 뒤(rebase · shipped 표시 중) 본 트리에서 병합 경로가 바뀌면 ff 직전 다시 재서 사유로 멈춘다(git 오류 아님) · 되돌리면 다음 시험이 그대로
      const rel = gitPaths(tmp, ['diff', '--name-only', `main...${branchOf(p.fdr)}`])[0]; const abs = join(tmp, ...rel.split('/')); const had = existsSync(abs); const before = had ? readFileSync(abs) : null;
      try { finish(tmp, p.fdr, { gates: false, rescueLimit: 1024, beforeFf: () => { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, '다른 세션이 ff 직전에 고침\n'); } }); fails.push('#48 P3 finish: ff 직전 겹친 본 트리 변경을 다시 재지 않고 끝남'); }
      catch (e) { if (!/다시 잼/.test(e.message)) fails.push('#48 P3 ff 직전 겹침 사유: ' + e.message); }
      if (had) writeFileSync(abs, before); else rmSync(abs, { force: true });
      if (!existsSync(join(tmp, '.worktrees', p.fdr)) || isAncestor(tmp, branchOf(p.fdr), 'main')) fails.push('#48 P3 finish: 겹쳐 멈췄는데 worktree가 없거나 병합됨'); }
    try { finish(tmp, p.fdr, { gates: false, rescueLimit: 1024, beforeFf: () => advanceMain() }); fails.push('O65 finish: main이 늘 나아가는데 상한 없이 끝남'); } catch (e) { if (!/계속 나아간다/.test(e.message)) fails.push('O65 상한 사유: ' + e.message); else if (!/마지막 ff 오류: \S/.test(e.message)) fails.push('#51 P3 상한 오류에 마지막 ff 오류 원문이 없음: ' + e.message); }
    if (o65n !== FF_RETRIES + 1) fails.push(`O65 finish: 재시도 상한 ${FF_RETRIES}(시도 ${FF_RETRIES + 1})에서 멈춰야 하는데 ${o65n}번 시도`);
    if (!existsSync(join(tmp, '.worktrees', p.fdr)) || isAncestor(tmp, branchOf(p.fdr), 'main')) fails.push('O65 finish: 상한에서 멈췄는데 worktree가 없거나 병합됨');
    // gates: true — 재시도 때 검사(lint · 리뷰 하한)를 다시 돈다: 처음 1 + 재시도 1. 검사기는 시험용(이 임시 저장소의 lint · 리뷰 판정은 다른 시험이 본다)
    // #51 리뷰 P3 — 재시도 merge의 충돌: 생성 인덱스뿐이면 base 쪽을 받아 풀고 · 다른 파일이면 abort · 충돌 없으면 그대로
    { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const mr = mkdtempSync(join(tmpdir(), 'mergeregen-'));
      const G = (args, cwd = mr) => git(cwd, args, { quiet: true, env: { HARNESS_WORK_FINISH: '1' } }); const W = (rel, t) => { mkdirSync(dirname(join(mr, rel)), { recursive: true }); writeFileSync(join(mr, rel), t); };
      try {
        G(['init', '-q', '-b', 'main']); G(['config', 'user.name', 't']); G(['config', 'user.email', 't@t']);
        W('docs/specs/index.md', 'base\n'); W('a.txt', 'a\n'); G(['add', '-A']); G(['commit', '-q', '-m', 'init']);
        const side = (br, idx, a) => { G(['checkout', '-q', '-B', br, 'main']); if (idx) W('docs/specs/index.md', idx); if (a) W('a.txt', a); G(['add', '-A']); G(['commit', '-q', '-m', br]); };
        side('b1', 'branch\n'); G(['checkout', '-q', 'main']); W('docs/specs/index.md', 'main\n'); G(['add', '-A']); G(['commit', '-q', '-m', 'm1']); G(['checkout', '-q', 'b1']);
        const r1 = mergeBaseRegen(mr, mr, 'main');
        if (!r1.ok || JSON.stringify(r1.regen) !== '["docs/specs/index.md"]' || !isAncestor(mr, 'main', 'b1') || existsSync(join(mr, '.git', 'MERGE_HEAD')) || readFileSync(join(mr, 'docs/specs/index.md'), 'utf8').trim() !== 'main') fails.push('#51 P3 인덱스만 충돌인데 풀지 못함 ' + JSON.stringify(r1));
        side('b2', 'branch2\n', 'branch-a\n'); G(['checkout', '-q', 'main']); W('a.txt', 'main-a\n'); W('docs/specs/index.md', 'main2\n'); G(['add', '-A']); G(['commit', '-q', '-m', 'm2']); G(['checkout', '-q', 'b2']);
        const head2 = G(['rev-parse', 'HEAD']); const r2 = mergeBaseRegen(mr, mr, 'main');
        if (r2.ok || !r2.conflicts.includes('a.txt') || existsSync(join(mr, '.git', 'MERGE_HEAD')) || G(['rev-parse', 'HEAD']) !== head2) fails.push('#51 P3 다른 파일 충돌인데 abort하지 않음 ' + JSON.stringify(r2));
        G(['checkout', '-q', '-B', 'b3', 'main~1']); W('c.txt', 'c\n'); G(['add', '-A']); G(['commit', '-q', '-m', 'b3']);
        const r3 = mergeBaseRegen(mr, mr, 'main'); if (!r3.ok || r3.regen !== null || !isAncestor(mr, 'main', 'b3')) fails.push('#51 P3 충돌 없는 merge ' + JSON.stringify(r3));
      } catch (e) { fails.push('#51 P3 시험 예외: ' + String(e.message).split('\n')[0]); }
      rmSync(mr, { recursive: true, force: true }); }
    const gateCalls = []; let f2; try { f2 = finish(tmp, p.fdr, { gates: true, rescueLimit: 1024, gateRunner: (k) => gateCalls.push(k), beforeFf: (a) => { if (a === 0) advanceMain(); } }); } catch (e) { fails.push('O56 · O69 · O65 finish: 다른 세션의 미추적 새 기록 · 받은 HO request.md 변경 · main 나아감 때문에 막힘 — ' + e.message); f2 = { merged: 'error', notes: [] }; }
    if (gateCalls.join(',') !== 'first,retry') fails.push('O65 finish: 재시도 때 검사를 다시 돌리지 않음 ' + gateCalls.join(','));
    if (!f2.notes.some((n) => /ff 직전 main가 나아가 merge로 받고/.test(n)) || !existsSync(join(tmp, 'docs', `o65-${o65n}.md`)) || f2.merged !== 'ff') fails.push('O65 finish: main이 한 번 나아갔을 때 merge로 받고 다시 ff하지 않음 ' + JSON.stringify(f2.notes));
    if (!f2.notes.some((n) => /추적 파일 변경 1개.*겹치지 않아 그대로/.test(n))) fails.push('O69 finish: 겹치지 않는 추적 변경을 알리지 않음 ' + JSON.stringify(f2.notes));
    if (rd(hoAbs) !== 'status: taken\n') fails.push('O69 finish: 다른 세션의 HO request.md 변경이 사라지거나 바뀜');
    if (git(tmp, ['log', '--format=%H', '-1', '--', hoRel]) !== git(tmp, ['log', '--format=%H', '--grep=HO 보냄', '-1'])) fails.push('O69 finish: 다른 세션의 HO request.md 변경을 커밋에 쓸어 담음');
    git(tmp, ['checkout', '--', hoRel]);   // 다른 세션 몫을 되돌려 뒤 시험(병합 뒤 깨끗함)에 섞지 않는다
    { const kept = join(tmp, '.scratch', `${p.fdr}-worktree`, '.scratch', '261202-next', 'step2.patch');
      if (!existsSync(kept)) fails.push('O61 finish: worktree의 .scratch 작업물이 사라짐');
      if (existsSync(join(tmp, '.scratch', `${p.fdr}-worktree`, 'node_modules'))) fails.push('O61 finish: node_modules까지 옮김');
      if (!f2.notes.some((n) => /무시 파일 \d+개.*옮겼다/.test(n))) fails.push('O61 finish: 옮긴 것을 알리지 않음 ' + JSON.stringify(f2.notes));
      rmSync(join(tmp, '.scratch', `${p.fdr}-worktree`), { recursive: true, force: true }); }
    // #44 리뷰 P2 — 옮기지 못한(크기 상한) 무시 항목이 있으면 finish는 병합을 끝내되 worktree · 브랜치를 지우지 않고 알린다 → 확인 뒤 gc --apply로 정리
    if (!existsSync(w2p) || !f2.notes.some((n) => /크기 상한을 넘어 옮기지 않은/.test(n)) || !f2.notes.some((n) => /지우지 않고 남겼다/.test(n))) fails.push('#44 P2 finish: 옮기지 못한 무시 항목이 있는데 worktree를 지우거나 알리지 않음 ' + JSON.stringify(f2.notes));
    rmSync(join(w2p, 'huge'), { recursive: true, force: true }); { const gr = gc(tmp, { apply: true, merged: new Set() }); if (existsSync(w2p)) fails.push('#44 P2 gc 정리 결과 ' + JSON.stringify(gr.filter((x) => x.id === p.fdr))); }
    for (const n of ['', '-2']) rmSync(join(tmp, '.scratch', `${p.fdr}-worktree${n}`), { recursive: true, force: true });
    if (!f2.notes.some((n) => /겹치지 않아 그대로/.test(n))) fails.push('O56 finish: 겹치지 않는 미추적을 알리지 않음');
    if (!existsSync(join(otherRec, 'fdr.md'))) fails.push('O56 finish: 다른 세션의 미추적 기록이 사라짐');
    rmSync(otherRec, { recursive: true, force: true });
    if (f2.merged !== 'ff' || !existsSync(join(tmp, 'src', 'spike.ts'))) fails.push(`finish(fdr): ff 병합 (${f2.merged})`);
    if (!/^status: shipped/m.test(rd(join(tmp, FDR_DIR, p.fdr, 'fdr.md')))) fails.push('finish(fdr): 병합된 기록이 shipped가 아니다');
    if (g('status --porcelain')) fails.push('finish(fdr): 병합 뒤 작업 트리가 깨끗하지 않다 — ' + g('status --porcelain'));
    if (LOCAL_INDEXES.some((r) => g(`ls-files -- "${r}"`))) fails.push('finish(fdr): 로컬 생성 인덱스를 커밋했다');
    if (existsSync(join(tmp, '.worktrees', p.fdr))) fails.push('finish: worktree 잔존');
    const w2 = start(tmp, p.fdr); writeFileSync(join(w2.path, 'src', 'b.ts'), 'b'); g('add -A', w2.path); g('commit -q -m b', w2.path);
    writeFileSync(join(tmp, FDR_DIR, p.fdr, 'fdr.md'), rd(join(tmp, FDR_DIR, p.fdr, 'fdr.md')).replace(/^status:.*$/m, 'status: closed')); g('add -A'); g('commit -q -m close');
    const gcr = gc(tmp); if (!gcr.some((x) => x.id === p.fdr && x.action === 'would-remove')) fails.push('gc: 닫힌 기록의 worktree 미검출');
    // #44 리뷰 P2 · P3 — gc --apply: 크기 상한을 넘는 무시 항목이 있으면 그 worktree를 남기고(작은 것 · 비밀 알림은 옮김) · 다음 gc가 같은 ID 사본을 -2로 · 그 뒤 정리
    { appendFileSync(join(tmp, '.git', 'info', 'exclude'), 'big/\n'); mkdirSync(join(w2.path, 'big'), { recursive: true }); writeFileSync(join(w2.path, 'big', 'f.bin'), 'x'.repeat(4096)); mkdirSync(join(w2.path, '.scratch'), { recursive: true }); writeFileSync(join(w2.path, '.scratch', 'note.md'), 'n'); writeFileSync(join(w2.path, '.scratch', '.env'), 'K=1');
      const d1 = join(tmp, '.scratch', `${p.fdr}-worktree`); const d2 = join(tmp, '.scratch', `${p.fdr}-worktree-2`);
      const gk = gc(tmp, { apply: true, merged: new Set(), rescueLimit: 1024 }); const gw = gk.find((x) => x.id === p.fdr) || {};
      if (!existsSync(w2.path) || !/^kept/.test(gw.action || '') || !(gw.notes || []).some((n) => /크기 상한/.test(n))) fails.push('#44 P2 gc: 크기 상한 넘는 무시 항목이 있는데 worktree를 지우거나 알리지 않음 ' + JSON.stringify(gw));
      if (!existsSync(join(d1, '.scratch', 'note.md')) || existsSync(join(d1, 'big'))) fails.push('#44 P3 gc: 상한 밑은 옮기고 넘는 것은 남겨야');
      if (!(gw.notes || []).some((n) => /비밀일 수 있는 파일.*\.env/.test(n))) fails.push('#44 P3 gc: 옮긴 .env를 알리지 않음 ' + JSON.stringify(gw.notes));
      gc(tmp, { apply: true, merged: new Set() });
      if (!existsSync(join(d2, 'big', 'f.bin')) || readFileSync(join(d1, '.scratch', 'note.md'), 'utf8') !== 'n') fails.push('#44 P3 같은 ID 두 번째 옮기기가 앞 사본을 덮거나 -2로 가지 않음');
      rmSync(d1, { recursive: true, force: true }); rmSync(d2, { recursive: true, force: true }); }
    if (existsSync(join(tmp, '.worktrees', p.fdr)) || g('branch --list fdr/*')) fails.push('gc --apply 미정리');
    // #44 리뷰 P2 · P3 — rescueIgnored 직접: 옮기다 실패하면 던지지 않고 failed로 · --discard-ignored는 옮기지 않고 dropped · work.link · 재생성물(bin · vendor)은 빼고 · 조상만
    { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const rr = mkdtempSync(join(tmpdir(), 'rescue-')); const rw = join(rr, 'w'); const rroot = join(rr, 'root'); mkdirSync(rw); mkdirSync(rroot);
      { const ts = mkdtempSync(join(tmpdir(), 'work-ts-')); try { g('init -q', ts); writeFileSync(join(ts, 'old.md'), 'x\n'); g('add -A', ts); g('-c user.name=t -c user.email=t@t commit -q -m a', ts); g('mv old.md new.md', ts);
        const st = treeStatus(ts); if (!st.tracked.includes('old.md') || !st.tracked.includes('new.md')) fails.push('#48 P3 treeStatus: staged 이름 바꾸기의 옛 이름을 못 냄 ' + JSON.stringify(st));
        if (!rootBlockers(ts, ['old.md']).tracked.length) fails.push('#48 P3 rootBlockers: 옛 이름으로 겹치는 staged 이름 바꾸기를 못 잡음'); } catch (e) { fails.push('#48 P3 시험 예외 ' + e.message); } finally { rmSync(ts, { recursive: true, force: true }); } }
      g('init -q', rw); writeFileSync(join(rw, '.gitignore'), 'work/\nbin/\nvendor/\nshared/\ntools/bin/\n'); for (const f of ['work/a/x.txt', 'work/b.txt', 'bin/x.dll', 'tools/bin/run.sh', 'tools/a.txt', 'vendor/y.php', 'shared/z.txt']) { mkdirSync(dirname(join(rw, f)), { recursive: true }); writeFileSync(join(rw, f), f); }
      const ok = rescueIgnored(rroot, rw, 'FDR-1', { link: ['shared'] });
      if (JSON.stringify(ok.moved) !== '["tools/bin","work"]' || ok.failed.length) fails.push('#44 P3 rescueIgnored 고를 것(조상 · 맨 위 bin · vendor · link 빼기 · 중첩 tools/bin은 손 파일이라 옮김): ' + JSON.stringify(ok));
      const dd = rescueIgnored(rroot, rw, 'FDR-1', { discard: true, link: ['shared'] }); if (dd.moved.length || JSON.stringify(dd.dropped) !== '["tools/bin","work"]') fails.push('#44 P3 --discard-ignored: ' + JSON.stringify(dd));
      rmSync(join(rroot, '.scratch'), { recursive: true, force: true }); writeFileSync(join(rroot, '.scratch'), '폴더 자리에 파일 — 옮기기 실패를 일으킨다');
      let bad; try { bad = rescueIgnored(rroot, rw, 'FDR-1'); } catch (e) { fails.push('#44 P2 옮기다 실패하면 던짐: ' + e.message); }
      if (bad && (!bad.failed.length || bad.moved.length || !rescueNotes(bad).some((n) => /옮기다 실패/.test(n)))) fails.push('#44 P2 옮기기 실패를 failed로 돌려주지 않음 ' + JSON.stringify(bad));
      rmSync(rr, { recursive: true, force: true }); }
    // automation BL-261104-harness-gc-branch-only-record — 기록이 브랜치에만 있는 활성 worktree(PR 병합 전)·main에도 브랜치에도 기록이 없는 것·worktree 없는 브랜치를 gc --apply가 지우지 않는다
    { const { create: mk } = await import(pathToFileURL(join(tmp, '.harness', 'scripts', 'new-doc.mjs')).href);
      const b1 = mk(tmp, 'fdr', 'branch-only', '브랜치에만', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m b1');
      const wb = start(tmp, b1.id); const rel = relative(tmp, b1.path).split(sep).join('/');
      g(`rm -rq "${rel}"`); g('commit -q -m "record only on branch"');   // main에는 없고 브랜치에만(start → finish 전과 같은 상태)
      const r1 = gc(tmp, { apply: true, merged: new Set() });
      if (!existsSync(wb.path) || !g(`branch --list "fdr/${b1.id}"`) || r1.some((x) => x.id === b1.id)) fails.push('gc: 기록이 브랜치에만 있는 활성 worktree를 지움 ' + JSON.stringify(r1));
      if (!/\(기록이 브랜치에만\)/.test((list(tmp).find((x) => x.id === b1.id) || {}).status || '')) fails.push('list: 브랜치에만 있는 기록 상태 미표시');
      { const j = JSON.parse(JSON.stringify(jsonOut('list', list(tmp), tmp))); const w = j.worktrees.find((x) => x.id === b1.id);
        if (checkShape(j, 'harnessc.work-list/1').length || !w) fails.push('--json list 형식: ' + checkShape(j, 'harnessc.work-list/1').join(' · '));
        const js = jsonOut('start', { id: 'FDR-1', branch: 'fdr/x', path: join(tmp, '.worktrees', 'FDR-1'), claimed: 'pushed' }, tmp); const jf = jsonOut('finish', { id: 'FDR-1', merged: 'pr' }, tmp);
        const se = [...checkShape(js, 'harnessc.work-start/1'), ...checkShape(jf, 'harnessc.work-finish/1')];
        if (se.length || js.path !== '.worktrees/FDR-1' || jf.note !== null) fails.push('--json start·finish 형식: ' + se.join(' · ')); }
      g(`rm -rq "${rel}"`, wb.path); g('commit -q -m "no record anywhere"', wb.path);
      const r2 = gc(tmp, { apply: true, merged: new Set() });
      if (!existsSync(wb.path) || !r2.some((x) => x.id === b1.id && /^skip\(기록 없음/.test(x.action))) fails.push('gc: 기록이 어디에도 없는 worktree를 건너뛰지 않음 ' + JSON.stringify(r2));
      g(`worktree remove "${wb.path}"`);
      const r3 = gc(tmp, { apply: true, merged: new Set() });
      if (!g(`branch --list "fdr/${b1.id}"`) || !r3.some((x) => x.id === b1.id && /^skip\(main에 기록 없음/.test(x.action))) fails.push('gc: main에 기록 없는 브랜치를 지움 ' + JSON.stringify(r3));
      gc(tmp, { apply: true, merged: new Set([`fdr/${b1.id}`]) }); if (g(`branch --list "fdr/${b1.id}"`)) fails.push('gc: 병합된 PR 브랜치(main에 기록 없음) 미정리'); }
    // 격리 브랜치로 가는 FDR — start --base <브랜치>가 기록 머리에 base:를 적고, finish는 그 브랜치 위로 올려 그 브랜치에 병합한다(main은 그대로). work.base · fdr/* 위에 쌓기는 적지 않는다
    { const { create: mk } = await import(pathToFileURL(join(tmp, '.harness', 'scripts', 'new-doc.mjs')).href);
      const fill = (x) => writeFileSync(join(x.path, 'fdr.md'), rd(join(x.path, 'fdr.md')).replace(/^scope: \[\].*$/m, 'scope: [src/**]').replace(/^- AC-1 … \(출처 [^)]*\)$/m, '- AC-1 목록이 보인다 (출처 REQ-1)'));
      const h1 = mk(tmp, 'fdr', 'hold-one', '격리 브랜치로', { agent: 't', profile: 'lite' }); fill(h1); const h2 = mk(tmp, 'fdr', 'hold-two', '쌓기', { agent: 't', profile: 'lite' }); fill(h2); g('add -A'); g('commit -q -m hold-records');
      g('branch -q hold/z'); const c0 = config(tmp);
      const wh = start(tmp, h1.id, { base: 'origin/hold/z'.replace('origin/', ''), claim: false }); const hr = () => record(wh.path, h1.id);
      if (!(wh.notes || []).some((n) => /base: hold\/z를 적었다/.test(n)) || !/^base: hold\/z {2,}# /m.test(rd(hr().main)) || targetOf(hr(), c0) !== 'hold/z') fails.push('start --base: 기록 머리에 병합 대상을 적지 않음 ' + JSON.stringify(wh.notes));
      // 대상이 아닌 --base(HEAD · 대소문자만 다른 이름 · 없는 이름)는 적지 않는다 · 다른 FDR 위에 쌓으면 그 FDR의 대상을 이어받는다 · 이미 있던 브랜치를 다시 열면 알리기만
      for (const b of ['HEAD', 'main']) { const wx = start(tmp, h2.id, { base: b, claim: false }); if ((wx.notes || []).some((n) => /병합 대상/.test(n)) || targetOf(record(wx.path, h2.id), c0) !== 'main' || g('status --porcelain', wx.path)) fails.push(`start --base ${b}: 병합 대상을 적음`); g(`worktree remove --force "${wx.path}"`); g(`branch -D "fdr/${h2.id}"`); }
      g('add -A', wh.path); g('commit -q -m base', wh.path);
      const ws = start(tmp, h2.id, { base: `fdr/${h1.id}`, claim: false });
      if (!(ws.notes || []).some((n) => /base: hold\/z를 적었다/.test(n)) || targetOf(record(ws.path, h2.id), c0) !== 'hold/z') fails.push('start --base fdr/*: 쌓은 FDR이 부모의 병합 대상을 이어받지 않음 ' + JSON.stringify(ws.notes));
      g(`worktree remove --force "${ws.path}"`); const wr2 = start(tmp, h2.id, { base: 'hold/z', claim: false });
      if (!(wr2.notes || []).some((n) => /이미 있던 브랜치를 다시 열었다/.test(n)) || g('status --porcelain', wr2.path)) fails.push('start --base(이미 있던 브랜치): 알리지 않았거나 기록을 고침 ' + JSON.stringify(wr2.notes));
      // 없는 대상 — finish가 shipped로 올리기 전에 멈춘다
      setRecordBase(record(wr2.path, h2.id).main, 'hodl/z'); g('add -A', wr2.path); g('commit -q -m typo', wr2.path);
      try { finish(tmp, h2.id, { gates: false }); fails.push('finish: 없는 병합 대상을 넘김'); } catch (e) { if (!/병합 대상 hodl\/z가 이 저장소에 없다/.test(e.message) || record(wr2.path, h2.id).status === 'shipped') fails.push('finish 없는 대상 거부: ' + e.message); }
      g(`worktree remove --force "${wr2.path}"`); g(`branch -D "fdr/${h2.id}"`);
      writeFileSync(join(wh.path, 'src', 'hold.ts'), 'h'); g('add -A', wh.path); g('commit -q -m hold', wh.path);
      const m0 = g('rev-parse main');
      try { finish(tmp, h1.id, { gates: false, rescueLimit: 1024 }); fails.push('finish: 본 트리가 main인데 hold/z로 가는 FDR을 ff'); } catch (e) { if (!/본 트리가 hold\/z가 아니다/.test(e.message)) fails.push('finish 대상 브랜치 거부 사유: ' + e.message); }
      g('switch -q hold/z'); let fh; try { fh = finish(tmp, h1.id, { gates: false, rescueLimit: 1024 }); } catch (e) { fails.push('finish(대상 hold/z) 거부: ' + e.message); }
      if (fh && (fh.merged !== 'ff' || !existsSync(join(tmp, 'src', 'hold.ts')) || g('rev-parse main') !== m0 || g(`branch --list "fdr/${h1.id}"`))) fails.push('finish(대상 hold/z): hold/z에 ff되지 않았거나 main이 움직임 ' + JSON.stringify(fh));
      g('switch -q main'); if (existsSync(join(tmp, 'src', 'hold.ts'))) fails.push('finish(대상 hold/z): main에 제품 코드가 닿음');
      // ffMerged — 본 트리(main)에서: 격리 브랜치에 ff로 든 worktree(기록의 shipped · base:가 브랜치에만) · 손으로 main에 병합하고 본 트리에서 shipped로 고친 것(worktree 사본은 옛 상태) 둘 다 끝난 것
      { const mk2 = (slug) => { const x = mk(tmp, 'fdr', slug, slug, { agent: 't', profile: 'lite' }); fill(x); g('add -A'); g(`commit -q -m ${slug}`); return x; };
        const m1 = mk2('ffm-hold'); g('branch -q -f hold/z main'); const w1 = start(tmp, m1.id, { base: 'hold/z', claim: false });
        const r1 = record(w1.path, m1.id); writeFileSync(r1.main, rd(r1.main).replace(/^status: .*$/m, 'status: shipped')); g('add -A', w1.path); g('commit -q -m shipped', w1.path); g(`branch -q -f hold/z "fdr/${m1.id}"`);
        const m2 = mk2('ffm-hand'); const w2x = start(tmp, m2.id, { claim: false }); writeFileSync(join(w2x.path, 'src', 'hand.ts'), 'h'); g('add -A', w2x.path); g('commit -q -m hand', w2x.path);
        const before = ffMerged(tmp, m2.id, c0); g(`merge -q --ff-only "fdr/${m2.id}"`); const r2 = record(tmp, m2.id); writeFileSync(r2.main, rd(r2.main).replace(/^status: .*$/m, 'status: shipped')); g('add -A'); g('commit -q -m hand-shipped');
        if (!ffMerged(tmp, m1.id, c0) || before || !ffMerged(tmp, m2.id, c0)) fails.push('ffMerged: ' + JSON.stringify([ffMerged(tmp, m1.id, c0), before, ffMerged(tmp, m2.id, c0)]));
        for (const [w, x] of [[w1, m1], [w2x, m2]]) { g(`worktree remove --force "${w.path}"`); g(`branch -D "fdr/${x.id}"`); } }
      // setRecordBase — 칸이 있으면 값만(주석 · CRLF 그대로), 없으면 scope: 아래, scope도 없으면 false
      { const sf = join(tmp, '.scratch', 'setbase'); mkdirSync(sf, { recursive: true }); const one = (name, body) => { const p = join(sf, name); writeFileSync(p, body); const r = setRecordBase(p, 'hold/z'); return [r, rd(p)]; };
        const [r1, t1] = one('manifest.yaml', 'id: x\r\nscope: []   # s\r\nbase: null                    # 대상\r\nstages:\r\n  - { base: no }\r\n'); const [r2, t2] = one('fdr.md', '---\nid: x\nscope: [a]\n---\nbase: body\n'); const [r3] = one('a/../none.md', '# 머리말 없음\n');
        if (!r1 || t1 !== 'id: x\r\nscope: []   # s\r\nbase: hold/z                    # 대상\r\nstages:\r\n  - { base: no }\r\n' || !r2 || !/^---\nid: x\nbase: hold\/z {3}# [^\n]*\nscope: \[a\]\n---\nbase: body\n$/.test(t2) || r3) fails.push('setRecordBase: ' + JSON.stringify([r1, t1, r2, t2, r3])); } }
    // REP local-generated-index 전환기 — 인덱스를 추적하던 때 연 브랜치(인덱스만 고친 커밋 + 코드와 같이 고친 커밋)를, main이 추적 해제한 뒤 finish하면 스스로 풀고 ff
    { const { create: mk } = await import(pathToFileURL(join(tmp, '.harness', 'scripts', 'new-doc.mjs')).href);
      const t1 = mk(tmp, 'fdr', 'transition', '전환기', { agent: 't', profile: 'lite' });
      for (const d of ['queue', 'specs']) mkdirSync(join(tmp, 'docs', d), { recursive: true });   // build-index는 폴더가 있을 때만 쓴다
      const bix = () => execSync(`"${process.execPath}" "${join(tmp, '.harness', 'scripts', 'build-index.mjs')}"`, { cwd: tmp, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
      const dated = (p, d) => writeFileSync(p, rd(p).replace('build-index.mjs · 손으로', `build-index.mjs · ${d} · 손으로`));   // 옛 build-index의 머리 줄
      const SPI = join(tmp, TRACKED_INDEXES[0]);
      bix(); dated(SPI, '2026-01-01');
      g('add -A'); g(`add -f -- ${LOCAL_INDEXES.join(' ')}`); g('commit -q -m "옛 방식: 인덱스 추적 · 날짜 머리 줄"');
      const wt1 = start(tmp, t1.id);
      mkdirSync(join(wt1.path, 'docs', 'specs', 'cap2'), { recursive: true }); writeFileSync(join(wt1.path, 'docs', 'specs', 'cap2', 'spec.md'), '# cap2\n### Requirement: y\n');   // 브랜치가 스펙을 더했다 — rebase 뒤 base 쪽을 택한 추적 인덱스는 다시 만들어야 맞다
      execSync(`"${process.execPath}" "${join(tmp, '.harness', 'scripts', 'build-index.mjs')}" --root "${wt1.path}"`, { stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
      dated(join(wt1.path, TRACKED_INDEXES[0]), '2026-01-05'); g('add -A', wt1.path);   // 브랜치 쪽 옛 build-index가 다른 날 다시 씀
      g('commit -qam "옛 build-index가 머리 줄 날짜를 바꿈"', wt1.path);
      writeFileSync(join(wt1.path, LOCAL_INDEXES[0]), rd(join(wt1.path, LOCAL_INDEXES[0])) + '브랜치 1\n'); g('commit -qam "인덱스만"', wt1.path);
      writeFileSync(join(wt1.path, LOCAL_INDEXES[1]), rd(join(wt1.path, LOCAL_INDEXES[1])) + '브랜치 2\n'); writeFileSync(join(wt1.path, 'src', 't.ts'), 't'); g('add -A', wt1.path); g('commit -q -m "코드 + 인덱스"', wt1.path);
      writeFileSync(join(wt1.path, LOCAL_INDEXES[0]), rd(join(wt1.path, LOCAL_INDEXES[0])) + '세션 카드가 다시 씀\n');   // 미커밋 — finish가 버려야
      bix(); g(`rm -q --cached -- ${LOCAL_INDEXES.join(' ')}`); g('add -A'); g('commit -q -m "이행: 로컬 인덱스 추적 해제 · 머리 줄 날짜 제거"');
      let ft; try { ft = finish(tmp, t1.id, { gates: false }); } catch (e) { fails.push('전환기 finish 거부: ' + e.message); }
      if (ft && (ft.merged !== 'ff' || !existsSync(join(tmp, 'src', 't.ts')))) fails.push('전환기: ff 병합·코드 반입 ' + JSON.stringify(ft));
      if (LOCAL_INDEXES.some((r) => g(`ls-files -- "${r}"`))) fails.push('전환기: 병합 뒤 main이 로컬 인덱스를 다시 추적');
      if (g('status --porcelain')) fails.push('전환기: 병합 뒤 작업 트리 ' + g('status --porcelain'));
      if (!/^status: shipped/m.test(rd(join(t1.path, 'fdr.md')))) fails.push('전환기: 기록이 shipped가 아니다');
      if (/\d{4}-\d{2}-\d{2}/.test(rd(SPI).split('\n')[0])) fails.push('전환기: 병합 뒤 specs/index.md 머리 줄에 날짜');
      try { execSync(`"${process.execPath}" "${join(tmp, '.harness', 'scripts', 'build-index.mjs')}" --check`, { cwd: tmp, stdio: 'ignore' }); } catch { fails.push('전환기: 병합 뒤 추적 인덱스가 낡았다(다시 만들지 않음)'); }   // shell-ok: self-test 임시 저장소 · 고정 값
      // 다른 파일 충돌은 예전처럼 멈춘다(rebase 되돌림)
      const t2 = mk(tmp, 'fdr', 'conflict', '충돌', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m t2');
      const wt2 = start(tmp, t2.id); writeFileSync(join(wt2.path, 'src', 't.ts'), 'branch'); g('commit -qam b', wt2.path);
      writeFileSync(join(tmp, 'src', 't.ts'), 'main'); g('commit -qam m');
      try { finish(tmp, t2.id, { gates: false }); fails.push('전환기: 코드 충돌을 넘김'); } catch (e) { if (!/rebase 충돌/.test(e.message)) fails.push('코드 충돌 거부 사유: ' + e.message); }
      if (['rebase-merge', 'rebase-apply'].some((d) => existsSync(resolve(wt2.path, g(`rev-parse --git-path ${d}`, wt2.path))))) fails.push('전환기: 멈춘 뒤 rebase가 진행 중으로 남음');
      g(`worktree remove --force "${wt2.path}"`); g(`branch -D "fdr/${t2.id}"`);
      // O50 — main을 merge로 받은 브랜치: rebase하지 않는다(병합 커밋 · 커밋 해시 그대로) · main이 더 나아가도 merge로 받는다
      const t3 = mk(tmp, 'fdr', 'merged-in', '병합으로 받음', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m t3');
      const wt3 = start(tmp, t3.id); writeFileSync(join(wt3.path, 'src', 'm1.ts'), 'b1'); g('add -A', wt3.path); g('commit -q -m "브랜치 1"', wt3.path);
      const b1 = g('rev-parse HEAD', wt3.path);
      writeFileSync(join(tmp, 'src', 'main1.ts'), 'm1'); g('add -A'); g('commit -q -m "main 1"');
      g('merge -q --no-edit main', wt3.path); const mg = g('rev-parse HEAD', wt3.path);
      let f5; try { f5 = finish(tmp, t3.id, { gates: false }); } catch (e) { fails.push('O50 main을 품은 브랜치 finish 거부: ' + e.message); }
      if (f5 && (f5.merged !== 'ff' || !isAncestor(tmp, mg, 'main') || !/rebase 건너뜀/.test(f5.notes.join(' ')))) fails.push('O50 이미 품음 — ff · 병합 커밋 그대로 · 알림 ' + JSON.stringify(f5 && f5.notes));
      const t4 = mk(tmp, 'fdr', 'merged-behind', '병합 뒤 main 전진', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m t4');
      const wt4 = start(tmp, t4.id); writeFileSync(join(wt4.path, 'src', 'm4.ts'), 'b'); g('add -A', wt4.path); g('commit -q -m "브랜치 4"', wt4.path); const b4 = g('rev-parse HEAD', wt4.path);
      writeFileSync(join(tmp, 'src', 'main2.ts'), 'm2'); g('add -A'); g('commit -q -m "main 2"'); g('merge -q --no-edit main', wt4.path); const mg4 = g('rev-parse HEAD', wt4.path);
      writeFileSync(join(tmp, 'src', 'main3.ts'), 'm3'); g('add -A'); g('commit -q -m "main 3 — 병합 뒤 전진"');
      let f6; try { f6 = finish(tmp, t4.id, { gates: false }); } catch (e) { fails.push('O50 병합 커밋 + main 전진 finish 거부: ' + e.message); }
      if (f6 && (f6.merged !== 'ff' || !isAncestor(tmp, b4, 'main') || !isAncestor(tmp, mg4, 'main') || !/merge로 받음/.test(f6.notes.join(' ')) || !existsSync(join(tmp, 'src', 'main3.ts')))) fails.push('O50 merge로 받음 — 브랜치 커밋 해시 그대로 · ff ' + JSON.stringify(f6 && f6.notes));
      if (!b1) fails.push('O50 시험 준비'); }
    // PR 모드 — 원격(bare)에 push · PR 본문(기록에서) · 병합된 PR은 gc가 정리 · 보호 규칙(dry)
    const bare = join(tmp, '..', '.work-selftest-remote.git'); rmSync(bare, { recursive: true, force: true }); execSync(`git init -q --bare "${bare}"`, { stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
    g(`remote add origin "${bare}"`); g('push -q -u origin main');
    writeFileSync(join(tmp, 'harness.yaml'), 'tier: M\nwork:   # 머리 줄 주석\n  dir: .worktrees\n  base: main\n  merge: pr\n'); g('commit -qam pr-mode');
    const { create } = await import(pathToFileURL(join(tmp, '.harness', 'scripts', 'new-doc.mjs')).href);
    const f3 = create(tmp, 'fdr', 'pr-one', 'PR 하나', { agent: 't', profile: 'lite' });
    writeFileSync(join(f3.path, 'fdr.md'), rd(join(f3.path, 'fdr.md')).replace(/^scope: \[\].*$/m, 'scope: [src/**]').replace(/^- AC-1 … \(출처 [^)]*\)$/m, '- AC-1 목록이 보인다 (출처 REQ-1)')); g('add -A'); g('commit -q -m f3');
    const w3 = start(tmp, f3.id); writeFileSync(join(w3.path, 'src', 'c.ts'), 'c');
    const wf = join(w3.path, relative(tmp, f3.path), 'fdr.md'); writeFileSync(wf, rd(wf).replace(/(\| AC \| 계층 \| 실행 명령 \| RUN\/결과 원문 \| 판정 \|\n\|---\|---\|---\|---\|---\|\n)/, '$1| AC-1 | unit | `t` | `ok` | 통과 |\n'));   // 시험 결과는 브랜치에만
    g('add -A', w3.path); g('commit -q -m c', w3.path);
    // O58 — 실제 pre-push(check-push.mjs)를 켠다. 브랜치를 한 번 올린 뒤 main이 나아가면 finish의 rebase 재push는 fast-forward가 아니다 — work.mjs의 HARNESS_WORK_FINISH 표지로만 통과해야 한다
    const hk = join(tmp, '..', '.work-selftest-hooks'); rmSync(hk, { recursive: true, force: true }); mkdirSync(hk, { recursive: true });
    writeFileSync(join(hk, 'pre-push'), `#!/bin/sh\nexec "${process.execPath.replace(/\\/g, '/')}" "${join(dirname(fileURLToPath(import.meta.url)), 'check-push.mjs').replace(/\\/g, '/')}"\n`);
    g(`config core.hooksPath "${hk.replace(/\\/g, '/')}"`); g(`push -q origin ${branchOf(f3.id)}`, w3.path);
    writeFileSync(join(tmp, 'docs', 'main-moved.md'), 'main이 나아감\n'); g('add docs/main-moved.md'); g('commit -q -m main-moved -- docs/main-moved.md');
    const before3 = execSync(`git --git-dir="${bare}" rev-parse "fdr/${f3.id}"`, { encoding: 'utf8' }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
    // O56 — PR 모드는 본 트리를 쓰지 않는다: 본 트리가 더러워도(추적 변경 · 미추적) 막지 않는다
    const hyp = join(tmp, 'harness.yaml'); const hyKeep = rd(hyp); writeFileSync(hyp, hyKeep + '# 다른 세션이 손댐\n'); writeFileSync(join(tmp, 'other-untracked.md'), 'x');
    let f4; try { f4 = finish(tmp, f3.id, { gates: false, gh: false }); } catch (e) { fails.push('finish(pr) 실패(O56 본 트리 · O58 pre-push 재push) — ' + String(e.stderr || e.message).split('\n')[0]); f4 = { merged: 'error' }; }
    { const after3 = execSync(`git --git-dir="${bare}" rev-parse "fdr/${f3.id}"`, { encoding: 'utf8' }).trim(); const ffable = execSync(`git --git-dir="${bare}" merge-base --is-ancestor ${before3} ${after3} && echo ff || echo nonff`, { encoding: 'utf8' }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
      if (f4.merged === 'pr' && ffable !== 'nonff') fails.push('O58 시험 무효: finish 재push가 fast-forward였다(표지 예외를 시험하지 못함)'); }
    g('config --unset core.hooksPath'); rmSync(hk, { recursive: true, force: true });
    writeFileSync(hyp, hyKeep); rmSync(join(tmp, 'other-untracked.md'));
    if (f4.merged !== 'pr' || !execSync(`git --git-dir="${bare}" branch --list "fdr/${f3.id}"`, { encoding: 'utf8' }).trim()) fails.push(`finish(pr): 원격 push (${f4.merged})`);   // shell-ok: self-test 임시 저장소 · 고정 값
    const body = rd(join(tmp, '.git', `PR_BODY_${f3.id}.md`)); if (!/AC-1 목록이 보인다/.test(body) || !/scope: `src\/\*\*`/.test(body) || !/미기입/.test(body) || !/\| AC-1 \| unit \|/.test(body)) fails.push('PR 본문(브랜치의 시험 행 포함):\n' + body);
    if (!existsSync(join(tmp, '.worktrees', f3.id))) fails.push('finish(pr): worktree는 병합 전까지 남아야');
    if (!/status: shipped/.test(execSync(`git --git-dir="${bare}" show "fdr/${f3.id}:${relative(tmp, f3.path).split(sep).join('/')}/fdr.md"`, { encoding: 'utf8' }))) fails.push('finish(pr): push된 브랜치의 기록이 shipped가 아니다');   // shell-ok: self-test 임시 저장소 · 고정 값
    if (/^status: shipped/m.test(rd(join(f3.path, 'fdr.md')))) fails.push('finish(pr): 병합 전인데 main 기록이 shipped');
    if (gc(tmp, { merged: new Set() }).some((x) => x.id === f3.id)) fails.push('gc: 병합 전 PR 브랜치를 지우려 함');
    gc(tmp, { apply: true, merged: new Set([`fdr/${f3.id}`]) }); if (existsSync(join(tmp, '.worktrees', f3.id)) || g(`branch --list "fdr/${f3.id}"`)) fails.push('gc: 병합된 PR 미정리');
    const pr = protect(tmp, { dryRun: true }); if (pr.rule.required_pull_request_reviews.required_approving_review_count !== 1 || pr.rule.required_status_checks.contexts[0] !== 'harness') fails.push('protect(M) 규칙');
    // 착수 = 원격 점유 (ADR-261119-start-remote-claim) — origin이 있으면 start가 브랜치를 올리고, 이미 있으면 멈춘다
    const onBare = (b) => execSync(`git --git-dir="${bare}" branch --list "${b}"`, { encoding: 'utf8' }).trim().length > 0;   // shell-ok: self-test 임시 저장소 · 고정 값
    if (w3.claimed !== 'pushed') fails.push(`claim: start가 origin에 올리지 않음 (${w3.claimed})`);
    // PR 모드 — 격리 브랜치로 가는 FDR의 PR base는 그 브랜치다(초안 · 본 PR 둘 다 · 본 트리는 main 그대로)
    { const fp = create(tmp, 'fdr', 'pr-hold', 'PR 격리', { agent: 't', profile: 'lite' });
      writeFileSync(join(fp.path, 'fdr.md'), rd(join(fp.path, 'fdr.md')).replace(/^scope: \[\].*$/m, 'scope: [src/**]').replace(/^- AC-1 … \(출처 [^)]*\)$/m, '- AC-1 목록이 보인다 (출처 REQ-1)')); g('add -A'); g('commit -q -m fp'); g('branch -q hold/p'); g('push -q origin main hold/p');
      const wp = start(tmp, fp.id, { base: 'origin/hold/p' }); writeFileSync(join(wp.path, 'src', 'p.ts'), 'p'); g('add -A', wp.path); g('commit -q -m p', wp.path);
      let d1, d2; try { d1 = finish(tmp, fp.id, { gates: false, gh: false, draft: true }); d2 = finish(tmp, fp.id, { gates: false, gh: false }); } catch (e) { fails.push('finish(pr · 대상 hold/p) 거부: ' + String(e.stderr || e.message).split('\n')[0]); }
      const to = `fdr/${fp.id} → hold/p`; if (d1 && d2 && (!String(d1.note).includes(to) || !String(d2.note).includes(to) || d2.merged !== 'pr')) fails.push('finish(pr): PR base가 기록의 병합 대상이 아님 ' + JSON.stringify([d1.note, d2.note]));
      g(`worktree remove --force "${wp.path}"`); }
    const f5 = create(tmp, 'fdr', 'claim-two', '점유 둘', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m f5'); g('push -q origin main');
    const other = join(tmp, '..', '.work-selftest-other'); rmSync(other, { recursive: true, force: true });   // 다른 PC
    execSync(`git clone -q "${bare}" "${other}"`, { stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
    const go = (c2) => execSync(`git -c user.name=o -c user.email=o@o ${c2}`, { cwd: other, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();   // shell-ok: self-test 임시 저장소 · 고정 값
    go(`checkout -q -b "fdr/${f5.id}"`); writeFileSync(join(other, 'other.txt'), '1'); go('add -A'); go('commit -q -m other-1'); go(`push -q -u origin "fdr/${f5.id}"`);
    try { start(tmp, f5.id); fails.push('claim: 다른 곳이 이미 올린 브랜치인데 시작함'); } catch (e) { if (!/이미 다른 곳에서 착수/.test(e.message)) fails.push('claim 거부 사유: ' + e.message); }
    if (existsSync(join(tmp, '.worktrees', f5.id)) || g(`branch --list "fdr/${f5.id}"`)) fails.push('claim: 거부했는데 worktree·브랜치가 남음');
    const w5 = start(tmp, f5.id, { takeover: true });
    if (w5.claimed !== 'remote' || g('rev-parse HEAD', w5.path) !== go('rev-parse HEAD') || !existsSync(join(w5.path, 'other.txt'))) fails.push('takeover: origin 브랜치를 그대로 받지 않음');
    writeFileSync(join(w5.path, 'mine.txt'), '1'); g('add -A', w5.path); g('commit -q -m mine-1', w5.path);   // 올리지 않은 로컬 커밋
    g(`worktree remove --force "${w5.path}"`);
    const w5b = start(tmp, f5.id); if (w5b.claimed !== 'remote') fails.push('claim: 내 브랜치(원격의 뒤를 이은 것)를 다시 열지 못함'); g(`worktree remove --force "${w5b.path}"`);
    writeFileSync(join(other, 'other.txt'), '2'); go('commit -q -am other-2'); go('push -q');   // 그 사이 다른 곳이 더 올림 → 갈라짐
    try { start(tmp, f5.id); fails.push('claim: 갈라진 브랜치를 엶'); } catch (e) { if (!/갈라져 있다/.test(e.message)) fails.push('갈라짐 거부 사유: ' + e.message); }
    if (existsSync(join(tmp, '.worktrees', f5.id))) fails.push('claim: 갈라짐 거부 뒤 worktree가 남음');
    g(`branch -D "fdr/${f5.id}"`);
    const f6 = create(tmp, 'fdr', 'claim-off', '점유 끔', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m f6');
    const w6 = start(tmp, f6.id, { claim: false }); if (w6.claimed !== 'none' || onBare(`fdr/${f6.id}`)) fails.push('--no-claim: 원격에 올림');
    g(`worktree remove --force "${w6.path}"`); g(`branch -D "fdr/${f6.id}"`);
    const r7 = create(tmp, 'rfc', 'claim-rfc', '점유 지움', { agent: 't' }); g('add -A'); g('commit -q -m r7');
    const w7 = openWorktree(tmp, r7.id, config(tmp)); if (w7.claimed !== 'pushed' || !onBare(`rfc/${r7.id}`)) fails.push('claim(rfc): 원격에 올리지 않음');
    finish(tmp, r7.id, { gates: false }); if (onBare(`rfc/${r7.id}`)) fails.push('finish(기록만 반입): 원격 점유 브랜치가 남음');
    g('remote set-url origin "' + join(tmp, '..', '.work-selftest-nowhere.git') + '"');   // 닿지 못하는 원격 — 모르는 채 시작하지 않는다
    const f8 = create(tmp, 'fdr', 'claim-down', '원격 끊김', { agent: 't', profile: 'lite' }); g('add -A'); g('commit -q -m f8');
    try { start(tmp, f8.id); fails.push('claim: 원격에 닿지 못했는데 시작함'); } catch (e) { if (!/origin에 닿지 못해/.test(e.message)) fails.push('원격 끊김 거부 사유: ' + e.message); }
    const w8 = start(tmp, f8.id, { claim: false }); if (w8.claimed !== 'none') fails.push('--no-claim(원격 끊김)'); g(`worktree remove --force "${w8.path}"`); g(`branch -D "fdr/${f8.id}"`);
    rmSync(other, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  } catch (e) { fails.push('예외: ' + e.message); }
  try { for (const w of (g('worktree list --porcelain').match(/^worktree (.+)$/gm) || []).slice(1)) g(`worktree remove --force "${w.slice(9)}"`); } catch { /* */ }
  rmSync(tmp, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (--json list·start·finish · start·병합 대상(--base → 기록 머리 base: → finish)·링크·도구 ignore·promote squash·finish rfc 기록만·세션 로그 보고·config 해석(CRLF·빈 줄·블록 목록)·ff 리뷰 하한 6(⑧ 포함·스스로 등재한 루트 파일 2)·finish fdr ff·worktree 무시 파일 보존(O61)·본 트리 O56(추적 변경 거부 · 병합 경로 겹침 거부 · 남의 미추적 새 기록 통과 · PR은 본 트리 안 봄)·gc · PR 모드: push·본문·병합 PR 정리·protect · 원격 점유: start push·이미 착수 거부·takeover·갈라짐 거부·--no-claim·기록만 반입 뒤 원격 삭제·원격 끊김 거부)');
  process.exit(fails.length ? 1 : 0);
}

const [cmd, a, b, c] = process.argv.slice(2);
const opt = (f) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : undefined);
const JSON_OUT = process.argv.includes('--json'); // 기계 출력(jsonOut) — list · start · finish
try {
  if (cmd === 'start' && JSON_OUT) { const r = start(DEFAULT_ROOT, a, { base: opt('--base'), claim: !process.argv.includes('--no-claim'), takeover: process.argv.includes('--takeover') }); console.log(JSON.stringify(jsonOut('start', r, DEFAULT_ROOT))); }
  else if (cmd === 'start') { const r = start(DEFAULT_ROOT, a, { base: opt('--base'), claim: !process.argv.includes('--no-claim'), takeover: process.argv.includes('--takeover') }); for (const x of r.notes || []) console.log(x); console.log(`${r.id} → ${r.branch} @ ${relative(DEFAULT_ROOT, r.path)}  (cd 해서 작업 · 끝나면 work.mjs finish ${r.id})${r.claimed === 'pushed' ? ' · origin에 브랜치를 올려 점유했다 — 커밋할 때마다 push' : r.claimed === 'remote' ? ' · origin 브랜치를 이어 연다' : ''}`); }
  else if (cmd === 'finish' && JSON_OUT) { const r = finish(DEFAULT_ROOT, a, { draft: process.argv.includes('--draft'), discardIgnored: process.argv.includes('--discard-ignored') }); console.log(JSON.stringify(jsonOut('finish', r, DEFAULT_ROOT))); }
  else if (cmd === 'finish') { const r = finish(DEFAULT_ROOT, a, { draft: process.argv.includes('--draft'), discardIgnored: process.argv.includes('--discard-ignored') }); console.log(`${r.id}: ${r.merged}${r.note ? ' — ' + r.note : ''} · worktree·브랜치 ${r.merged === 'pr' ? '유지' : '제거'}`); for (const x of r.notes || []) console.log(x); }
  else if (cmd === 'promote') { const r = await promote(DEFAULT_ROOT, a, b, c, { agent: withOwner(opt('--agent') || process.env.HARNESS_AGENT || '(모델 미확인)', ownerOf(DEFAULT_ROOT, opt('--owner'))) }); console.log(`${r.from} → ${r.fdr} (${r.branch} @ ${relative(DEFAULT_ROOT, r.path)}) — spike 커밋 1개로 재기반. 스펙 델타·테스트를 붙여 finish`); }
  else if (cmd === 'list' && JSON_OUT) console.log(JSON.stringify(jsonOut('list', list(DEFAULT_ROOT), DEFAULT_ROOT)));
  else if (cmd === 'list') { const l = list(DEFAULT_ROOT); console.log(l.length ? l.map((w) => `${w.id}  ${w.status}${w.dirty ? '  (미커밋)' : ''}${w.closed ? '  ← 닫힘: gc 대상' : ''}`).join('\n') : '열린 worktree 없음'); }
  else if (cmd === 'protect') { const n = process.argv.includes('--reviews') ? Number(opt('--reviews')) : undefined; const r = protect(DEFAULT_ROOT, { reviews: n, dryRun: process.argv.includes('--dry-run') }); console.log(`${r.applied ? '보호 적용' : '[dry-run] 보호 규칙'} ${r.base}: 필수 검사 harness · 필수 승인 ${r.rule.required_pull_request_reviews ? r.rule.required_pull_request_reviews.required_approving_review_count : 0} · 직접 push·force-push·삭제 금지`); }
  else if (cmd === 'pr-body') { console.log(prBody(DEFAULT_ROOT, a)); }
  else if (cmd === 'gc') { const r = gc(DEFAULT_ROOT, { apply: process.argv.includes('--apply') }); console.log(r.length ? r.map((x) => `${x.id}  ${x.status}  ${x.action}`).join('\n') : '정리할 것 없음'); }
  else { console.error('사용: node .harness/scripts/work.mjs start <ID> [--base <ref>] [--takeover] [--no-claim] | finish <ID> | promote <RFC-ID> <slug> "<제목>" | protect [--reviews N] [--dry-run] | pr-body <ID> | list | gc [--apply]'); process.exit(2); }
} catch (e) { console.error(e.message); process.exit(1); }
