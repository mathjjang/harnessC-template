// selftest-shell.mjs — 코어 스크립트 self-test 전용 child_process(임시 저장소를 만드는 시험 도우미). 본체 코드는 쓰지 않는다.
// 두 겹으로 막는다(#32 리뷰 — 예외 파일이 우회 통로가 되지 않게):
//  · 게이트(lint ㉔): 이 파일은 self-test 블록 안에서 `await import`로만 들인다 — 블록 밖에서 이름이 나오면 위반.
//  · 런타임 문지기: 지금 실행 중인 진입점(process.argv[1])이 `--self-test`로 직접 실행됐고, 부른 쪽 파일이 바로 그 진입점일 때만 동작한다.
//    다른 도구가 이 모듈을 들여와 부르거나, 진입점이 아닌 모듈이 부르면 모든 함수가 던진다.
// 시험 도우미는 고정 값 · 임시 저장소만 다룬다 — 사람 · PR이 정한 값을 넘기지 않는다.
import * as cp from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const norm = (p) => resolve(String(p)).replace(/\\/g, '/').toLowerCase();
/** 부른 쪽 파일 — 스택에서 이 파일 밖 첫 프레임 */
function callerFile() {
  const self = norm(fileURLToPath(import.meta.url));
  for (const line of String(new Error().stack).split('\n').slice(1)) {
    const m = line.match(/(file:\/\/\/[^\s)]+?|[A-Za-z]:[\\/][^\s):]+?|\/[^\s):]+?):\d+:\d+\)?\s*$/); if (!m) continue;
    const f = m[1].startsWith('file:') ? fileURLToPath(m[1]) : m[1]; if (norm(f) !== self) return norm(f);
  }
  return '';
}
function gate(name) {
  const entry = process.argv[1] ? norm(process.argv[1]) : '';
  if (!process.argv.includes('--self-test') || !entry) throw new Error(`selftest-shell.${name}: self-test 실행(--self-test)에서만 쓴다`);
  const who = callerFile(); if (who !== entry) throw new Error(`selftest-shell.${name}: 직접 실행한 self-test 진입점(${entry})만 부른다 — 부른 쪽 ${who || '알 수 없음'}`);
}
export const execSync = (...a) => { gate('execSync'); return cp.execSync(...a); };
export const execFileSync = (...a) => { gate('execFileSync'); return cp.execFileSync(...a); };
export const spawnSync = (...a) => { gate('spawnSync'); return cp.spawnSync(...a); };
export const spawn = (...a) => { gate('spawn'); return cp.spawn(...a); };
