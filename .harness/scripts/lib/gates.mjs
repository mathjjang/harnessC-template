// gates.mjs — 게이트 자신의 상태(ADR-261130-runtime-neutral-gates). harness-status(세션 카드) · work.mjs(start·finish) · pre-commit이 공유한다.
//   G0 pre-commit이 켜져 있는가 — core.hooksPath가 .harness/scripts/git-hooks를 가리키지 않으면 게이트 없이 커밋된다(README의 손 설정 한 줄뿐이라 새 PC·새 clone에서 빠진다).
//   G1 로컬 git 설정의 위험 키(gitConfigRisks — 실증 O45 · ADR-261201-dogfood-gate-fixes 결정 6의 결과 쪽 하한)
// 자기 검사: harness-status.mjs --self-test (G0 3건) · node .harness/scripts/lib/gates.mjs --self-test (G1)
// CLI: node .harness/scripts/lib/gates.mjs --git-config — G1 경고를 출력한다(종료 0 · pre-commit이 부른다)
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** pre-commit이 꺼져 있으면 경고 한 줄, 켜져 있거나 게이트 파일이 없는 저장소(git 밖 포함)면 '' */
export function hooksPathNote(root) {
  if (!existsSync(join(root, '.harness', 'scripts', 'git-hooks', 'pre-commit'))) return '';
  try { execSync('git rev-parse --git-dir', { cwd: root, stdio: 'ignore' }); } catch { return ''; }
  let hp = ''; try { hp = execSync('git config --get core.hooksPath', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().replace(/\\/g, '/'); } catch { /* 미설정 */ }
  return /(^|\/)\.harness\/scripts\/git-hooks\/?$/.test(hp) ? '' : `⚠ pre-commit 꺼짐(core.hooksPath ${hp || '미설정'}) — 게이트 없이 커밋된다. git config core.hooksPath .harness/scripts/git-hooks`;
}

/**
 * 이 저장소 로컬 git 설정의 위험 키 — 결과 쪽 하한. 쓰기 전 훅(guard-scratch)은 명령 문자열만 보므로 변수 · 스크립트 안의 `git config`를
 * 원리상 못 본다. 세션 카드 · pre-commit이 매번 **결과**를 보고 경고한다(막지 않음 — 의도한 저장소별 설정일 수 있다).
 * 위험: user.name · user.email이 전역과 다름 · core.fsmonitor · core.pager/editor/sshCommand · alias.* · filter.*.clean/smudge/process
 * (core.hooksPath가 게이트 자리가 아닌 것은 hooksPathNote(G0)가 이미 알린다.) 반환: 경고 줄 배열 · git 밖이면 []
 */
export function gitConfigRisks(root, env = process.env) {
  const run = (args) => { try { return execSync(`git ${args}`, { cwd: root, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  if (run('rev-parse --git-dir') === null) return [];
  const local = (run('config --local -z --list') || '').split('\0').filter(Boolean).map((e) => { const n = e.indexOf('\n'); return n < 0 ? [e.toLowerCase(), ''] : [e.slice(0, n).toLowerCase(), e.slice(n + 1)]; });
  const out = [];
  for (const k of ['user.name', 'user.email']) {
    const l = local.find(([key]) => key === k)?.[1]; if (!l) continue;
    const g = (run(`config --global --get ${k}`) || '').trim();
    if (l !== g) out.push(`⚠ 이 저장소 로컬 ${k}(${l})가 전역(${g || '없음'})과 다르다 — 커밋 작성자 · 새 기록 담당이 이 값이 된다. 의도가 아니면 사람이: git config --local --unset ${k} (O45)`);
  }
  const risky = local.filter(([k, v]) => (/^core\.(fsmonitor|pager|editor|sshcommand)$/.test(k) && !(k === 'core.fsmonitor' && /^(false|0|no|off)$/i.test(v))) || /^alias\./.test(k) || /^filter\..+\.(clean|smudge|process)$/.test(k));
  if (risky.length) out.push(`⚠ 로컬 git 설정에 명령을 실행하는 키: ${risky.map(([k, v]) => `${k}=${v.length > 40 ? v.slice(0, 40) + '…' : v}`).join(' · ')} — 세션이 심었는지 사람이 확인(git config --local --list --show-origin) (O45)`);
  return out;
}

if (process.argv[1] && /gates\.mjs$/.test(process.argv[1])) {
  if (process.argv.includes('--git-config')) { for (const l of gitConfigRisks(process.cwd())) console.log(`[pre-commit] ${l}`); process.exit(0); }
  if (process.argv.includes('--self-test')) {
    const t = mkdtempSync(join(tmpdir(), 'gates-g1-')); const g = join(t, 'global.cfg');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: g, GIT_CONFIG_NOSYSTEM: '1' }; const fails = [];
    const git = (a) => execSync(`git ${a}`, { cwd: t, env, stdio: 'ignore' });
    try {
      git('init -q'); writeFileSync(g, '[user]\n\tname = kim\n\temail = kim@example.invalid\n');
      if (gitConfigRisks(t, env).length) fails.push('깨끗한 저장소인데 경고: ' + gitConfigRisks(t, env).join(' | '));
      git('config --local user.name kim'); if (gitConfigRisks(t, env).length) fails.push('전역과 같은 로컬 이름인데 경고');
      git('config --local user.name reviewer'); if (!gitConfigRisks(t, env).some((l) => /user\.name\(reviewer\).*전역\(kim\)/.test(l))) fails.push('로컬 이름 다름 못 봄');
      git('config --local --unset user.name'); git('config --local user.email r@x'); if (!gitConfigRisks(t, env).some((l) => /user\.email/.test(l))) fails.push('로컬 메일 다름 못 봄');
      git('config --local --unset user.email');
      git('config --local core.fsmonitor false'); if (gitConfigRisks(t, env).length) fails.push('fsmonitor=false인데 경고');
      for (const [k, v] of [['core.fsmonitor', 'x'], ['alias.st', '!sh x'], ['filter.f.clean', 'x'], ['core.sshCommand', 'x'], ['core.pager', 'x'], ['core.editor', 'x']]) {
        git(`config --local ${k} "${v}"`); if (!gitConfigRisks(t, env).some((l) => l.includes(k.toLowerCase()))) fails.push(`${k} 못 봄`); git(`config --local --unset ${k}`);
      }
      if (gitConfigRisks(join(t, '..', 'no-such-dir-g1'), env).length) fails.push('git 밖인데 경고');
      // CLI(pre-commit이 부르는 꼴) — 경고를 내고 종료 0
      git('config --local user.name reviewer');
      const o = execSync(`"${process.execPath}" "${process.argv[1]}" --git-config`, { cwd: t, env, encoding: 'utf8' });
      if (!/\[pre-commit\] ⚠ 이 저장소 로컬 user\.name/.test(o)) fails.push('CLI --git-config 출력 없음');
    } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
    rmSync(t, { recursive: true, force: true });
    console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (G1 로컬 git 설정 위험 — 이름 · 메일 · fsmonitor · alias · filter · sshCommand · pager · editor · git 밖 · CLI)');
    process.exit(fails.length ? 1 : 0);
  }
}
