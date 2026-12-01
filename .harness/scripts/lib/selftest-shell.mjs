// selftest-shell.mjs — 코어 스크립트 self-test 전용 child_process(임시 저장소를 만드는 시험 도우미). 본체 코드는 쓰지 않는다.
// lint ㉔(구조 게이트): 코어 스크립트는 child_process를 lib/run.mjs만 쓴다. 이 파일은 카탈로그(run.mjs child_process_allow)에 적힌 예외이고,
// 쓰는 쪽은 self-test 블록 안에서 `await import('./lib/selftest-shell.mjs')`로만 들인다(정적 import는 ㉔ 위반 — 본체로 새지 않게).
// 시험 도우미는 고정 값 · 임시 저장소만 다룬다 — 사람 · PR이 정한 값을 넘기지 않는다.
export { execSync, execFileSync, spawnSync, spawn } from 'node:child_process';
