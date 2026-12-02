// gates.mjs — 게이트 자신의 상태(ADR-261130-runtime-neutral-gates). harness-status(세션 카드) · work.mjs(start·finish) · pre-commit이 공유한다.
//   G0 pre-commit이 켜져 있는가 — core.hooksPath가 .harness/scripts/git-hooks를 가리키지 않으면 게이트 없이 커밋된다(README의 손 설정 한 줄뿐이라 새 PC·새 clone에서 빠진다).
//   G1 로컬 git 설정의 위험 키(gitConfigRisks — 실증 O45 · ADR-261201-dogfood-gate-fixes 결정 6의 결과 쪽 하한)
// 자기 검사: harness-status.mjs --self-test (G0 3건) · node .harness/scripts/lib/gates.mjs --self-test (G1)
// CLI: node .harness/scripts/lib/gates.mjs --git-config — G1 경고를 출력한다(종료 0 · pre-commit이 부른다)
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { git as runGit } from './run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)

/** pre-commit이 꺼져 있으면 경고 한 줄, 켜져 있거나 게이트 파일이 없는 저장소(git 밖 포함)면 '' */
export function hooksPathNote(root) {
  if (!existsSync(join(root, '.harness', 'scripts', 'git-hooks', 'pre-commit'))) return '';
  try { runGit(root, ['rev-parse', '--git-dir'], { quiet: true }); } catch { return ''; }
  let hp = ''; try { hp = runGit(root, ['config', '--get', 'core.hooksPath'], { quiet: true }).replace(/\\/g, '/'); } catch { /* 미설정 */ }
  return /(^|\/)\.harness\/scripts\/git-hooks\/?$/.test(hp) ? '' : `⚠ pre-commit 꺼짐(core.hooksPath ${hp ? '다른 자리' : '미설정'} — 값은 싣지 않는다) — 게이트 없이 커밋된다. git config core.hooksPath .harness/scripts/git-hooks`;
}

/**
 * 이 저장소 로컬 git 설정의 위험 키 — 결과 쪽 하한. 쓰기 전 훅(guard-scratch)은 명령 문자열만 보므로 변수 · 스크립트 안의 `git config`를
 * 원리상 못 본다. 세션 카드 · pre-commit이 매번 **결과**를 보고 경고한다(막지 않음 — 의도한 저장소별 설정일 수 있다).
 * 위험: user.name · user.email의 **유효값**(include · includeIf · config.worktree 포함 — 다음 커밋 작성자가 실제로 될 값)이 전역과 다름 ·
 *   저장소 쪽(local · worktree · 그 안에서 include한 파일)의 명령 실행 키 — core.fsmonitor · core.pager/editor/sshCommand/askPass/gitProxy ·
 *   alias.* · filter.*.clean/smudge/process · credential.helper · diff.external · diff.*.textconv · merge.*.driver · gpg.program · sequence.editor · include.path · includeIf.*
 * (core.hooksPath가 게이트 자리가 아닌 것은 hooksPathNote(G0)가 이미 알린다.) 반환: 경고 줄 배열 · git 밖이면 []
 * 범위 밖: 전역 user.name 자체를 바꾼 경우 — 기대 작성자 이름을 저장소에 적어 두지 않는다(사람 PC 설정 · 개인 정보 — ADR-261201-dogfood-gate-fixes 결정 6 한계)
 */
