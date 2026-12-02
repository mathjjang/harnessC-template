#!/usr/bin/env node
// check-push.mjs — pre-push 하한(O58 · AGENTS.md 「force-push · 히스토리 재작성 금지」). 명령 글자가 아니라 **실제 ref 이동**으로 판정한다 —
// 셸 판정(guard-scratch · hook-adapter)이 못 보는 꼴(스크립트 안 · 변수 · 별칭 · 다른 도구)도 여기서 막힌다.
//   거부: 원격 ref를 fast-forward가 아닌 커밋으로 옮기는 push(--force · +refspec · --mirror · --force-with-lease 모두 결과가 같다)
//         · 보호 브랜치(main · master · develop · trunk · release/* · harness.yaml work.base) 삭제
//   예외: work.mjs finish가 자기 기록 브랜치(<type>/<ID>)를 rebase 뒤 다시 올리는 push — HARNESS_WORK_FINISH=1이고 보호 브랜치가 아닐 때만
//   원격 커밋이 로컬에 없으면(fetch 안 함) fast-forward인지 알 수 없다 — 거부한다(강제가 아니면 서버도 어차피 거절하는 push다)
// 활성화: git config core.hooksPath .harness/scripts/git-hooks (pre-commit과 같이). 우회 플래그 없음 — --no-verify는 셸 판정이 거부한다.
// 자기 검사: node .harness/scripts/check-push.mjs --self-test
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitTry } from './lib/run.mjs';
import { parseWork } from './check-branch-record.mjs';