/** 설정 출처(file:…)가 저장소 자신의 config · config.worktree가 아니면 include로 들여온 것 */
const viaInclude = (origin) => Boolean(origin) && !/^file:(.*[\\/])?\.git[\\/](worktrees[\\/][^\\/]+[\\/])?config(\.worktree)?$/i.test(origin);
export function gitConfigRisks(root, env = process.env) {
  const run = (args) => { try { return runGit(root, args, { env, quiet: true, raw: true }); } catch { return null; } };   // 인자 배열(셸 없음)
  if (run(['rev-parse', '--git-dir']) === null) return [];
  // scope\0key\nvalue\0 … — 파일을 지정하지 않으면 include를 따른다(들여온 항목은 들인 파일의 scope). worktree 설정은 scope worktree
  //   경고에는 키 이름과 범위(local · worktree · global, 들여온 것은 ·include)만 — 값 · 메일은 싣지 않는다(세션 카드를 익스텐션이 화면에 띄운다 · 「값 0」 · v0.4.21 P2)
  const parts = (run(['config', '-z', '--list', '--show-origin', '--show-scope']) || '').split('\0'); const all = [];
  for (let i = 0; i + 2 < parts.length; i += 3) { const e = parts[i + 2]; const n = e.indexOf('\n'); all.push({ scope: parts[i], inc: viaInclude(parts[i + 1]), key: (n < 0 ? e : e.slice(0, n)).toLowerCase(), value: n < 0 ? '' : e.slice(n + 1) }); }
  const repo = all.filter((x) => x.scope === 'local' || x.scope === 'worktree');
  const out = [];
  for (const k of ['user.name', 'user.email']) {
    const eff = (run(['config', '--includes', '--get', k]) || '').trim(); const g = (run(['config', '--global', '--includes', '--get', k]) || '').trim();
    if (eff && eff !== g) { const o = (run(['config', '--includes', '--show-origin', '--show-scope', '--get', k]) || '').trim().split('\t'); const from = `${o[0] || '?'}${viaInclude(o[1]) ? '·include' : ''}`;
      out.push(`⚠ 이 저장소의 유효 ${k}가 전역${g ? '' : '(없음)'}과 다르다(범위 ${from}) — 다음 커밋 작성자 · 새 기록 담당이 이 값이 된다. 의도가 아니면 사람이 그 자리에서 지운다 (O45)`); }
  }
  const CMD = /^(core\.(fsmonitor|pager|editor|sshcommand|askpass|gitproxy)|alias\..+|filter\..+\.(clean|smudge|process)|credential\.(.+\.)?helper|diff\.(.+\.)?external|diff\..+\.textconv|merge\..+\.driver|gpg\.(.+\.)?program|sequence\.editor|include\.path|includeif\..+\.path)$/;
  const risky = repo.filter(({ key, value }) => CMD.test(key) && !(key === 'core.fsmonitor' && /^(false|0|no|off)$/i.test(value)));
  if (risky.length) out.push(`⚠ 이 저장소 git 설정에 명령을 실행하거나 다른 파일을 끌어오는 키: ${risky.map(({ scope, key, inc }) => `${key}(${scope}${inc ? '·include' : ''})`).join(' · ')} — 세션이 심었는지 사람이 확인(git config --list --show-origin --show-scope) (O45)`);
  return out;
}

if (process.argv[1] && /gates\.mjs$/.test(process.argv[1])) {
  if (process.argv.includes('--git-config')) { for (const l of gitConfigRisks(process.cwd())) console.log(`[pre-commit] ${l}`); process.exit(0); }
  if (process.argv.includes('--self-test')) {
    const { execSync } = await import('./selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔)
    const t = mkdtempSync(join(tmpdir(), 'gates-g1-')); const g = join(t, 'global.cfg');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: g, GIT_CONFIG_NOSYSTEM: '1' }; const fails = [];
    const git = (a) => execSync(`git ${a}`, { cwd: t, env, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
    try {
      git('init -q'); writeFileSync(g, '[user]\n\tname = kim\n\temail = kim@example.invalid\n');
      if (gitConfigRisks(t, env).length) fails.push('깨끗한 저장소인데 경고: ' + gitConfigRisks(t, env).join(' | '));
      git('config --local user.name kim'); if (gitConfigRisks(t, env).length) fails.push('전역과 같은 로컬 이름인데 경고');
      const nameWarn = (who) => gitConfigRisks(t, env).some((l) => /유효 user\.name가 전역과 다르다/.test(l) && !l.includes(who));
      git('config --local user.name reviewer'); if (!nameWarn('reviewer')) fails.push('로컬 이름 다름 못 봄');
      git('config --local --unset user.name'); git('config --local user.email r@x'); if (!gitConfigRisks(t, env).some((l) => /유효 user\.email/.test(l))) fails.push('로컬 메일 다름 못 봄');
      git('config --local --unset user.email');
      // 유효값 — include · includeIf · config.worktree로 바꾼 이름도 다음 커밋 작성자를 바꾼다(리뷰 delta-3 조건)
      const inc = join(t, 'inc.cfg').replace(/\\/g, '/'); writeFileSync(inc, '[user]\n\tname = viainclude\n');
      git(`config --local include.path "${inc}"`); if (!nameWarn('viainclude')) fails.push('include로 바꾼 이름 못 봄');
      git('config --local --unset include.path');
      git(`config --local "includeIf.gitdir:${t.replace(/\\/g, '/')}/.git.path" "${inc}"`); if (!nameWarn('viainclude')) fails.push('includeIf로 바꾼 이름 못 봄');
      git('config --local --remove-section "includeIf.gitdir:' + t.replace(/\\/g, '/') + '/.git"');
      git('config --local extensions.worktreeConfig true'); git('config --worktree user.name viaworktree');
      if (!nameWarn('viaworktree')) fails.push('config.worktree로 바꾼 이름 못 봄');
      git('config --worktree --unset user.name');
      if (gitConfigRisks(t, env).length) fails.push('되돌린 뒤에도 경고: ' + gitConfigRisks(t, env).join(' | '));
      git('config --local core.fsmonitor false'); if (gitConfigRisks(t, env).length) fails.push('fsmonitor=false인데 경고');
      const keys = [['core.fsmonitor', 'x'], ['alias.st', '!sh x'], ['filter.f.clean', 'x'], ['core.sshCommand', 'x'], ['core.pager', 'x'], ['core.editor', 'x'],
        ['diff.d.textconv', 'x'], ['merge.m.driver', 'x'], ['credential.helper', 'x'], ['core.askPass', 'x'], ['diff.external', 'x'], ['gpg.program', 'x'], ['sequence.editor', 'x'], ['core.gitProxy', 'x']];
      for (const [k, v] of keys) { git(`config --local ${k} "${v}"`); if (!gitConfigRisks(t, env).some((l) => l.includes(k.toLowerCase()))) fails.push(`${k} 못 봄`); git(`config --local --unset ${k}`); }
      writeFileSync(inc, '[alias]\n\tst = !sh x\n'); git(`config --local include.path "${inc}"`);
      if (!gitConfigRisks(t, env).some((l) => /alias\.st\(local·include\)/.test(l) && /include\.path\(local\)/.test(l))) fails.push('include한 파일의 명령 키 못 봄');
      git('config --local --unset include.path');
      git('config --worktree alias.wt "!sh x"'); if (!gitConfigRisks(t, env).some((l) => /alias\.wt\(worktree\)/.test(l))) fails.push('worktree 설정의 명령 키 못 봄'); git('config --worktree --unset alias.wt');
      { git('config --local core.pager "less SECRET-v0421"'); git('config --local user.email leak@example.invalid'); const ls = gitConfigRisks(t, env).join(' | ');
        if (!/core\.pager\(local\)/.test(ls) || !/유효 user\.email/.test(ls)) fails.push('값 0 시험 준비: 경고가 안 남 ' + ls);
        if (/SECRET|leak@|less|kim@/.test(ls)) fails.push('경고에 설정 값 · 메일이 실림(값 0): ' + ls); git('config --local --unset core.pager'); git('config --local --unset user.email'); }
      writeFileSync(g, '[user]\n\tname = kim\n[alias]\n\tg = !sh x\n'); if (gitConfigRisks(t, env).length) fails.push('전역의 alias를 저장소 위험으로 봄');
      if (gitConfigRisks(join(t, '..', 'no-such-dir-g1'), env).length) fails.push('git 밖인데 경고');
      // CLI(pre-commit이 부르는 꼴) — 경고를 내고 종료 0
      git('config --local user.name reviewer');
      const o = execSync(`"${process.execPath}" "${process.argv[1]}" --git-config`, { cwd: t, env, encoding: 'utf8' });   // shell-ok: self-test 임시 저장소 · 고정 값
      if (!/\[pre-commit\] ⚠ 이 저장소의 유효 user\.name/.test(o)) fails.push('CLI --git-config 출력 없음');
      // pre-commit이 실제로 G1을 부른다(그 줄을 빼면 실패)
      const pc = join(dirname(process.argv[1]), '..', 'git-hooks', 'pre-commit');
      if (!/^node "\$ROOT\/\.harness\/scripts\/lib\/gates\.mjs" --git-config/m.test(existsSync(pc) ? readFileSync(pc, 'utf8') : '')) fails.push('pre-commit이 gates.mjs --git-config를 부르지 않음');
    } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
    rmSync(t, { recursive: true, force: true });
    console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (G1 git 설정 위험 — 유효 이름 · 메일(로컬 · include · includeIf · worktree) · 명령 키 14 · include · worktree 안 명령 키 · 전역 제외 · git 밖 · CLI · pre-commit 연결)');
    process.exit(fails.length ? 1 : 0);
  }
}