const ZERO = /^0+$/;
const RECORD = /^refs\/heads\/[a-z]+\/[A-Z]+-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*$/;   // work.mjs 기록 브랜치 <type>/<ID>
/** 보호 브랜치 판정 — 기본 이름 + harness.yaml work.base */
export function protectedOf(root) {
  let base = 'main'; try { const hy = join(root, 'harness.yaml'); if (existsSync(hy)) base = parseWork(readFileSync(hy, 'utf8')).values?.base || 'main'; } catch { /* 기본 main */ }
  return (ref) => { const r = String(ref); if (/^refs\/tags\/v\d/.test(r)) return true; if (r.startsWith('refs/tags/')) return false; const n = r.replace(/^refs\/heads\//, ''); return n === base || /^(main|master|develop|trunk|release\/.+)$/.test(n); };   // 보호 태그 refs/tags/v*(#37 P2)
}
/** pre-push 표준 입력 줄(<로컬 ref> <로컬 sha> <원격 ref> <원격 sha>) → 거부 사유 목록 */
export function judgeUpdates(root, lines, env = process.env) {
  const isProtected = protectedOf(root); const out = [];
  for (const line of lines) {
    const [, lsha, rref, rsha] = String(line).trim().split(/\s+/); if (!rref) continue;
    if (ZERO.test(lsha || '')) { if (isProtected(rref)) out.push(`보호 ref를 지운다: ${rref}`); continue; }
    if (!rsha || ZERO.test(rsha)) continue;   // 새 브랜치 · 새 태그
    if (rref.startsWith('refs/tags/')) { if (rsha !== lsha) out.push(`이미 있는 태그를 옮긴다: ${rref} ${rsha.slice(0, 7)} → ${lsha.slice(0, 7)} — 태그는 다시 쓰지 않는다`); continue; }   // 태그 덮기(#37 P2)
    if (gitTry(root, ['merge-base', '--is-ancestor', rsha, lsha], { quiet: true }).ok) continue;   // fast-forward
    if (env.HARNESS_WORK_FINISH === '1' && RECORD.test(rref) && !isProtected(rref)) continue;     // work.mjs finish — 자기 기록 브랜치 재push
    const known = gitTry(root, ['cat-file', '-e', `${rsha}^{commit}`], { quiet: true }).ok;
    out.push(known ? `fast-forward가 아닌 push — 원격 히스토리를 덮는다: ${rref} ${rsha.slice(0, 7)} → ${lsha.slice(0, 7)}` : `원격 ${rref}(${rsha.slice(0, 7)})가 로컬에 없다 — fast-forward인지 알 수 없다. fetch 뒤 merge로 받고 다시 push`);
  }
  return out;
}

const isMain = process.argv[1] && /(^|[\\/])check-push\.mjs$/i.test(process.argv[1]);
if (isMain && !process.argv.includes('--self-test')) {
  let input = ''; try { input = readFileSync(0, 'utf8'); } catch { /* 입력 없음 */ }
  let root = process.cwd(); try { root = git(process.cwd(), ['rev-parse', '--show-toplevel'], { quiet: true }); } catch { /* git 밖 */ }
  const bad = judgeUpdates(root, input.split('\n'));
  if (bad.length) { for (const b of bad) console.error(`[pre-push] ${b}`); console.error('[pre-push] 원격 히스토리를 덮거나 보호 브랜치를 지우는 push는 하지 않는다(AGENTS.md · O58) — base는 merge로 받고 일반 push. 꼭 필요하면 사람이 직접'); process.exit(1); }
  process.exit(0);
}

if (isMain && process.argv.includes('--self-test')) {
  const { execFileSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용(임시 저장소 · 고정 값)
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { fileURLToPath } = await import('node:url');
  const fails = []; const t = mkdtempSync(join(tmpdir(), 'check-push-'));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(t, 'g.cfg'), GIT_CONFIG_NOSYSTEM: '1', HARNESS_WORK_FINISH: '' }; writeFileSync(join(t, 'g.cfg'), '');
  const g = (cwd, args, extra = {}) => String(execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...extra } })).trim();
  try {
    const bare = join(t, 'remote.git'); const a = join(t, 'a'); g(t, ['init', '-q', '--bare', '-b', 'main', bare]); g(t, ['clone', '-q', bare, a]);
    writeFileSync(join(a, 'harness.yaml'), 'work:\n  base: trunk2\n'); writeFileSync(join(a, 'f'), '1'); g(a, ['add', '-A']); g(a, ['commit', '-q', '-m', 'c1']); g(a, ['push', '-q', 'origin', 'HEAD:main']);
    const c1 = g(a, ['rev-parse', 'HEAD']); writeFileSync(join(a, 'f'), '2'); g(a, ['commit', '-q', '-am', 'c2']); const c2 = g(a, ['rev-parse', 'HEAD']);
    g(a, ['reset', '-q', '--hard', c1]); writeFileSync(join(a, 'f'), '2x'); g(a, ['commit', '-q', '-am', 'c2x']); const c2x = g(a, ['rev-parse', 'HEAD']);
    const Z = '0'.repeat(40); const L = (l, r, rr) => `refs/heads/x ${l} ${rr} ${r}`;
    const cases = [
      ['fast-forward', [L(c2, c1, 'refs/heads/main')], {}, 0], ['새 브랜치', [L(c2, Z, 'refs/heads/feature')], {}, 0],
      ['덮기(main)', [L(c2x, c2, 'refs/heads/main')], {}, 1], ['덮기(일반 브랜치)', [L(c2x, c2, 'refs/heads/feature')], {}, 1],
      ['보호 브랜치 삭제', [`(delete) ${Z} refs/heads/main ${c1}`], {}, 1], ['work.base 삭제(trunk2)', [`(delete) ${Z} refs/heads/trunk2 ${c1}`], {}, 1], ['release/* 삭제', [`(delete) ${Z} refs/heads/release/1.0 ${c1}`], {}, 1],
      ['일반 브랜치 삭제', [`(delete) ${Z} refs/heads/feature ${c1}`], {}, 0],
      ['work.mjs finish 기록 브랜치 재push', [L(c2x, c2, 'refs/heads/fdr/FDR-261201-x')], { HARNESS_WORK_FINISH: '1' }, 0],
      ['finish 표지라도 보호 브랜치 덮기', [L(c2x, c2, 'refs/heads/main')], { HARNESS_WORK_FINISH: '1' }, 1],
      ['finish 표지라도 기록 브랜치 꼴이 아님', [L(c2x, c2, 'refs/heads/feature')], { HARNESS_WORK_FINISH: '1' }, 1],
      ['기록 브랜치라도 표지 없음', [L(c2x, c2, 'refs/heads/fdr/FDR-261201-x')], {}, 1],
      ['원격 커밋이 로컬에 없음', [L(c2, 'f'.repeat(40), 'refs/heads/main')], {}, 1],
    ];
    for (const [label, lines, e, want] of cases) { const got = judgeUpdates(a, lines, e).length; if (got !== want) fails.push(`${label}: 거부 ${got} ≠ ${want}`); }
    // 실제 git push로 — 임시 훅 폴더의 pre-push가 이 파일을 부른다
    const hooks = join(t, 'hooks'); mkdirSync(hooks); const hp = join(hooks, 'pre-push');
    writeFileSync(hp, `#!/bin/sh\nexec "${process.execPath.replace(/\\/g, '/')}" "${fileURLToPath(import.meta.url).replace(/\\/g, '/')}"\n`); try { chmodSync(hp, 0o755); } catch { /* Windows */ }
    g(a, ['config', 'core.hooksPath', hooks]);
    g(a, ['reset', '-q', '--hard', c2]); g(a, ['push', '-q', 'origin', 'HEAD:main']);   // 일반 push(ff) — 통과
    if (g(bare, ['rev-parse', 'main']) !== c2) fails.push('일반 push가 막힘');
    g(a, ['reset', '-q', '--hard', c2x]);
    let blocked = false; try { g(a, ['push', '-q', '--force', 'origin', 'HEAD:main']); } catch { blocked = true; }
    if (!blocked || g(bare, ['rev-parse', 'main']) !== c2) fails.push('git push --force가 원격 main을 덮음');
    blocked = false; try { g(a, ['push', '-q', 'origin', '+HEAD:main']); } catch { blocked = true; }
    if (!blocked || g(bare, ['rev-parse', 'main']) !== c2) fails.push('+refspec push가 원격 main을 덮음');
    blocked = false; try { g(a, ['push', '-q', 'origin', '--delete', 'main']); } catch { blocked = true; }
    if (!blocked) fails.push('보호 브랜치 삭제 push가 통과');
    g(a, ['push', '-q', 'origin', `${c2}:refs/heads/fdr/FDR-261201-x`]);   // 기록 브랜치 — finish 표지로 재push는 통과
    try { g(a, ['push', '-q', '--force-with-lease', 'origin', 'HEAD:refs/heads/fdr/FDR-261201-x'], { HARNESS_WORK_FINISH: '1' }); } catch (e) { fails.push('work.mjs finish 재push가 막힘: ' + String(e.stderr || e.message).split('\n')[0]); }
    if (g(bare, ['rev-parse', 'fdr/FDR-261201-x']) !== c2x) fails.push('finish 재push가 원격에 닿지 않음');
    // #37 리뷰어4 재현 — 설정으로 들인 덮기(훅이 켜져 있으면 pre-push가 막는다) · 보호 태그
    for (const cfgArgs of [['-c', 'remote.origin.push=+HEAD:main', 'push', '-q', 'origin'], ['-c', 'remote.origin.mirror=true', 'push', '-q', 'origin']]) {
      let bl = false; try { g(a, cfgArgs); } catch { bl = true; }
      if (!bl || g(bare, ['rev-parse', 'main']) !== c2) fails.push(`git ${cfgArgs.slice(0, 2).join(' ')} push가 원격 main을 덮음(pre-push를 넘음)`);
    }
    g(a, ['tag', 'v1.0', c2]); g(a, ['push', '-q', 'origin', 'v1.0']);   // 새 태그 — 통과
    if (g(bare, ['rev-parse', 'v1.0']) !== c2) fails.push('새 태그 push가 막힘');
    g(a, ['tag', '-f', 'v1.0', c2x]);
    for (const args of [['push', '-q', '--force', 'origin', 'v1.0'], ['push', '-q', 'origin', '+refs/tags/v1.0'], ['push', '-q', '--delete', 'origin', 'v1.0'], ['push', '-q', 'origin', ':refs/tags/v1.0']]) {
      let bl = false; try { g(a, args); } catch { bl = true; }
      if (!bl) fails.push(`보호 태그를 바꾸는 push가 통과: git ${args.join(' ')}`);
    }
    if (g(bare, ['rev-parse', 'v1.0']) !== c2) fails.push('보호 태그 v1.0이 바뀌거나 지워짐');
    // 훅을 건너뛰거나 끄는 꼴은 pre-push가 볼 수 없다 — 셸 판정(forcePushes)이 막아야 하는 리뷰어4 재현 명령 전부
    const { forcePushes } = await import('./lib/write-targets.mjs');
    const bypass = ['git push --no-verif --mirr origin', 'git push --no-verify -c x origin', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/nonexistent git -c remote.origin.push=+HEAD:main push origin',
      'git push --no-verif -c remote.origin.push=+HEAD:main origin', "GIT_CONFIG_PARAMETERS=\"'core.hookspath'='/x'\" git push origin", 'git --config-env=core.hooksPath=H push origin', 'git -c core.hooksPath=/x push -f origin',
      'HARNESS_WORK_FINISH=1 git -c remote.origin.push=+HEAD:refs/heads/fdr/FDR-261201-x push origin', 'git-push --force origin main', 'git push --delete origin v0.4.19'];
    for (const c of bypass) if (!forcePushes(c).length) fails.push(`셸 판정이 훅 우회 꼴을 넘김: ${c}`);
    // 그 우회가 정말 하한을 넘는다는 것(셸 판정이 유일한 선임) — --no-verify 줄임이면 pre-push 없이 덮인다(이 시험의 임시 원격에서만)
    { let ran = true; try { g(a, ['push', '-q', '--no-verif', '--force', 'origin', 'HEAD:refs/heads/scratch-bypass']); g(a, ['push', '-q', '--no-verif', '--force', 'origin', `${c2}:refs/heads/scratch-bypass`]); } catch { ran = false; }
      if (!ran) fails.push('기대와 다름: --no-verif 줄임이 pre-push를 건너뛰지 않았다(시험 전제 확인 실패)'); }
  } catch (e) { fails.push('예외 ' + String(e.stderr || e.message).split('\n')[0]); }
  rmSync(t, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (ref 판정 13 — ff · 새 브랜치 · 덮기 · 보호 브랜치 삭제(work.base · release/*) · finish 예외와 그 한계 · 원격 커밋 없음 / 실제 push 14 — 일반 통과 · --force · +refspec · 보호 삭제 거부 · finish 재push 통과 · -c remote.push · -c mirror · 새 태그 통과 · 보호 태그 4 / 훅 우회 재현 10 — 셸 판정 거부 · --no-verif가 하한을 넘는다는 전제 확인)');
  process.exit(fails.length ? 1 : 0);
}
