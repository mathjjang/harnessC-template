#!/usr/bin/env node
// lint.mjs — 하네스 린트 (.harness/HARNESS.md §1·§3·§8·§9·§11). pre-commit·세션 시작·CI에서 부른다. 종료코드 1 = 위반.
// 검사: ① UTF-8 BOM ② 규칙 파일이 참조하는 스크립트가 .harness/catalog.yaml에 active인가 ③ 상시 규칙 예산(템플릿은 S 티어 예산으로도)
//       ④ 규칙 파일 간 중복 문장(정규화 후 16자 이상 동일) ⑤ 기록 머리 귀속(작성: · ID 날짜가 ids.owner_from(기본 lib/records.mjs OWNER_FROM)부터인 기록은 담당까지) ⑥ 생성물 수동 편집 표식
//       ⑦ .harness/scripts/*.mjs 카탈로그 등재 ⑧ 중첩 참조 저장소(references)는 gitignore·미추적
//       ⑨ human-run 큐(HR-)의 axis가 rules/human-only.yaml에 등록돼 있는가 ⑩ closed FDR에 스펙 병합 흔적·RUN 증거가 있는가
//       ⑪ 핸드오프(HO-)의 상태가 open|taken|answered|closed이고 closed면 result.md가 있는가
//       ⑫ 코어(모든 프로젝트 동일 부분)가 init-manifest의 해시와 같은가 — 다르면 템플릿에서 고치고 sync-core
//       ⑬ docs/·rules/ 아래 폴더가 고정 목록 밖으로 늘지 않았는가
//       ⑭ 병합 대상(기록 머리 base: · 없으면 work.base)이 같은 활성 FDR끼리 scope(제품 경로)가 겹치지 않는가(fdr/* 브랜치 쪽 기록의 scope 포함 — O43 · 대상이 다른 쌍 · 이 브랜치의 FDR이 들지 않은 쌍은 경고) ⑮ 닫힌 기록에 브랜치·worktree가 남지 않았는가 ⑱ FDR risk가 low|medium|high(소문자)인가 ⑲ harness.yaml work.root_files가 루트 파일 이름만이고 work.product가 저장소 안 소스 경로만인가
//       ⑳ 로컬 생성 인덱스(lib/generated-index.mjs LOCAL)가 .gitignore에 있고 추적되지 않는가 — 추적하면 병합마다 같은 줄이 충돌한다
//       ㉖ 코어 스크립트가 git 경로 목록(--name-only · ls-files · --porcelain …)을 줄 단위로 읽지 않는가 — -z(gitPaths) · unquotePath(실증 O57)
//       ㉗ 추적 텍스트 파일에 보이지 않는 날 문자(bidi 제어 · 너비 0 · 줄 중간 BOM · C1 제어)가 없는가 — 파일:줄:코드포인트(O73 · Trojan Source 꼴)
//       ㉕ 코어 스크립트의 날짜는 lib/dates.mjs(로컬) 한 곳 — toISOString()을 잘라 쓰지 않는가(실증 O53)
//       ㉔ 코어 스크립트가 child_process를 lib/run.mjs만 쓰는가(구조 게이트 — 예외는 카탈로그 child_process_allow · 보조로 줄 단위 셸 문자열)
//       ㉓ 훅·런타임 입구로 집행되는 카탈로그 항목은 backstop:(런타임 무관 게이트 또는 none(사유))을 적는다
//       ㉒ 템플릿 저장소(init.mjs + .harness/tiers)의 기록 폴더에는 README.md만 — 템플릿 docs/는 새 프로젝트로 복사된다(방법론 기록의 정본은 HarnessC)
//       ㉑ 읽기 전용 참조 저장소(references · mode가 read-write가 아님 · embedded 아님)의 작업 트리가 깨끗한가 — 어느 런타임이 고쳤든 커밋 전에 걸린다(lib/refs.mjs dirtyReadOnlyRefs)
//       ⑯ 확정 목업(mockup/)이 있는 FDR — 승격 사본 정책·css 지문 불변 · 스펙이 정책(rev N)을 인용 · shipped·closed면 같은 rev의 대조 기록·상태 전수·초과 등재·캡처 해시 · 원본 재확정·reopen이면 거부 (mockup-diff.mjs checkMockup)
//       ⑰ 개발 저장소 안에 둔 목업 저장소(references role: mockup, embedded: true)의 자체 게이트(scripts/validate.mjs)가 통과하는가 — embedded는 ⑧(gitignore) 대상이 아니다
// 검사하지 않는 것: 증거의 내용이 맞는지, 리뷰 판정이 타당한지 — 형식·존재·연결만 본다. "lint OK"는 그 범위의 통과다.
// --json: 기계 출력 한 줄(계약 harnessc.lint/1 — ADR-261201-script-json). 글 출력 · 종료 코드는 그대로.
// --self-test: 위반 표본에서 각 검사가 실제로 잡히는지 확인.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseReferences, dirtyReadOnlyRefs, recordBaseRaw, targetName, branchNames } from './lib/refs.mjs';
import { hashCore } from './lib/core-files.mjs';
import { localIndexProblems } from './lib/generated-index.mjs';
import { DOCS_DIRS, listRecords, OWNER_FROM, OWNER_RE } from './lib/records.mjs';
import { checkMockup } from './mockup-diff.mjs';
import { rootFileEntries, notRootEntry, workErrors, productEntries, badProductEntry, parseWork } from './check-branch-record.mjs';
import { checkShape } from './lib/json-contract.mjs';
import { hasDelta, noSpecImpact, specMergeProblem, specMergeWarning, enforceFromOf, beforeEnforce, futureEnforce } from './lib/spec-merge.mjs';
import { localYymmdd } from './lib/dates.mjs';   // ⑩ shipped 스펙 병합(O72 — work.mjs finish와 같은 판정)
import { git as runGit, gitPaths, node as runNode, SAFE_REF } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
// 직접 실행일 때만 본체(lint · self-test · 종료)가 돈다 — scopeOverlap 등을 import한 도구의 프로세스가 끝나지 않게(리뷰 #22 P2)
//   경로 문자열을 비교하지 않는다 — 정션 · 대소문자 · 8.3 짧은 이름으로 연 저장소에서 다르게 보여 본체가 돌지 않았다(lint 게이트 fail-open · 리뷰 #22 P1). ci.mjs처럼 파일 이름으로
const IS_MAIN = Boolean(process.argv[1]) && /(^|[\\/])lint\.mjs$/i.test(process.argv[1]);

const HERE = dirname(fileURLToPath(import.meta.url));

/** ㉔ 외부 명령 구조 게이트 — 코어 스크립트(.harness/scripts · .claude/hooks · init.mjs)는 child_process를 lib/run.mjs만 쓴다(셸 없이 인자 배열 ·
 *  셸 · shell 옵션 · 문자열 명령을 거부). 경로 · 브랜치 · 설정 값 · 커밋 메시지가 셸 문자열에 들어가 명령이 되던 길(harnessC-template #29 · #30 · #32 보안)을 파일 단위로 막는다.
 *  주 판정: 예외 파일(카탈로그 run.mjs child_process_allow — 프로젝트 명령 · self-test 도우미) 밖에서 child_process 모듈 이름(따옴표 안)이 나오면 위반(import · require · 동적 import ·
 *  이름을 문자열로 넘기는 꼴 모두) · selftest-shell을 정적으로 들이면 위반(self-test 블록 안 await import만) · process.binding.
 *  보조: 줄 단위 — 셸 문자열(execSync · sh 템플릿의 ${…} · 잇기) · shell 옵션(false 말고 어떤 값이든) · run 계열에 셸 실행 파일 · 문자열 명령. 줄 끝 // shell-ok: <이유>는 보조만 면제한다 */
const ST_RE = new RegExp('selftest' + '-shell'); const PC_RE = new RegExp('project' + '-command');   // 이 파일 자신이 ㉔에 걸리지 않게 이름을 나눠 쓴다
const CP_RE = new RegExp('[\'"`](node:)?child' + '_process[\'"`]');
export function shellStringProblems(text, file) {   // 보조 — 줄 단위
  const out = []; const lines = String(text).split(/\r?\n/);
  lines.forEach((l, i) => {
    if (/\/\/\s*shell-ok:\s*\S/.test(l)) return;
    const code = l.replace(/\/\/.*$/, (c) => (/[`'"]/.test(c) ? c : ''));
    const why = /\b(execSync|sh)\(\s*`[^`]*\$\{/.test(code) ? '셸 문자열에 ${…}'
      : /\bexecSync\(\s*(['"][^'"]*['"]|\w+)\s*\+/.test(code) ? '셸 문자열 잇기(+)'
      : /\bshell\s*:\s*(?!false\b)[^\s,}]/.test(code) ? 'shell 옵션'
      : /\b(run|runResult)\(\s*['"`][^'"`]*\b(sh|bash|zsh|cmd|powershell|pwsh)(\.exe)?['"`]/i.test(code) ? 'run에 셸 실행 파일'
      : /\b(runGit|gitTry|runNode|runGh|runNpm)\(\s*[^,()]+,\s*['"`]/.test(code) || /\b(run|runResult)\(\s*['"`][^'"`]+['"`]\s*,\s*['"`]/.test(code) ? '문자열 명령(인자는 배열)' : '';
    if (why) out.push(`셸 문자열 명령(${why}): ${file}:${i + 1} — 인자 배열로(lib/run.mjs) (㉔ 보조)`);
  });
  return out;
}
/** self-test 블록(0열 `if (…--self-test…) {` · `async function selfTest` ~ 0열 `}`)의 줄 범위 — 시험이 아닐 때 도는 CLI(`!…--self-test`)는 빼고 */
export function selfTestRanges(lines) {
  // 들여쓰기 그대로: 같은 들여쓰기의 닫는 } 까지 (안쪽 \`if (process.argv.includes('--self-test')) {\` 블록도)
  const start = (l) => { const m = l.match(/^(\s*)(?:(?:async )?function selfTest|if \(.*(?:--self-test|selfTest).*\{\s*$)/); if (!m) return null; if (/!\s*process\.argv\.includes\(['"]--self-test/.test(l) || /!\s*(a|opts)\.selfTest/.test(l)) return null; return m[1]; };
  const out = []; for (let i = 0; i < lines.length; i++) { const ind = start(lines[i]); if (ind == null) continue; let j = i + 1; while (j < lines.length && !new RegExp('^' + ind + '\}').test(lines[j])) j++; out.push([i, j]); i = j; } return out;
}
export function childProcessProblems(text, file, allow = []) {
  if (allow.includes(file)) return [];
  const out = []; const lines = String(text).split(/\r?\n/); const R = selfTestRanges(lines); const inTest = (i) => R.some(([a, b]) => i > a && i < b);
  lines.forEach((l, i) => {
    // 예외 파일이 우회 통로가 되지 않게(#32 리뷰 P1): 시험 도우미는 self-test 블록 안에서만 · 프로젝트 명령은 work.mjs만
    if (ST_RE.test(l) && !/^\s*(\/\/|\*)/.test(l) && !inTest(i)) out.push(`시험 도우미를 self-test 블록 밖에서 언급: ${file}:${i + 1} — self-test 블록 안 await import로만 (㉔)`);
    if (PC_RE.test(l) && !/^\s*(\/\/|\*)/.test(l) && file !== '.harness/scripts/work.mjs') out.push(`프로젝트 명령 모듈을 work.mjs 밖에서 언급: ${file}:${i + 1} — harness.yaml work.setup은 work.mjs만 돌린다 (㉔)`);
    if (CP_RE.test(l)) out.push(`외부 명령 모듈 직접 사용(child_process): ${file}:${i + 1} — 외부 명령은 lib/run.mjs로(셸 없이 인자 배열). self-test는 블록 안에서 시험 도우미 모듈을 await import로 (㉔)`);
    if ((/^\s*import\s/.test(l) || /require\(/.test(l)) && ST_RE.test(l)) out.push(`시험 도우미를 정적으로 들임: ${file}:${i + 1} — self-test 블록 안에서 await import로만(본체로 새지 않게) (㉔)`);
    if (/\bprocess\.(binding|_linkedBinding)\(/.test(l)) out.push(`내부 바인딩 사용: ${file}:${i + 1} (㉔)`);
  });
  return [...out, ...shellStringProblems(text, file)];
}
export const childProcessAllow = (catalog) => ((String(catalog).match(/^\s*child_process_allow:\s*\[([^\]]*)\]/m) || [])[1] || '').split(',').map((x) => x.trim()).filter(Boolean);

/** ㉓ 훅·런타임 입구로 집행되는 카탈로그 항목(command에 「훅」 또는 「입구」)은 backstop:을 적는다 — 그 규칙을 받쳐 주는 런타임 무관 게이트, 없으면 none(사유: …).
 *  훅은 런타임마다 있거나 없고 거부를 무시하는 런타임도 있다(ADR-261130-hook-standard) — 「훅만으로 집행되는 강제 규칙」을 드러낸다 */
export function catalogHookProblems(catalog) {
  const out = [];
  for (const m of String(catalog).matchAll(/^[ \t]*-[ \t]*name:[ \t]*(\S+)[^\n]*\n((?:[ \t]+(?![ \t]*-[ \t]*name:)[^\n]*\n?)*)/gm)) {
    const body = m[2];
    const command = (body.match(/^\s*command:\s*(.*)$/m) || [])[1] || '';
    if (!/훅|입구/.test(command) || /^\s*status:\s*(planned|retired)/m.test(body)) continue;
    const back = ((body.match(/^\s*backstop:\s*(.*)$/m) || [])[1] || '').trim();
    if (!back) out.push(`카탈로그 ${m[1]}: 훅으로 집행되는데 backstop:이 없다 — 받쳐 주는 게이트(lint·pre-commit·CI 번호) 또는 none(사유: …)`);
    else if (/^none\b/.test(back) && !/none\s*\(\s*사유\s*:/.test(back)) out.push(`카탈로그 ${m[1]}: backstop none에 사유가 없다 — none(사유: …)`);
  }
  return out;
}

/** ㉒ 템플릿 저장소의 기록 폴더(decisions·research·features·handoffs·records)에 README.md 말고 무엇이 있으면 위반. 템플릿이 아니면 [] */
export function templateRecordProblems(root) {
  if (!existsSync(join(root, 'init.mjs')) || !existsSync(join(root, '.harness', 'tiers'))) return [];
  const out = [];
  for (const d of ['decisions', 'research', 'features', 'handoffs', 'records']) {
    const p = join(root, 'docs', d);
    if (!existsSync(p)) continue;
    const extra = readdirSync(p).filter((n) => n !== 'README.md' && !n.startsWith('.'));
    if (extra.length) out.push(`템플릿 docs/${d}/에 기록이 있다(${extra.slice(0, 3).join(' · ')}${extra.length > 3 ? ` 외 ${extra.length - 3}` : ''}) — 새 프로젝트로 복사된다. 방법론 기록은 방법론 개발 저장소(HarnessC) docs/에 두고 여기서는 지운다`);
  }
  return out;
}
const RULE_FILES = ['.harness/HARNESS.md', 'rules/product.md', 'AGENTS.md', 'CLAUDE.md'];
const TEMPLATE_HEADROOM_KB = 2.5;   // 템플릿 상시 규칙이 S 예산 아래 남길 프로젝트 몫(O54 — 실제 프로젝트가 템플릿보다 ~2KB 더 씀)
const DOCS_ALLOW = [...DOCS_DIRS];
const RULES_ALLOW = ['product.md', 'human-only.yaml', 'runbooks', 'domain', 'README.md'];
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const yamlScalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim();
/** 머리말 status 값 — 줄 끝 주석(# draft | …) · 따옴표를 허용한다(O66 — 정규식이 주석 붙은 머리말을 못 받아 shipped FDR이 「진행 중」으로 남았다) */
//   #45 후속: 들여쓰기 0의 status 키만(안쪽 목록 · 맵의 「  status: shipped」를 읽지 않는다) · 주석은 공백 뒤 #만(YAML — 「shipped#x」는 값 그대로) · 따옴표 안 #은 값
//   #50 리뷰 P3: 첫 줄 BOM은 떼고 읽는다(닫힌 FDR이 활성으로 남았다) · 「status:x」(콜론 뒤 공백 없음)는 YAML 키가 아니다 · 같은 키가 둘이면 마지막(YAML 파서와 같음 — 중복은 lint가 따로 알린다)
export const statusLines = (head) => [...String(head || '').replace(/^\uFEFF/, '').matchAll(/^status:(?:[ \t]+([^\r\n]*)|[ \t]*)$/gm)];
export const statusOf = (head) => {
  const all = statusLines(head); const m = all[all.length - 1]; if (!m) return '';
  const v = (m[1] || '').trim(); const q = v.match(/^(["'])(.*?)\1(?:\s+#.*|\s*)$/); if (q) return q[2];
  return v.replace(/(?:^|\s+)#.*$/, '').trim();
};
const CLOSED = (head) => /^(shipped|closed|abandoned)$/.test(statusOf(head));
const frontmatter = (text) => (text.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
const mdStatus = (t) => (t.match(/^- 상태:\s*(\S+)/m) || [])[1] || '';

function walk(dir, out = []) { if (!existsSync(dir)) return out; for (const e of readdirSync(dir, { withFileTypes: true })) { if (['node_modules', '.git'].includes(e.name)) continue; const p = join(dir, e.name); e.isDirectory() ? walk(p, out) : out.push(p); } return out; }
/** root 기준 상대 경로(/ 구분) 중 git이 무시하는 것. git 저장소가 아니거나 git이 없으면 빈 집합(전부 검사) */
function gitIgnored(root, files) {
  if (!files.length) return new Set();
  const input = files.map((f) => relative(root, f).split(sep).join('/')).join('\0') + '\0';
  const parse = (out) => new Set(String(out || '').split('\0').filter(Boolean));
  try { return parse(runGit(root, ['check-ignore', '-z', '--stdin'], { input, quiet: true, raw: true })); }
  catch (e) { return e.status === 1 ? new Set() : parse(e.stdout); }   // 1 = 무시되는 것 없음 · 128 = git 저장소 아님
}
/** ①·㉗ 대상 — root 아래에서 git이 무시하지 않는 파일(절대 경로). walk + gitIgnored와 같은 집합을 git 목록 한 번으로 얻는다:
 *  무시 폴더(.scratch의 작업 사본 · 참조 저장소)를 디스크에서 훑고 그 경로를 전부 check-ignore에 넘기면 무시 파일 40만 개 저장소에서 lint 한 번이 140초였다(커밋마다 index.lock을 그만큼 쥔다).
 *  walk와 맞춘 것: node_modules 마디는 뺀다 · 작업 트리에서 지운 추적 파일은 뺀다(lstat — 링크는 walk처럼 파일 하나) · 폴더로 나오는 항목(무시되지 않은 중첩 저장소 x/)은 그 안을 walk + gitIgnored.
 *  다른 것 하나: gitlink(submodule · 실수로 넣은 내장 저장소) 안은 그 저장소의 목록으로 — 전에는 check-ignore가 submodule 안 경로에서 128로 멈춰 무시 파일까지 검사했다(리뷰 #73 R2).
 *  git 저장소가 아니거나 git이 없으면 walk 전부(gitIgnored가 빈 집합이던 것과 같다) */
export function repoFiles(root) {
  let list; try { list = gitPaths(root, ['ls-files', '--cached', '--others', '--exclude-standard'], { quiet: true }); } catch { return walk(root); }
  let links; try { links = new Set(gitPaths(root, ['ls-files', '--stage'], { quiet: true }).filter((x) => x.startsWith('160000 ')).map((x) => x.slice(x.indexOf('\t') + 1))); } catch { links = new Set(); }
  const out = new Set(); const seen = new Set(); const nested = [];
  for (const raw of list) {
    const r = raw.replace(/\/$/, ''); if (!r || seen.has(r)) continue; seen.add(r);   // 충돌 중인 파일은 단계마다 한 줄씩 나온다
    const parts = r.split('/'); if (parts.includes('node_modules')) continue;
    const abs = join(root, ...parts); const st = lstatSync(abs, { throwIfNoEntry: false }); if (!st) continue;
    if (!st.isDirectory()) { out.add(abs); continue; }
    // gitlink는 그 저장소의 무시 규칙으로 — 바깥 check-ignore 묶음에 섞으면 「is in submodule」(128)로 묶음 전체가 무시 판정을 잃는다 · 체크아웃이 없으면 walk 전부
    if (links.has(r)) { for (const f of existsSync(join(abs, '.git')) ? repoFiles(abs) : walk(abs)) out.add(f); continue; }
    walk(abs, nested);   // 무시되지 않은 중첩 저장소 · 추적 파일 자리에 생긴 같은 이름 폴더(그 안 파일이 목록에도 나온다 — Set으로 한 번만 · 리뷰 #73 R1)
  }
  if (nested.length) { const ign = gitIgnored(root, nested); for (const f of nested) if (!ign.has(relative(root, f).split(sep).join('/'))) out.add(f); }
  return [...out];
}
/** `<ref>:<경로>` 여러 개의 본문을 git 한 번(cat-file --batch)으로 — [본문 문자열 | null(없음 · blob 아님)]. 기록마다 git show를 띄우면 fdr 브랜치 226개 저장소에서 19초였다.
 *  응답은 머리 줄(<oid> <type> <size> | <이름> missing)의 바이트 수로 자른다 — 본문의 줄바꿈 · 여러 바이트 글자에 흔들리지 않게. 묶음이 실패하면 하나씩 git show(전과 같은 값) */
function catBlobs(root, specs) {
  if (!specs.length) return [];
  const one = () => specs.map((s) => { try { return runGit(root, ['show', s], { quiet: true, raw: true }); } catch { return null; } });
  if (specs.some((s) => /[\r\n]/.test(s))) return one();   // 이름에 줄바꿈이면 묶음 입력 줄이 갈린다
  let buf; try { buf = runGit(root, ['cat-file', '--batch'], { input: specs.join('\n') + '\n', quiet: true, raw: true, encoding: null }); } catch { return one(); }
  const out = []; let at = 0;
  for (let k = 0; k < specs.length; k++) {
    const nl = buf.indexOf(0x0a, at); if (nl < 0) return one();
    const m = buf.toString('utf8', at, nl).match(/^[0-9a-f]+ (\w+) (\d+)$/); at = nl + 1;
    if (!m) { out.push(null); continue; }   // missing · ambiguous …
    const size = Number(m[2]); out.push(m[1] === 'blob' ? buf.toString('utf8', at, at + size) : null); at += size + 1;   // 본문 뒤 줄바꿈 하나
  }
  return out;
}
const FM = /^---\r?\n([\s\S]*?)\r?\n---/;
/** ⑭ 기록 머리 — manifest.yaml이 있으면 그것, 없으면 fdr.md 머리말. 둘 다 없으면 undefined(fdr.md가 있고 머리말이 없어도 undefined) */
const branchHead = (manifest, fdr) => manifest ?? (fdr || '').match(FM)?.[1];
/** 기록의 본문 파일: 단일 .md 또는 폴더의 대표 파일 */
function recordMain(p) {
  if (!statSync(p).isDirectory()) return p;
  for (const f of ['manifest.yaml', 'fdr.md', 'rfc.md', 'request.md', 'brief.md', 'retro.md', '01-spec.md']) if (existsSync(join(p, f))) return join(p, f);
  return null;
}

/** ⑤ 기록의 머리 영역 — 머리말(---…---)이 있으면 그 블록 + 뒤 15줄, 없으면 앞 20줄.
 *  글자 수(앞 800자)로 자르면 scope 주석이 긴 머리말 뒤의 작성 줄을 놓친다 · 본문 깊은 곳의 「작성:」은 머리로 치지 않는다. */
export function recordHead(text) {
  const lines = String(text).split(/\r?\n/);
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) return lines.slice(0, end + 16).join('\n'); }
  return lines.slice(0, 20).join('\n');
}

/** ⑭ 기록 머리(manifest.yaml 또는 fdr.md 머리말)의 scope 목록 */
const scopeOf = (head) => { const m = String(head).match(/^scope:\s*\[([^\]]*)\]/m); return m ? m[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : []; };
/** ⑭ O43 — fdr/* 브랜치 쪽 기록의 scope [{ id, scope, from, closed, base }](base — 기록 머리의 병합 대상 · 없으면 ''). root가 git 최상위가 아니면(하위 폴더 · git 밖) [] */
export function fdrBranchScopes(root) {
  // git은 인자 배열로(셸 없음) — 브랜치 이름은 남이 push한 값이다. `fdr/$(…)/fdr/FDR-…` 같은 ref가 셸로 들어가 명령이 되던 길(리뷰 #30 보안 P1)
  const gitRun = (...args) => { try { return runGit(root, ['-c', 'core.quotepath=false', ...args], { quiet: true, raw: true }); } catch { return null; } };
  const top = gitRun('rev-parse', '--show-toplevel'); if (!top || resolve(top.trim()).toLowerCase() !== resolve(root).toLowerCase()) return [];
  const cur = (gitRun('branch', '--show-current') || '').trim();
  const refs = (gitRun('for-each-ref', '--format=%(refname)', 'refs/heads/fdr/', 'refs/remotes/origin/fdr/') || '').split('\n').filter(Boolean);
  const out = new Map(); const cand = [];
  for (const ref of refs) {
    const id = (ref.match(/^refs\/(?:heads|remotes\/origin)\/fdr\/(FDR-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*)$/) || [])[1]; if (!id || `fdr/${id}` === cur) continue;   // ref 이름 전체를 엄격히 — 끝만 맞는 이상한 ref는 버린다
    cand.push({ ref, id });
  }
  const body = catBlobs(root, cand.flatMap(({ ref, id }) => [`${ref}:docs/features/${id}/manifest.yaml`, `${ref}:docs/features/${id}/fdr.md`]));
  for (const [k, { ref, id }] of cand.entries()) {
    const local = ref.startsWith('refs/heads/'); if (out.has(id) && !local) continue;   // 로컬 브랜치가 원격보다 앞선다
    const head = branchHead(body[2 * k], body[2 * k + 1]);
    if (head == null) continue;
    out.set(id, { id, scope: scopeOf(head), from: `브랜치 ${local ? '' : 'origin/'}fdr/${id}`, closed: CLOSED(head), base: recordBaseRaw(head) });
  }
  return [...out.values()];
}
/** ⑭ O63 — 남의 기록 상태는 base 쪽 것이 앞선다: 옛 main 위 브랜치에서는 이미 main에서 shipped가 된 FDR이 in-progress 사본으로 남아 그 브랜치 커밋을 「scope 겹침」으로 막았다.
 *  ids 중 base(work.base · 로컬과 origin/ 둘 다)에서 shipped · closed · abandoned인 것의 Set. 지금 체크아웃한 브랜치의 FDR은 묻지 않는다(자기 기록은 작업 트리 그대로).
 *  targets(id → 그 FDR의 병합 대상) — 격리 브랜치(기록 머리 base:)로 가는 FDR은 거기서 닫힌다: **자기 대상 브랜치**에서 shipped면 옛 사본이 in-progress여도 뺀다.
 *  남의 대상 브랜치에 있는 닫힌 사본은 보지 않는다(무관한 FDR이 base:를 적었다고 main으로 가는 FDR이 겹침에서 빠지면 안 된다 — #74 리뷰 F2) */
export function baseClosedFdrs(root, ids, base = 'main', targets = {}) {
  const gitRun = (...args) => { try { return runGit(root, args, { quiet: true, raw: true }); } catch { return null; } };
  const top = gitRun('rev-parse', '--show-toplevel'); if (!top || resolve(top.trim()).toLowerCase() !== resolve(root).toLowerCase()) return new Set();
  if (!SAFE_REF.test(base)) return new Set();
  const cur = (gitRun('branch', '--show-current') || '').trim(); const out = new Set();
  const seen = new Map(); const refsOf = (b) => { if (!seen.has(b)) seen.set(b, SAFE_REF.test(b) ? [`refs/heads/${b}`, `refs/remotes/origin/${b}`].filter((r) => gitRun('rev-parse', '-q', '--verify', r)) : []); return seen.get(b); };
  const cand = ids.filter((id) => /^FDR-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && `fdr/${id}` !== cur).flatMap((id) => [...new Set([base, targets[id] || base])].flatMap(refsOf).map((ref) => ({ id, ref })));
  const body = catBlobs(root, cand.flatMap(({ ref, id }) => [`${ref}:docs/features/${id}/manifest.yaml`, `${ref}:docs/features/${id}/fdr.md`]));
  for (const [k, { id }] of cand.entries()) { const head = branchHead(body[2 * k], body[2 * k + 1]); if (head && CLOSED(head)) out.add(id); }   // work.base · 자기 대상 가운데 하나에서라도 닫혔으면
  return out;
}

/** ⑭ 두 scope 패턴을 함께 만족하는 경로가 있는가. check-branch-record globRe와 같은 뜻:
 *  `*` · `?`는 한 마디 안(`/`를 넘지 않음) · `**`는 여러 마디 · 폴더 꼴 패턴은 자기 아래 경로도 덮는다(끝에 `/**`가 붙은 것처럼).
 *  마지막 마디가 **알려진 파일 확장자**(`a.css` · `*.ts`)면 아래를 덮지 않는다 — 있을 수 없는 `a.css/x.ts` 때문에 겹친다고 보지 않게.
 *  확장자가 목록에 없는 점(`packages/lib.v2` · `docs/specs/chat.v1`)과 끝이 `/`인 패턴은 폴더다 — 모르면 겹침 쪽으로(진짜 겹침을 놓치지 않게 · 리뷰 #22 P2). */
const FILE_EXT = new Set('ts tsx mts cts js jsx mjs cjs json jsonc md mdx txt css scss sass less html htm vue svelte astro yaml yml toml ini cfg conf env xml svg png jpg jpeg gif webp ico bmp pdf csv tsv sql py pyi rb go rs java kt kts swift c h cc cpp hpp cs fs php pl lua dart scala sh bash zsh ps1 psm1 bat cmd lock wasm map snap ipynb proto graphql gql'.split(' '));
export function scopeOverlap(a, b) {
  const isFile = (s) => s !== '**' && FILE_EXT.has((s.match(/[^.]\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase());
  const segs = (g) => { const raw = String(g).replace(/\\/g, '/'); const dir = /\/$/.test(raw); const x = raw.replace(/\/+$/, '').split('/').filter(Boolean).map((s) => (s === '**' ? s : s.replace(/\*+/g, '*'))); return x.length && !dir && isFile(x[x.length - 1]) ? x : [...x, '**']; };
  const A = segs(a), B = segs(b);
  const seg = (x, y) => {   // 한 마디 glob 둘(* ?)이 같은 이름을 함께 만족하는가
    const m = new Map(); const go = (i, j) => { const k = i * 1000 + j; if (m.has(k)) return m.get(k); let r;
      if (i === x.length && j === y.length) r = true;
      else if (x[i] === '*' && (go(i + 1, j) || (j < y.length && go(i, j + 1)))) r = true;
      else if (y[j] === '*' && (go(i, j + 1) || (i < x.length && go(i + 1, j)))) r = true;
      else r = i < x.length && j < y.length && x[i] !== '*' && y[j] !== '*' && (x[i] === y[j] || x[i] === '?' || y[j] === '?') && go(i + 1, j + 1);
      m.set(k, r); return r; };
    return go(0, 0);
  };
  const m = new Map(); const go = (i, j) => { const k = i * 1000 + j; if (m.has(k)) return m.get(k); let r = false;
    if (i === A.length && j === B.length) r = true;
    else if (A[i] === '**' && (go(i + 1, j) || (j < B.length && go(i, j + 1)))) r = true;
    else if (B[j] === '**' && (go(i, j + 1) || (i < A.length && go(i + 1, j)))) r = true;
    else if (i < A.length && j < B.length && A[i] !== '**' && B[j] !== '**') r = seg(A[i], B[j]) && go(i + 1, j + 1);
    m.set(k, r); return r; };
  return go(0, 0);
}

/** ㉗ 보이지 않는 날 문자 — [{ text, warn }]. git이 무시하는 파일 · 2MB 넘는 파일 · UTF-8 아닌 파일은 보지 않는다.
 *  docs 아래 evidence 폴더의 원문은 역사라 경고(warn)만 · 그 밖(제품 소스 · 시험 · 문서 본문)은 gate(#57 리뷰 · PM 결정).
 *  한계: TEXT_EXT 밖 확장자(이름 없는 설정 파일 등)는 보지 않는다. 판정은 코드포인트 숫자로 — 소스에 그 문자의 이스케이프 글자도 두지 않는다 */
const INV_RANGES = [
  [0x0080, 0x009f, 'C1 제어'], [0x061c, 0x061c, 'bidi 제어(ALM)'], [0x200b, 0x200d, '너비 0'], [0x200e, 0x200f, 'bidi 제어(LRM · RLM)'],
  [0x2028, 0x2029, '줄 · 문단 구분'], [0x202a, 0x202e, 'bidi 제어'], [0x2060, 0x2064, '너비 0(단어 결합 · 보이지 않는 연산자)'], [0x2066, 0x2069, 'bidi 제어'],
  [0xfe00, 0xfe0f, '변형 선택자'], [0xfeff, 0xfeff, '줄 중간 BOM'], [0xe0000, 0xe007f, '태그 문자'], [0xe0100, 0xe01ef, '변형 선택자'],
];
const invKind = (cp) => { for (const [a, b, name] of INV_RANGES) if (cp >= a && cp <= b) return name; return ''; };
const isPicto = (ch) => /\p{Extended_Pictographic}/u.test(ch);
const isVS = (cp) => (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef);
const isSkin = (cp) => cp >= 0x1f3fb && cp <= 0x1f3ff;
/** 한 줄에서 정상 쓰임은 빼고 날 문자 [{ col, cp, kind }] — 정상: 이모지 사이 ZWJ · 보이는 글자 바로 뒤 변형 선택자 하나 · 깃발(U+1F3F4) 태그 열(끝 U+E007F) */
export function invisibleInLine(line) {
  const cps = Array.from(line); const out = [];
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i].codePointAt(0); const kind = invKind(cp); if (!kind) continue;
    const prev = i > 0 ? cps[i - 1] : ''; const prevCp = prev ? prev.codePointAt(0) : -1;
    if (cp === 0x200d) {   // 이모지 ZWJ 열(👨\u200D👩\u200D👧) — 앞뒤가 그림 문자(앞은 변형 선택자 · 피부색 뒤여도)
      let j = i - 1; while (j >= 0 && (isVS(cps[j].codePointAt(0)) || isSkin(cps[j].codePointAt(0)))) j--;
      if (j >= 0 && isPicto(cps[j]) && i + 1 < cps.length && isPicto(cps[i + 1])) continue;
    }
    if (isVS(cp) && prev && !invKind(prevCp) && !/\s/.test(prev)) continue;   // ❤️ · 1️⃣ — 보이는 글자 뒤 하나만(연속 · 줄 앞 · 공백 뒤는 날 문자 — 변형 선택자로 숨긴 글)
    if (cp >= 0xe0020 && cp <= 0xe007f) {   // 깃발 태그 열 🏴 + 태그 … + U+E007F
      let j = i; while (j > 0 && cps[j - 1].codePointAt(0) >= 0xe0020 && cps[j - 1].codePointAt(0) <= 0xe007e) j--;
      let e = i; while (e < cps.length && cps[e].codePointAt(0) >= 0xe0020 && cps[e].codePointAt(0) <= 0xe007e) e++;
      if (j > 0 && cps[j - 1].codePointAt(0) === 0x1f3f4 && e < cps.length && cps[e].codePointAt(0) === 0xe007f && e - j <= 7) continue;
      if (cp === 0xe007f && j > 0 && cps[j - 1].codePointAt(0) === 0x1f3f4) continue;
    }
    out.push({ col: i + 1, cp, kind });
  }
  return out;
}
const TEXT_EXT = /\.(md|markdown|txt|ya?ml|json|jsonl|toml|ini|cfg|conf|m?js|cjs|jsx|ts|tsx|mts|cts|css|scss|less|html?|vue|svelte|xml|svg|sh|bash|ps1|psm1|bat|cmd|py|rb|go|rs|java|kt|kts|cs|cpp|cc|c|h|hpp|swift|php|sql|gradle|properties|env\.example)$/i;
const EVIDENCE = /^docs\/(?:.*\/)?evidence\//;
const RUNNABLE = /\.(m?js|cjs|ts|mts|cts|sh|bash|ps1|psm1|bat|cmd|py|rb)(\.txt)?$/i;
export function invisibleChars(root, all = repoFiles(root)) {
  const files = all.filter((f) => TEXT_EXT.test(f)); const out = [];
  for (const f of files) {
    const rel = relative(root, f).split(sep).join('/');
    let b; try { b = readFileSync(f); } catch { continue; } if (b.length > 2 * 1024 * 1024) continue;
    let t; try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { continue; }   // TextDecoder는 파일 첫 BOM을 벗긴다 — 첫 BOM은 ①의 몫
    const hits = [];
    t.split('\n').forEach((line, i) => { for (const h of invisibleInLine(line)) hits.push(`${rel}:${i + 1}:U+${h.cp.toString(16).toUpperCase().padStart(4, '0')}(${h.kind})`); });
    if (!hits.length) continue;
    const warn = EVIDENCE.test(rel);
    const tail = warn ? (RUNNABLE.test(rel) ? ' — 증거 원문이라 막지 않는다 · 실행하는 스크립트면 실행 전 확인' : ' — 증거 원문이라 막지 않는다') : ' — 보이는 글과 다르게 읽힌다';
    out.push({ warn, text: `보이지 않는 문자: ${hits.slice(0, 3).join(' · ')}${hits.length > 3 ? ` · 외 ${hits.length - 3}곳` : ''}${tail}(㉗ · O73). 문자가 필요하면 이스케이프 글자로 적는다` });
  }
  return out;
}

export function lint(root) {
  const problems = []; const warnings = []; problems.warnings = warnings;   // warnings — 막지 않는 보고(⑩ 이행 전 shipped). 배열에 붙여 두어 부르는 쪽(배열로 쓰는 곳)은 그대로
  // ① BOM — git이 무시하는 파일(받은 자료·로컬 비밀·.worktrees/ 등)은 저장소에 들어가지 않으니 보지 않는다(ADR-261109-lint-bom-gitignored)
  const all = repoFiles(root);   // ①·㉗이 같은 목록을 나눠 쓴다
  for (const f of all.filter((f) => /\.(md|yaml|yml|json|mjs)$/.test(f))) {
    const b = readFileSync(f); if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) problems.push(`BOM: ${relative(root, f)}`);
  }
  // ㉗ 보이지 않는 날 문자 — 추적 텍스트 파일에 bidi 제어(U+202A–202E · U+2066–2069) · 너비 0(U+200B–200D) · 줄 중간 BOM(U+FEFF) · C1 제어(U+0080–009F)가
  //   들어가면 보이는 글과 실행되는 글이 달라진다(Trojan Source 꼴). 실측: 도구가 \uXXXX 이스케이프를 날 문자로 바꿔 시험 파일 11곳에 넣었다(O73).
  //   파일 첫 BOM은 ①이 본다 · 문서에 이스케이프(\u202E)로 적은 것은 날 문자가 아니라 통과
  for (const x of invisibleChars(root, all)) (x.warn ? warnings : problems).push(x.text);   // docs 아래 evidence 폴더 원문은 경고만
  // ② 도구 참조 vs 카탈로그
  const catalog = rd(join(root, '.harness', 'catalog.yaml'));
  const active = new Set([...catalog.matchAll(/^\s*-\s*name:\s*(\S+)[\s\S]*?status:\s*(\S+)/gm)].filter((m) => m[2] === 'active').map((m) => m[1]));
  const ruleText = RULE_FILES.map((f) => rd(join(root, f))).join('\n') + ['.claude/rules', '.harness/runbooks', 'rules/runbooks'].flatMap((d) => walk(join(root, d))).map((f) => rd(f)).join('\n');
  // 코어 도구(.harness/scripts/…)는 카탈로그 active여야 하고, 프로젝트 도구(루트 scripts/…)는 파일이 실재하면 된다(프로젝트 소유 — 카탈로그는 코어 사본)
  for (const m of ruleText.matchAll(/(?:(\.harness\/)|(?<![\w./-]))scripts\/([a-z0-9-]+\.mjs)/g)) {   // mockups/scripts/… 처럼 다른 폴더 아래 scripts/는 대상 아님
    const core = Boolean(m[1]); const name = m[2];
    if (core ? !active.has(name) : !(existsSync(join(root, 'scripts', name)) || active.has(name))) problems.push(core ? `카탈로그에 active가 아닌 도구 참조: .harness/scripts/${name}` : `규칙이 참조하는 프로젝트 도구가 없다: scripts/${name}`);
  }
  // ③ 예산
  const budget = Number(yamlScalar(rd(join(root, 'harness.yaml')), 'always_on_kb') || 25);
  const kb = RULE_FILES.reduce((s, f) => s + (existsSync(join(root, f)) ? statSync(join(root, f)).size : 0), 0) / 1024;
  // 파일별로 — 코어(HARNESS.md · sync-core가 덮음)와 프로젝트 쪽(AGENTS · product · CLAUDE)을 나눠 보여야 어디를 줄일지 안다(실증 O54)
  const parts = RULE_FILES.filter((f) => existsSync(join(root, f))).map((f) => `${f} ${(statSync(join(root, f)).size / 1024).toFixed(1)}`).join(' · ');
  if (kb > budget) problems.push(`상시 규칙 ${kb.toFixed(1)}KB > 예산 ${budget}KB (${parts}) — 프로젝트 쪽(AGENTS.md · rules/product.md)을 줄이거나 런북 · 경로 범위 규칙(.claude/rules paths)으로 옮긴다. 코어가 커져서 넘었으면 템플릿 REP로`);
  // ③-템플릿: 템플릿 저장소(init.mjs + .harness/tiers)는 가장 작은 티어(S) 예산으로도 잰다 — 템플릿 자신은 M이라 코어가 S 예산을 넘어도 몰랐다(v0.4.16에서 코어 19.2KB > S 18KB)
  if (existsSync(join(root, 'init.mjs')) && existsSync(join(root, '.harness', 'tiers', 'S', 'harness.yaml'))) {
    const sBudget = Number(yamlScalar(rd(join(root, '.harness', 'tiers', 'S', 'harness.yaml')), 'always_on_kb') || 0);
    if (sBudget && kb > sBudget) problems.push(`상시 규칙 ${kb.toFixed(1)}KB > S 티어 예산 ${sBudget}KB — 새 S 프로젝트가 첫 커밋부터 막힌다. 코어 문장을 줄이거나 S 예산을 REP로 올린다`);
    // 여유: 프로젝트는 AGENTS.md · product.md에 자기 규칙을 더한다 — 템플릿이 S 예산에 딱 맞으면 sync-core만으로 기존 프로젝트가 막힌다(실증 O54: 코어 0.2KB 증가로 22.1KB > 22KB)
    else if (sBudget && kb > sBudget - TEMPLATE_HEADROOM_KB) problems.push(`상시 규칙 ${kb.toFixed(1)}KB — S 티어 예산 ${sBudget}KB에서 프로젝트 몫 여유 ${TEMPLATE_HEADROOM_KB}KB를 남기지 않는다(${parts}). 코어 문장을 런북으로 옮긴다`);
  }
  // ④ 중복 문장
  const seen = new Map();
  for (const f of RULE_FILES) for (const line of rd(join(root, f)).split('\n')) {
    const n = line.replace(/[`*_#>|\-\s]/g, '');
    if (n.length < 16 || /^\|?-+/.test(line)) continue;
    if (seen.has(n) && seen.get(n) !== f) problems.push(`중복 문장 ${seen.get(n)} ↔ ${f}: ${line.trim().slice(0, 40)}…`);
    seen.set(n, f);
  }
  // ⑤ 귀속 — 기록 전부 (자리는 lib/records.mjs)
  const records = listRecords(root);
  // 담당 — ID 날짜가 시작일부터인 기록. 협업 저장소 종류(MTG)는 대상이 아니다. standard FDR은 작성 줄이 01-spec.md에 있다(ci가 작성자를 읽는 자리)
  const ownerFromRaw = yamlScalar(rd(join(root, 'harness.yaml')), 'owner_from').replace(/["']/g, '');
  if (ownerFromRaw && !/^\d{6}$/.test(ownerFromRaw)) problems.push(`harness.yaml ids.owner_from(${ownerFromRaw})은 YYMMDD 여섯 자리 — 담당 검사 시작일`);
  const ownerFrom = /^\d{6}$/.test(ownerFromRaw) ? ownerFromRaw : OWNER_FROM;
  for (const r of records) {
    const m = recordMain(r.path);
    if (!m) { problems.push(`기록 본문 없음: ${r.dir}/${r.name}`); continue; }
    // standard·full FDR은 작성 줄이 01-spec.md에 있다(new-doc이 쓰는 자리 · ci가 작성자를 읽는 자리) — manifest.yaml에서 찾지 않는다
    const spec = join(r.path, '01-spec.md'); const om = /manifest\.yaml$/.test(m) && existsSync(spec) ? spec : m;
    const head = recordHead(rd(om));
    if (!/작성[:：]/.test(head)) { problems.push(`귀속 머리 없음: ${relative(root, om).split(sep).join("/")}`); continue; }
    const day = (r.name.match(/^[A-Z]+-(\d{6})-/) || [])[1];
    if (!day || day < ownerFrom || /^MTG-/.test(r.name)) continue;
    if (!OWNER_RE.test(head)) problems.push(`담당 없음: ${relative(root, om).split(sep).join("/")} — 작성 줄은 「<에이전트(모델)> · 담당 <사람> · <날짜>」(new-doc.mjs가 git user.name으로 넣는다 · 시작일은 harness.yaml ids.owner_from)`);
  }
  // ⑥ 생성물 표식
  for (const f of walk(join(root, 'docs')).filter((f) => /\.generated\.md$/.test(f))) if (!/생성물|generated/i.test(rd(f).slice(0, 300))) problems.push(`생성물 표식 없음: ${relative(root, f)}`);
  // ⑦ 스크립트 카탈로그 등재
  const sdir = join(root, '.harness', 'scripts');
  if (existsSync(sdir)) for (const f of readdirSync(sdir)) if (f.endsWith('.mjs') && !active.has(f)) problems.push(`카탈로그 미등재 스크립트: .harness/scripts/${f} — 임시면 .scratch/, 영구면 .harness/catalog.yaml 등재`);
  // ⑧ 중첩 참조 저장소
  const git = (args) => runGit(root, args, { quiet: true, raw: true });   // 인자 배열(셸 없음 — references 경로는 저장소 내용)
  let isGit = false; try { git(['rev-parse', '--show-toplevel']); isGit = true; } catch { /* git 밖 */ }
  if (isGit) for (const r of parseReferences(rd(join(root, 'harness.yaml')))) {
    if (String(r.embedded) === 'true') continue;   // 개발 저장소 안에 두기로 한 참조(목업 embedded) — 추적이 정상
    const rel = relative(root, resolve(root, r.path));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    try { git(['check-ignore', '-q', '--', rel]); } catch { problems.push(`참조 저장소 ${r.path}가 .gitignore에 없다 — 중첩 체크아웃은 개발 저장소가 추적하면 안 된다`); }
    try { if (git(['ls-files', '--', rel]).trim()) problems.push(`참조 저장소 ${r.path}의 파일이 개발 저장소에 추적되고 있다 — git rm --cached`); } catch { /* */ }
  }
  // ㉑ 읽기 전용 참조 저장소의 오염 — 별도 git이라 개발 저장소 게이트가 못 보고, 훅은 런타임마다 있거나 없고 셸 문자열(node -e 등)을 놓친다. 상태 자체가 런타임과 무관한 하한(ADR-261130-runtime-neutral-gates)
  for (const d of dirtyReadOnlyRefs(root, rd(join(root, 'harness.yaml')))) problems.push(`참조 저장소 ${d.path}에 고친 흔적 ${d.count}건(${d.sample.join(' · ')}) — 읽기 전용이다. 확인 git -C "${d.path}" status · 되돌리기 git -C "${d.path}" restore . && git -C "${d.path}" clean -fd · 고칠 게 있으면 그 저장소 담당에게`);
  // ㉒ 템플릿 저장소(init.mjs + .harness/tiers — check-branch-record templateRep과 같은 판별)의 기록 폴더에는 README.md만 — 템플릿 docs/는 새 프로젝트로 그대로 복사된다. 방법론 기록의 정본은 방법론 개발 저장소(HarnessC)
  for (const x of templateRecordProblems(root)) problems.push(x);
  // ㉓ 훅으로 집행되는 카탈로그 항목은 backstop을 적는다(ADR-261130-hook-standard)
  for (const x of catalogHookProblems(catalog)) problems.push(x);
  // ㉔ 외부 명령 구조 게이트 — 코어 스크립트는 child_process를 lib/run.mjs만(예외는 카탈로그 child_process_allow)
  { const core = []; const cw = (d) => { if (!existsSync(d)) return; for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { if (!/selftest|node_modules/.test(e.name)) cw(p); } else if (/\.(mjs|cjs|js)$/.test(e.name)) core.push(p); } };
    cw(join(root, '.harness', 'scripts')); cw(join(root, '.claude', 'hooks')); if (existsSync(join(root, 'init.mjs'))) core.push(join(root, 'init.mjs'));
    const allow = childProcessAllow(catalog);
    for (const p of core) problems.push(...childProcessProblems(readFileSync(p, 'utf8'), relative(root, p).split(sep).join('/'), allow));
    // ㉕ 날짜는 lib/dates.mjs 한 곳(로컬) — 코어 스크립트가 toISOString()을 잘라(slice · substring · substr · split('T') · match · replace …) 날짜를 만들면 UTC가 섞인다(실증 O53 · 리뷰 P2)
    for (const p of core) { const rel = relative(root, p).split(sep).join('/'); if (/lib\/dates\.mjs$/.test(rel)) continue; readFileSync(p, 'utf8').split(/\r?\n/).forEach((l, i) => { if (/toISOString\(\)\s*\.\s*(slice|substring|substr|split|match|replace|padStart|at)\s*\(/.test(l) && !/^\s*(\/\/|\*)/.test(l)) problems.push(`날짜를 UTC로 자름: ${rel}:${i + 1} — lib/dates.mjs의 localDate() · localYymmdd()로(㉕)`); }); }
    // ㉖ git 경로 목록을 줄 단위로 읽지 않는다 — " \ 제어 문자 든 이름은 core.quotepath=false여도 C 꼴로 감싸져 다른 이름이 된다(실증 O57 · 리눅스 CI). gitPaths(-z) 또는 unquotePath로
    for (const p of core) { const rel = relative(root, p).split(sep).join('/'); if (/lib\/run\.mjs$/.test(rel)) continue; readFileSync(p, 'utf8').split(/\r?\n/).forEach((l, i) => { if (/['"](--name-only|--name-status|ls-files|--porcelain|diff-tree)['"]/.test(l) && /split\(\s*['"]\\n['"]\s*\)/.test(l) && !/['"]-z['"]|unquotePath|gitPaths/.test(l) && !/^\s*(\/\/|\*)/.test(l)) problems.push(`git 경로를 줄 단위로 읽음: ${rel}:${i + 1} — lib/run.mjs gitPaths(-z) 또는 unquotePath로(㉖)`); }); } }
  // ⑳ 로컬 생성 인덱스 — 추적·미등재면 위반(옮기는 명령을 같이 보인다). 검사 본체는 build-index --self-test가 임시 git 저장소로 시험한다(이 self-test 표본은 git 밖)
  for (const x of localIndexProblems(root)) problems.push(x);
  // ⑨ human-run 큐(HR-)의 axis
  const axes = new Set([...rd(join(root, 'rules', 'human-only.yaml')).matchAll(/^\s*-\s*id:\s*(\S+)/gm)].map((m) => m[1]));
  const qdir = join(root, 'docs', 'queue');
  if (existsSync(qdir)) for (const f of readdirSync(qdir).filter((f) => /^HR-.*\.md$/.test(f))) {
    const axis = yamlScalar(frontmatter(rd(join(qdir, f))), 'axis');
    if (!axis) problems.push(`human-run 큐에 axis 없음: docs/queue/${f} — rules/human-only.yaml 축 ID 필수`);
    else if (!axes.has(axis)) problems.push(`human-run 큐의 axis(${axis})가 rules/human-only.yaml에 없다: docs/queue/${f} — 등록(REP) 또는 에이전트가 한다`);
  }
  // ⑩ closed FDR — 스펙 병합 흔적 또는 이름 있는 델타가 없고 「스펙 영향 없음: 사유」가 있는 기록 + RUN 증거.
  //   shipped FDR(O72) — §1 델타가 있으면 스펙 병합 흔적 또는 「스펙 영향 없음: 사유」.
  //   이행: harness.yaml specs.enforce_from(YYMMDD)보다 ID 날짜가 앞선 shipped는 경고(report)로만 센다 — 없으면 전부 gate(새 프로젝트 기본)
  const enforceFrom = enforceFromOf(rd(join(root, 'harness.yaml')));
  if (enforceFrom && !/^\d{6}$/.test(enforceFrom)) problems.push(`harness.yaml specs.enforce_from(${enforceFrom})은 YYMMDD 여섯 자리 — 스펙 병합 검사(⑩) 시작일`);
  else if (futureEnforce(enforceFrom)) problems.push(`harness.yaml specs.enforce_from(${enforceFrom})이 오늘(${localYymmdd()})보다 뒤 — 미래 날짜로 스펙 병합 gate를 끌 수 없다(오늘로 본다 · #53 리뷰 P2)`);
  for (const r of records.filter((r) => /^FDR-/.test(r.name) && statSync(r.path).isDirectory())) {
    const dir = r.path; const n = r.name;
    const isStd = existsSync(join(dir, 'manifest.yaml'));
    const head = isStd ? rd(join(dir, 'manifest.yaml')) : frontmatter(rd(join(dir, 'fdr.md')));
    if (statusLines(head).length > 1) problems.push(`${n}: status 키가 ${statusLines(head).length}번 — 하나만 둔다(읽는 쪽마다 다른 값을 볼 수 있다 · #50 리뷰 P3)`);
    if (statusOf(head) === 'shipped') {
      // 기록 ID의 정본은 폴더 이름 — 날짜 · 판정은 폴더에서. 머리말 id가 다르면 그 자체가 위반(id만 옛 날짜로 고쳐 면제받던 길 · #53 리뷰 P2)
      const hid = yamlScalar(head, 'id').replace(/^["']|["']$/g, ''); if (hid && hid !== n) problems.push(`FDR ${n}: 머리말 id(${hid})가 폴더 이름과 다르다 — 기록 ID는 폴더 이름이 정본`);
      const m = specMergeProblem(root, dir, n);
      if (m) (beforeEnforce(n, enforceFrom) ? warnings : problems).push(`shipped FDR ${m}`);
      else { const w = specMergeWarning(root, dir, n); if (w) warnings.push(`shipped FDR 이름 ${w}`); }   // 이름 일치는 리뷰 몫 — 기계는 경고(#56 · PM 결정 C)
      continue;
    }
    if (statusOf(head) !== 'closed') continue;
    const id = yamlScalar(head, 'id') || n;
    const specRecord = rd(join(dir, isStd ? '01-spec.md' : 'fdr.md'));
    const closeRecord = isStd ? rd(join(dir, '07-close.md')) : '';
    const noDeltaClosure = specRecord.trim() && !hasDelta(specRecord) && (noSpecImpact(specRecord) || noSpecImpact(closeRecord));
    if (!noDeltaClosure) {
      const cap = yamlScalar(head, 'capability').replace(/^(null|~)$/, '');
      const spec = cap ? rd(join(root, 'docs', 'specs', cap, 'spec.md')) : '';
      if (!cap || !spec) problems.push(`closed FDR ${id}: capability와 docs/specs/<capability>/spec.md가 없다 — 스펙을 병합하거나, 델타가 없으면 「- 스펙 영향 없음: <사유>」를 기록한다`);
      else if (!spec.includes(id)) problems.push(`closed FDR ${id}: docs/specs/${cap}/spec.md에 병합 흔적(${id}) 없음`);
    }
    let hasRun;
    if (isStd) hasRun = walk(join(dir, 'evidence', 'runs')).some((f) => !/\.gitkeep$/.test(f));
    else { const sec = (rd(join(dir, 'fdr.md')).split(/^## 4\. Test[^\n]*$/m)[1] || '').split(/^## /m)[0]; hasRun = sec.split('\n').filter((l) => /^\|/.test(l) && !/^\|[-| ]+\|$/.test(l)).length >= 2; }
    if (!hasRun) problems.push(`closed FDR ${id}: RUN 증거 없음(${isStd ? 'evidence/runs/ 비어 있음' : '§4 Test 표에 행 없음'}) — 미검증 상태로 closed 불가`);
  }
  // ⑪ 핸드오프 상태
  for (const r of records.filter((r) => /^HO-/.test(r.name))) {
    const n = r.name; const req = rd(join(r.path, 'request.md')); const st = mdStatus(req);
    if (!req) problems.push(`핸드오프 ${n}: request.md 없음`);
    else if (!['open', 'taken', 'answered', 'closed'].includes(st)) problems.push(`핸드오프 ${n}: 상태(${st || '없음'})는 open|taken|answered|closed`);
    else if (st === 'closed' && !existsSync(join(r.path, 'result.md'))) problems.push(`핸드오프 ${n}: closed인데 result.md 없음`);
  }
  // ⑫ 코어 무결성 — init-manifest.json core 해시 (템플릿 저장소 자체에는 manifest가 없으므로 건너뜀)
  const mp = join(root, '.harness', 'init-manifest.json');
  if (existsSync(mp)) { try { const m = JSON.parse(rd(mp)); if (m.core) { const now = hashCore(root); for (const f of new Set([...Object.keys(m.core), ...Object.keys(now)])) if (m.core[f] !== now[f]) problems.push(`코어 파일이 템플릿 사본과 다르다: ${f} — 템플릿에서 고치고 node .harness/scripts/sync-core.mjs --from <템플릿>`); } } catch { problems.push('init-manifest.json 파싱 실패'); } }
  // ⑬ 고정 폴더
  const ddir = join(root, 'docs');
  if (existsSync(ddir)) for (const e of readdirSync(ddir, { withFileTypes: true })) if (e.isDirectory() && !DOCS_ALLOW.includes(e.name)) problems.push(`docs/${e.name}/ — docs/ 폴더는 ${DOCS_DIRS.join('·')}뿐이다. 기록은 자기 자리에, 도메인 자료는 specs/ 파일로`);
  const rl = join(root, 'rules');
  if (existsSync(rl)) for (const n of readdirSync(rl)) if (!RULES_ALLOW.includes(n)) problems.push(`rules/${n} — rules/는 ${RULES_ALLOW.slice(0, 4).join('·')}뿐이다. 방법론은 .harness/`);
  // ⑲ work.root_files는 루트 파일만 — 하위 경로(/·\)를 넣으면 그 경로가 제품 경로 판정(scope·⑧)에서 빠진다. check-branch-record도 버리지만 등재 실수를 숨기지 않게 여기서 실패시킨다
  //    work 절을 읽지 못한 값(목록 아님·닫히지 않음 등)도 알린다 — 경고 없이 []가 되면 막힌 원인을 찾기 어렵다. 어느 경로와도 같아질 수 없는 항목(폴더·와일드카드·. ..·구분자 닮은 글자·앞뒤 공백)도 등재 실수라 알린다(면제는 생기지 않는다)
  for (const e of workErrors(root)) problems.push(`harness.yaml work 절: ${e} — HARNESS §11`);
  for (const s of productEntries(root)) if (badProductEntry(s)) problems.push(`work.product(${s || '빈 항목'}) — 저장소 안의 소스 경로·glob만 넣는다(문서·규칙·장치 폴더 · 절대 경로 · .. · \\ 금지). 이 항목은 버려지고, 남는 항목이 없으면 기본 판정(문서·규칙·장치 폴더 밖 전부가 제품 경로)으로 돌아간다 — HARNESS §11`);
  for (const s of rootFileEntries(root)) {
    if (notRootEntry(s)) problems.push(`work.root_files(${s}) — 루트 파일 이름만 넣는다(/·\\ 금지). 하위 경로는 docs·rules 같은 자리나 FDR scope로 — HARNESS §11`);
    else if (/^\.{1,2}$|[*?[\]{}]|^\s|\s$|[\uFF0F\uFF3C\u2215\u2044\u29F8\u29F9]/.test(s)) problems.push(`work.root_files(${s}) — 파일 이름이 아니다(와일드카드·. ..·구분자 닮은 글자·앞뒤 공백). 어느 경로와도 같지 않아 효과가 없다 — HARNESS §11`);
    else if (existsSync(join(root, s)) && statSync(join(root, s)).isDirectory()) problems.push(`work.root_files(${s}) — 폴더다. 루트 파일 이름만 넣는다(폴더 아래는 제품 경로 그대로) — HARNESS §11`);
  }
  // ⑭ 활성 FDR끼리 scope 겹침 — 같은 제품 경로를 두 FDR이 동시에 고치면 서로 덮어쓴다. 생성·린트 시점에 알린다
  //   막는 것은 병합 대상(기록 머리 base: · 없으면 work.base)이 같은 쌍뿐이다 — 대상이 다른 두 FDR은 서로 덮어쓰지 않고, 한 브랜치를 다른 브랜치로 옮기는 날 git 병합 충돌로 드러난다(경고)
  const base = parseWork(rd(join(root, 'harness.yaml'))).values.base || 'main';
  const liveFdrs = [];
  for (const r of records.filter((r) => /^FDR-/.test(r.name) && statSync(r.path).isDirectory())) {
    const n = r.name; const head = rd(join(r.path, 'manifest.yaml')) || frontmatter(rd(join(r.path, 'fdr.md')));
    const risk = yamlScalar(head, 'risk').replace(/^["']|["']$/g, '');   // ⑱ risk 값 — 오타·대문자는 high 검사(ci 사인오프·서브에이전트 거부)를 비켜 갈 수 있다. 비어 있으면 ci가 low로 읽는다(양식은 늘 low로 채운다)
    if (risk && !['low', 'medium', 'high'].includes(risk)) problems.push(`risk 값: ${n}의 risk(${risk})는 low|medium|high(소문자) 중 하나 — HARNESS §4`);
    if (CLOSED(head)) continue;   // shipped = 이미 main에 병합 — 동시 편집 위험이 없다. 겹침은 병합 전(draft·in-progress)끼리만
    liveFdrs.push({ id: n, scope: scopeOf(head), from: '', base: recordBaseRaw(head) });
  }
  // O43 — 브랜치 쪽 scope도 본다: 진행 중 FDR의 scope는 그 브랜치(fdr/<ID>)의 기록에서 먼저 바뀐다. main만 보면 다른 PLAN · FDR이 같은 파일을 넣은 것을 놓친다.
  // 로컬 fdr/* 브랜치(없으면 origin/fdr/*)의 기록이 있으면 그 FDR의 scope로 쓴다(지금 체크아웃한 브랜치의 FDR은 작업 트리 그대로). 이 저장소가 git 최상위일 때만
  for (const b of fdrBranchScopes(root)) { const i = liveFdrs.findIndex((x) => x.id === b.id); if (b.closed) { if (i >= 0) liveFdrs.splice(i, 1); continue; } if (i >= 0) liveFdrs[i] = b; else liveFdrs.push(b); }
  // O63 — base(main · origin/main)에서 이미 shipped · closed인 FDR은 이 브랜치의 옛 사본이 in-progress여도 겹침에서 뺀다(개발자가 매번 main을 merge해야 풀리던 막힘)
  let branch = '';
  try { branch = runGit(root, ['branch', '--show-current'], { quiet: true }); } catch { /* Git 없는 검증에서는 기존 게이트 적용 */ }
  // 자기 FDR · 지금 브랜치 — 브랜치 이름으로 안다. 브랜치가 없는 체크아웃(PR CI)은 HARNESS_CI_HEAD(ci.mjs가 넘긴다)
  const here = branch || process.env.HARNESS_CI_HEAD || '';
  const own = (here.match(/^fdr\/(FDR-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*)$/) || [])[1] || '';
  // 대상 칸의 값은 믿지 않는다(#74 리뷰 F1 · F3) — 대상이 될 수 없는 이름(HEAD · fdr/* · rfc/* · 이름 꼴 아님)과 이 저장소에 없는 브랜치(오타 · 대소문자)는 work.base로 읽고 알린다:
  //   자기 FDR이면 막고(고칠 수 있는 쪽), 남의 FDR이면 경고. 틀린 값이 「대상이 다르다」로 읽혀 main으로 가는 겹침이 경고로 내려가지 않게
  const names = isGit ? branchNames(root) : null;
  for (const x of liveFdrs) {
    const raw = x.base; const t = targetName(raw);
    if (raw && (!t || (t !== base && names && !names.has(t)))) { (x.id === own ? problems : warnings).push(`병합 대상: ${x.id}의 base(${raw})는 ${t ? '이 저장소에 없는 브랜치다(로컬 · origin — 글자 그대로 견준다 · 원격에만 있으면 git fetch)' : '병합 대상이 될 수 없다(HEAD · 다른 기록의 브랜치 fdr/* · rfc/* · 이름 꼴 아님)'} — ${base}로 읽는다. 기록 머리의 base:를 고치거나 지운다`); x.base = base; }
    else x.base = t || base;
  }
  //   격리 브랜치로 가는 FDR은 그 브랜치에서 닫힌다 — ID마다 work.base와 자기 대상 브랜치에서 본다
  const done = baseClosedFdrs(root, liveFdrs.map((x) => x.id), base, Object.fromEntries(liveFdrs.map((x) => [x.id, x.base])));
  for (let i = liveFdrs.length - 1; i >= 0; i--) if (done.has(liveFdrs[i].id)) liveFdrs.splice(i, 1);
  // 막는 자리 — 대상이 같은 쌍을 그 쌍의 FDR 브랜치에서. 병합을 받는 브랜치(work.base · main · 활성 FDR의 대상)에서는 문서 커밋을 막지 않게 경고,
  //   이 브랜치의 FDR이 들지 않은 쌍도 경고(그 쌍은 두 FDR의 브랜치에서 각각 막힌다 — 무관한 FDR의 커밋 · 병합 전 검사까지 세우지 않는다).
  //   자기 FDR을 모르면(plan/* 등 · 머리 이름 없는 분리 체크아웃) 모든 쌍을 막는다. 대상 브랜치를 옮기는 PR(머리가 hold/…)의 CI도 대상 브랜치 위로 본다
  const onTarget = here === base || here === 'main' || liveFdrs.some((x) => x.base === here);
  for (let i = 0; i < liveFdrs.length; i++) for (let j = i + 1; j < liveFdrs.length; j++) for (const a of liveFdrs[i].scope) for (const b of liveFdrs[j].scope) {
    if (!scopeOverlap(a, b)) continue;
    const A = liveFdrs[i], B = liveFdrs[j]; const pair = `scope 겹침: ${A.id}(${a}${A.from ? ` · ${A.from}` : ''}) ↔ ${B.id}(${b}${B.from ? ` · ${B.from}` : ''})`;
    if (A.base !== B.base) warnings.push(`${pair} — 병합 대상이 다르다(${A.base} ↔ ${B.base}): 막지 않는다. 한쪽 브랜치를 다른 쪽으로 옮길 때 병합 충돌로 드러난다`);
    else if (!onTarget && own && A.id !== own && B.id !== own) warnings.push(`${pair} — 이 브랜치의 FDR(${own})이 들지 않은 쌍이라 여기서는 막지 않는다(그 두 브랜치에서 막는다)`);
    else (onTarget ? warnings : problems).push(`${pair} — 공용 경로 담당자를 정하고 선행 변경을 먼저 병합한다`);
  }
  // ⑰ embedded 목업 저장소(references role: mockup, embedded: true)의 자체 게이트를 대신 돈다 — 그 폴더의 scripts/validate.mjs
  for (const r of parseReferences(rd(join(root, 'harness.yaml')))) {
    if (r.role !== 'mockup' || String(r.embedded) !== 'true') continue;
    const v = join(root, r.path, 'scripts', 'validate.mjs');
    if (!existsSync(v)) { problems.push(`목업 게이트 없음: ${r.path}/scripts/validate.mjs — embedded 목업은 harnessC-mockup-template 뼈대여야 한다`); continue; }
    try { runNode(join(root, r.path), [v]); } catch (e) { problems.push(`목업 게이트(${r.path}) 위반: ${String(e.stdout || e.message).trim().split('\n').slice(0, 6).join(' | ')}`); }
  }
  // ⑯ 목업 대조 완료 게이트 — mockup/이 있는 FDR만. 작업 중엔 형식(미커버·유령·전 상태 excluded), shipped·closed면 산출물까지
  for (const r of records.filter((r) => /^FDR-/.test(r.name) && statSync(r.path).isDirectory())) for (const p of checkMockup(root, r.path)) problems.push(`목업 대조 ${r.name}: ${p}`);
  // ⑮ 닫힌 기록에 브랜치·worktree가 남아 있으면 위반 — 수명은 work.mjs finish/gc가 닫는다
  if (isGit) {
    const branches = new Set(git(['branch', '--list', 'fdr/*', 'rfc/*', 'ho/*', 'mtg/*', 'plan/*', 'inc/*', 'retro/*']).split('\n').map((s) => s.replace(/^\*?\s*/, '')).filter(Boolean));
    const wtDir = ((rd(join(root, 'harness.yaml')).match(/^work:[^\n]*\n((?:[ \t]+.*\n?)*)/m) || [])[1] || '').match(/^\s*dir:\s*(\S+)/m)?.[1] || '.worktrees';
    for (const r of records) {
      const n = r.name; const main = recordMain(r.path); const t = main ? rd(main) : '';
      const st = yamlScalar(t, 'status') || mdStatus(t);
      if (!/^(closed|abandoned|concluded)$/i.test(st)) continue;
      const id = n.replace(/\.md$/, ''); const b = `${id.split('-')[0].toLowerCase()}/${id}`;
      if (branches.has(b)) problems.push(`${id}는 ${st}인데 브랜치 ${b}가 남아 있다 — node .harness/scripts/work.mjs gc --apply`);
      if (existsSync(join(root, wtDir, id))) problems.push(`${id}는 ${st}인데 worktree ${wtDir}/${id}가 남아 있다 — work.mjs finish 또는 gc --apply`);
    }
  }
  return problems;
}

if (IS_MAIN && process.argv.includes('--self-test')) {
  const { execSync, execFileSync, spawnSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  // 저장소 밖 표본은 호출한 저장소의 Git 브랜치·제외 설정을 물려받지 않는다.
  const tmp = mkdtempSync(join(tmpdir(), 'harness-lint-selftest-'));
  for (const d of ['.harness', 'rules', 'docs/decisions', 'docs/features', 'docs/handoffs', 'docs/records', 'docs/queue', 'docs/specs/cap', 'docs/extra', 'rules/packs']) mkdirSync(join(tmp, d), { recursive: true });
  // ⑲ 부정: work.root_files에 하위 경로(src/x.ts)·역슬래시·폴더(srcd)·와일드카드·..·전각 구분자, 목록 아닌 값(해석 실패) / 양성: pyproject.toml
  mkdirSync(join(tmp, 'srcd'));
  writeFileSync(join(tmp, 'harness.yaml'), 'budgets:\n  always_on_kb: 1\nreferences:\n  - { path: mockups, role: mockup, mode: read-write, embedded: true }\n  - { path: refro, mode: read-only }\n  - { path: refclean, mode: read-only }\nwork:\n  root_files: [pyproject.toml, src/x.ts, "lib\\\\y.ts", srcd, "*", "..", "a\uFF0Fb", " sp.toml"]\n\n  root_files: oops.toml\n');
  // ㉑ 부정: 읽기 전용 참조(refro)에 미추적 파일 · 양성: 깨끗한 읽기 전용 참조(refclean)는 걸리지 않는다
  for (const n of ['refro', 'refclean']) { execSync(`git init -q ${n}`, { cwd: tmp, stdio: 'ignore' }); writeFileSync(join(tmp, n, 'r'), 'r'); execSync('git add -A', { cwd: join(tmp, n), stdio: 'ignore' }); execSync('git -c user.email=t@t -c user.name=t commit -q -m i', { cwd: join(tmp, n), stdio: 'ignore' }); }   // shell-ok: self-test 임시 저장소 · 고정 값
  writeFileSync(join(tmp, 'refro', 'spike.txt'), 'x');
  // ⑰ 부정: embedded 목업 게이트가 실패(exit 1) — ⑧은 embedded를 건너뛴다(gitignore 요구 없음)
  mkdirSync(join(tmp, 'mockups', 'scripts'), { recursive: true }); writeFileSync(join(tmp, 'mockups', 'scripts', 'validate.mjs'), 'console.log("목업 검사 위반 1건: m/x: 확정본과 다르다"); process.exit(1);\n');
  // ㉔ 부정: 코어 스크립트에 셸 문자열 명령(값을 끼워 넣음) / 양성: 표식 붙은 줄은 면제
  mkdirSync(join(tmp, '.harness', 'scripts'), { recursive: true }); writeFileSync(join(tmp, '.harness', 'scripts', 'zz-date.mjs'), ['export const d = new Date().toISO' + 'String().slice(0, 10);', 'export const e = new Date().toISO' + 'String().substring(0, 10);', "export const g = new Date().toISO" + "String().split('T')[0];", 'export const h = new Date().toISO' + 'String().match(/^[^T]+/)[0];', 'export const ok = new Date().toISO' + 'String();'].join('\n') + '\n'); writeFileSync(join(tmp, '.harness', 'scripts', 'zz-paths.mjs'), ["export const a = (g) => g(['diff', '--name" + "-only', 'x']).split('\\n');", "export const ok = (g) => g(['diff', '-z', '--name" + "-only', 'x']).split('\\0');", ''].join('\n')); writeFileSync(join(tmp, '.harness', 'scripts', 'zz-shell.mjs'), ["import { execSync } from 'node:child" + "_process';", 'export const a = (x) => execSync(`git show ${x}`);', 'export const b = (x) => execSync(`git log ${x}`);   // shell-ok: 시험 표식', ''].join('\n'));   // shell-ok: 이 줄은 ㉔ 시험 픽스처의 글이다
  writeFileSync(join(tmp, '.harness', 'HARNESS.md'), '\uFEFF규칙 본문. node .harness/scripts/ghost.mjs 를 돌린다.\n이 문장은 두 파일에 똑같이 들어가 중복이 된다 예시\n' + 'x'.repeat(1500));
  writeFileSync(join(tmp, 'AGENTS.md'), '이 문장은 두 파일에 똑같이 들어가 중복이 된다 예시\n프로젝트 도구 node scripts/missing-tool.mjs · node scripts/ok-tool.mjs · 목업 node mockups/scripts/validate.mjs\n');
  // ② 프로젝트 도구: 루트 scripts/에 있으면 통과, 없으면 위반 · 다른 폴더 아래 scripts/는 대상 아님
  mkdirSync(join(tmp, 'scripts'), { recursive: true }); writeFileSync(join(tmp, 'scripts', 'ok-tool.mjs'), '');
  writeFileSync(join(tmp, '.harness', 'catalog.yaml'), 'tools:\n  - name: ghost.mjs\n    status: planned\n');
  writeFileSync(join(tmp, 'docs', 'decisions', 'ADR-000000-x.md'), '# 머리에 귀속 없음\n');
  writeFileSync(join(tmp, 'docs', 'records', 'INC-000000-x.md'), '# 머리에 귀속 없음(records)\n');
  // ⑤ 담당 — 부정: 시작일 뒤 기록에 담당 없음 · 담당이 에이전트 앞 / 양성: 담당 있음 · 시작일 앞 기록(위 000000들) · standard FDR은 01-spec.md
  writeFileSync(join(tmp, 'docs', 'decisions', 'ADR-991231-noowner.md'), '# x\n\n- 작성: t (m) · 2099-12-31\n');
  writeFileSync(join(tmp, 'docs', 'decisions', 'ADR-991231-ownerfirst.md'), '# x\n\n- 작성: 담당 kim · t (m) · 2099-12-31\n');
  writeFileSync(join(tmp, 'docs', 'decisions', 'ADR-991231-ownerok.md'), '# x\n\n- 작성: t (m) · 담당 kim · 2099-12-31\n');
  mkdirSync(join(tmp, 'docs', 'features', 'FDR-991231-stdowner'), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', 'FDR-991231-stdowner', 'manifest.yaml'), 'id: FDR-991231-stdowner\nstatus: draft\n작성: t\n'); writeFileSync(join(tmp, 'docs', 'features', 'FDR-991231-stdowner', '01-spec.md'), '# x\n\n- 작성: t (m) · 담당 kim · 2099-12-31\n');
  mkdirSync(join(tmp, 'docs', 'features', 'FDR-991231-stdnoowner'), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', 'FDR-991231-stdnoowner', 'manifest.yaml'), 'id: FDR-991231-stdnoowner\nstatus: draft\n작성: t\n'); writeFileSync(join(tmp, 'docs', 'features', 'FDR-991231-stdnoowner', '01-spec.md'), '# x\n\n- 작성: t (m) · 2099-12-31\n');
  writeFileSync(join(tmp, 'docs', 'X.generated.md'), '# 표식 없음\n');
  writeFileSync(join(tmp, 'rules', 'human-only.yaml'), 'axes:\n  - id: external-account\n');
  writeFileSync(join(tmp, 'docs', 'queue', 'HR-000000-x.md'), '---\nid: HR-000000-x\naxis: real-device\n---\n');
  // ⑩ 부정: lite closed(스펙 없음·RUN 없음) · std closed(스펙 병합됨·RUN 없음) / 양성: ok
  mkdirSync(join(tmp, 'docs', 'features', 'FDR-000000-lite'), { recursive: true }); mkdirSync(join(tmp, 'docs', 'features', 'FDR-000000-std', 'evidence', 'runs'), { recursive: true }); mkdirSync(join(tmp, 'docs', 'features', 'FDR-000000-ok', 'evidence', 'runs'), { recursive: true });
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-lite', 'fdr.md'), '---\nid: FDR-000000-lite\nstatus: closed\ncapability:\n---\n- 작성: t\n## 4. Test\n\n| AC | 계층 | 명령 | RUN | 판정 |\n|---|---|---|---|---|\n\n## 5. Review\n');
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-std', 'manifest.yaml'), 'id: FDR-000000-std\nstatus: closed\ncapability: cap\n작성: t\n');
  // ⑤ standard FDR — 작성 줄은 01-spec.md에 있다(manifest.yaml에는 없다): 양성 FDR-000000-ok · 부정 FDR-000000-noattr(01-spec에도 없다)
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-ok', 'manifest.yaml'), 'id: FDR-000000-ok\nstatus: closed\ncapability: cap\n');
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-ok', '01-spec.md'), '# FDR-000000-ok · Stage spec\n\n- 작성: t · 2026-01-01\n');
  mkdirSync(join(tmp, 'docs', 'features', 'FDR-000000-noattr'), { recursive: true });
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-noattr', 'manifest.yaml'), 'id: FDR-000000-noattr\nstatus: draft\n작성: t\n');
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-noattr', '01-spec.md'), '# FDR-000000-noattr · Stage spec\n');
  writeFileSync(join(tmp, 'docs', 'features', 'FDR-000000-ok', 'evidence', 'runs', 'unit.out'), 'exit 0\n');
  // ⑭ 부정: 활성 FDR 둘의 scope가 겹침 / 양성: 서로소
  //    e(ext/src/*.ts) ↔ g(ext/src/a.ts) 겹침 / e ↔ f(ext/src/judge/**)는 `*`가 `/`를 넘지 않아 서로소
  for (const [id, sc, st = 'in-progress'] of [['FDR-000000-a', 'src/customs/**'], ['FDR-000000-b', 'src/customs/api/*'], ['FDR-000000-c', 'src/report/**'], ['FDR-000000-d', 'src/report/**', 'shipped'], ['FDR-000000-e', 'ext/src/*.ts'], ['FDR-000000-f', 'ext/src/judge/**'], ['FDR-000000-g', 'ext/src/a.ts']]) { mkdirSync(join(tmp, 'docs', 'features', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: ${st}\nscope: [${sc}]\n---\n- 작성: t\n`); }   // d: shipped는 c와 같은 경로여도 겹침 아님
  // ⑤ 양성: 머리말이 800자를 넘어도 그 뒤의 작성 줄은 머리 / 부정: 본문 깊은 곳(머리 밖)에만 작성
  { const id = 'FDR-000000-dupst'; mkdirSync(join(tmp, 'docs', 'features', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: in-progress\nstatus: draft\n---\n\n# ${id}\n\n- 작성: t (m) · 담당 kim · 2000-01-01\n`); }
  { const id = 'FDR-000000-longhead'; mkdirSync(join(tmp, 'docs', 'features', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: shipped\nscope: [src/longhead/**]   # ${'긴 주석 '.repeat(200)}\n---\n\n# ${id}\n\n- 작성: t (m) · 담당 kim · 2000-01-01\n`); }
  writeFileSync(join(tmp, 'docs', 'decisions', 'ADR-000000-bodyonly.md'), `# x\n\n${'본문 줄\n'.repeat(30)}- 작성: t (m) · 2000-01-01\n`);
  // ⑱ 부정: risk 오타·대문자 / 양성: medium(따옴표)
  for (const [id, rk] of [['FDR-000000-rtypo', 'hgih'], ['FDR-000000-rcap', 'High'], ['FDR-000000-rok', '"medium"']]) { mkdirSync(join(tmp, 'docs', 'features', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: shipped\nrisk: ${rk}                 # low | medium | high\n---\n- 작성: t\n`); }
  writeFileSync(join(tmp, 'docs', 'specs', 'cap', 'spec.md'), '# cap\n병합: FDR-000000-std · FDR-000000-ok\n');
  // ⑯ 부정: 확정 목업이 있는 shipped FDR에 대조 기록 없음 / 양성: in-progress는 형식만
  for (const [id, st] of [['FDR-000000-mock', 'shipped'], ['FDR-000000-mockwip', 'in-progress']]) { mkdirSync(join(tmp, 'docs', 'features', id, 'mockup'), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: ${st}\n---\n- 작성: t\n`); writeFileSync(join(tmp, 'docs', 'features', id, 'mockup', 'rev.yaml'), 'rev: 1\nfiles:\n  01-a.html: ' + 'a'.repeat(64) + '\n'); writeFileSync(join(tmp, 'docs', 'features', id, 'mockup', 'diff-scenarios.json'), '[{"state":"01-a.html","path":"/"}]'); }
  // ⑪ 부정: 상태 오기 · closed인데 result 없음 / 양성: answered
  for (const [id, st] of [['HO-000000-bad', 'done'], ['HO-000000-noresult', 'closed'], ['HO-000000-ok', 'answered']]) { mkdirSync(join(tmp, 'docs', 'handoffs', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'handoffs', id, 'request.md'), `# ${id}\n\n- 상태: ${st}\n- 작성: test · 2026-01-01\n`); }
  // ⑫ 부정: manifest 해시와 다른 코어 파일
  writeFileSync(join(tmp, '.harness', 'init-manifest.json'), JSON.stringify({ core: { '.harness/HARNESS.md': 'deadbeef' } }));
  // ⑩ shipped(O72) — §1 델타가 있으면 스펙 병합 흔적 · 「스펙 영향 없음: 사유」 · 이름 없는 양식 머리는 델타 아님 · specs.enforce_from(000002) 앞 ID는 경고만
  writeFileSync(join(tmp, 'harness.yaml'), readFileSync(join(tmp, 'harness.yaml'), 'utf8') + '\nspecs:\n  enforce_from: "000002"\n');
  const DELTA = '## 1. Spec (델타)\n\n### ADDED Requirement: 새 동작\n#### Scenario: x\n\n## 2. Plan\n';
  for (const [id, cap, body] of [['FDR-000003-specnew', 'capnew', DELTA], ['FDR-000003-specnone', 'capnew', DELTA + '- 스펙 영향 없음: 내부 정리 — 동작 바뀜 없음\n'], ['FDR-000003-specok', 'capok', DELTA],
    ['FDR-000003-specempty', 'capnew', '## 1. Spec (델타)\n\n### ADDED Requirement: \n#### Scenario: \n\n## 2. Plan\n'], ['FDR-000001-specold', 'capnew', DELTA], ['FDR-000003-specnocap', '', DELTA],
    ['FDR-000003-spectrace', 'captrace', DELTA], ['FDR-000003-specrm', 'caprm', '## 1. Spec (델타)\n\n### REMOVED Requirement: 옛 동작\n\n## 2. Plan\n'],
    ['FDR-000003-specmerged', 'capmerged', '## 1. Spec (델타)\n\n### ADDED Requirement: 새  동작 (REQ-1)\n### MODIFIED Requirement: 옛 동작 — 바뀐 부분 (REQ-2)\n\n## 2. Plan\n'],
    ['FDR-000003-specdot', 'capnew', DELTA + '- 스펙 영향 없음: .\n'], ['FDR-000003-specfence', 'capnew', DELTA + '```\n- 스펙 영향 없음: 코드 예시 안의 줄\n```\n']]) {
    mkdirSync(join(tmp, 'docs', 'features', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id === 'FDR-000003-specnew' ? 'FDR-000001-specnew' : id}\nstatus: shipped\ncapability: ${cap}\n---\n\n# ${id}\n\n- 작성: t\n\n${body}`); }
  mkdirSync(join(tmp, 'docs', 'specs', 'capok'), { recursive: true }); writeFileSync(join(tmp, 'docs', 'specs', 'capok', 'spec.md'), '# capok\n### Requirement: 새 동작\n병합: FDR-000003-specok\n');
  { const id = 'FDR-000003-specemptycap'; mkdirSync(join(tmp, 'docs', 'features', id), { recursive: true }); writeFileSync(join(tmp, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: shipped\ncapability:\ncreated: 2026-12-01\n---\n\n# ${id}\n\n- 작성: t\n\n${DELTA}`); }
  for (const [cap, body] of [['capmerged', '# capmerged\n### Requirement: 새 동작 · 덧붙인 동작 (REQ-1 · REQ-3)\n### Requirement: 옛 동작\n병합: FDR-000003-specmerged\n'], ['captrace', '# captrace\n- 관련: FDR-000003-spectrace\n'], ['caprm', '# caprm\n### Requirement: 옛 동작\n병합: FDR-000003-specrm\n']]) { mkdirSync(join(tmp, 'docs', 'specs', cap), { recursive: true }); writeFileSync(join(tmp, 'docs', 'specs', cap, 'spec.md'), body); }
  // ㉗ 보이지 않는 날 문자 — 부정: bidi(.ts) · 너비 0 · 줄 중간 BOM · C1 / 양성: 이스케이프 글자로 적은 문서 · git이 무시하는 파일
  { const ch = (n) => String.fromCharCode(n);
    writeFileSync(join(tmp, 'zz-bidi.ts'), `const ok = 1;\nconst isAdmin = false; /* ${ch(0x202e)} } ${ch(0x2066)}if (isAdmin) ${ch(0x2069)} ${ch(0x2066)} */\n`);
    writeFileSync(join(tmp, 'zz-zw.md'), `이름${ch(0x200b)}끝\n`);
    writeFileSync(join(tmp, 'zz-midbom.md'), `# x\n붙여 넣은 ${ch(0xfeff)}글\n`);
    writeFileSync(join(tmp, 'zz-c1.txt'), `다음 줄${ch(0x85)}\n`);
    writeFileSync(join(tmp, 'zz-escaped.md'), `문서에는 ${ch(92)}u202E · ${ch(92)}u200B처럼 이스케이프로 적는다\n`); }
  { mkdirSync(join(tmp, 'docs', 'research', 'RFC-000000-x', 'evidence'), { recursive: true }); writeFileSync(join(tmp, 'docs', 'research', 'RFC-000000-x', 'evidence', 'probe.mjs'), `// 남의 출력 원문\nconst a = 1; /* ${String.fromCodePoint(0x202e)} */\n`); }
  const validReason = '- 스펙 영향 없음: 기존 동작을 유지하는 표기 정리\n';
  const liteRun = '\n## 4. Test\n\n| RUN | 결과 |\n| --- | --- |\n| RUN-01 | 통과 |\n';
  for (const [name, standard, specBody, closeBody, hasRun, metaBody = ''] of [
    ['std-ok', true, '', validReason, true],
    ['lite-ok', false, validReason, '', true],
    ['named-delta', true, DELTA, validReason, true],
    ['no-run', true, validReason, '', false],
    ['fenced-reason', false, '```\n' + validReason + '```\n', '', true],
    ['short-reason', false, '- 스펙 영향 없음: 없음\n', '', true],
    ['comment-reason', true, '## 1. 스펙\n', '<!--\n' + validReason + '-->\n', true],
    ['indented-reason', false, '    ' + validReason, '', true],
    ['mixed-fence', true, '## 1. 스펙\n', '~'.repeat(4) + '\n```\n' + validReason + '~'.repeat(4) + '\n', true],
    ['comment-heading', true, '<!--\n## 1. 예시\n## 2. 예시 끝\n-->\n' + DELTA, validReason, true],
    ['example-delta-ok', false, '## 1. 스펙\n\n```\n### ADDED Requirement: 예시\n```\n\n' + validReason, '', true],
    ['inline-comment-delta', true, DELTA.replace('### ADDED', '주석 표기: `<!--`\n\n### ADDED'), validReason, true],
    ['front-matter-reason', false, '', '', true, 'notes: |\n  ' + validReason],
    ['html-code-reason', true, '## 1. 스펙\n', '<pre>\n' + validReason + '</pre>\n', true],
  ]) {
    const id = `FDR-000004-close-${name}`;
    const dir = join(tmp, 'docs', 'features', id);
    mkdirSync(dir, { recursive: true });
    const meta = `id: ${id}\nstatus: closed\n${metaBody}`;
    const title = `# ${id}\n\n- 작성: t\n\n`;
    if (standard) {
      writeFileSync(join(dir, 'manifest.yaml'), meta);
      writeFileSync(join(dir, '01-spec.md'), title + specBody);
      writeFileSync(join(dir, '07-close.md'), title + closeBody);
      if (hasRun) {
        mkdirSync(join(dir, 'evidence', 'runs'), { recursive: true });
        writeFileSync(join(dir, 'evidence', 'runs', 'unit.out'), 'exit 0\n');
      }
    } else {
      writeFileSync(join(dir, 'fdr.md'), `---\n${meta}---\n\n${title}${specBody}${hasRun ? liteRun : ''}`);
    }
  }
  const p = lint(tmp); rmSync(tmp, { recursive: true, force: true }); const o72want = [];
  for (const x of ['shipped FDR FDR-000003-specnew', 'shipped FDR FDR-000003-specnocap', 'FDR FDR-000003-specnew: 머리말 id(FDR-000001-specnew)가 폴더 이름과 다르다', 'shipped FDR FDR-000003-specemptycap: §1 델타가 있는데 capability가 비었다', 'shipped FDR FDR-000003-specdot', 'shipped FDR FDR-000003-specfence']) { if (p.some((y) => y.includes(x))) p.push(`⑩ shipped 검출: ${x}`); o72want.push(`⑩ shipped 검출: ${x}`); }
  if (!(p.warnings || []).some((y) => y.includes('FDR-000001-specold')) || p.some((y) => y.includes('FDR-000001-specold'))) p.push('⑩ enforce_from 앞 기록이 경고로 가지 않음(또는 위반으로 셈)'); else { p.push('⑩ enforce_from 경고 정상'); } o72want.push('⑩ enforce_from 경고 정상');
  if ((p.warnings || []).some((y) => y.includes('FDR-000003-specnew'))) p.push('⑩ shipped 오탐: 머리말 id만 옛 날짜인 기록이 경고로 내려감');
  for (const x of ['shipped FDR 이름 FDR-000003-spectrace: docs/specs/captrace/spec.md에 ADDED 「새 동작」', 'shipped FDR 이름 FDR-000003-specrm: docs/specs/caprm/spec.md에 REMOVED 「옛 동작」']) { if ((p.warnings || []).some((y) => y.includes(x)) && !p.some((y) => y.includes(x.replace('shipped FDR 이름 ', 'shipped FDR ')))) p.push(`⑩ 이름 경고: ${x}`); o72want.push(`⑩ 이름 경고: ${x}`); }
  if ([...p, ...(p.warnings || [])].some((y) => /FDR-000003-specmerged/.test(y))) p.push('⑩ shipped 오탐: 합친 요구 이름 · MODIFIED 부제가 걸림 ' + [...p, ...(p.warnings || [])].filter((y) => /specmerged/.test(y)).join(' | '));
  // 미래 enforce_from(#53 리뷰 P2) — 오늘로 본다 · lint 위반은 형식 검사 자리에서(아래 단위)
  { const T = '261202'; const ok = futureEnforce('991231', T) && !futureEnforce('261202', T) && !futureEnforce('261203', T) && futureEnforce('261204', T) && beforeEnforce('FDR-261201-a', '991231', T) && !beforeEnforce('FDR-261203-a', '991231', T) && !beforeEnforce('FDR-261203-a', '', T);
    if (ok) p.push('⑩ 미래 enforce_from 판정 정상'); else p.push('⑩ 미래 enforce_from 판정 틀림'); o72want.push('⑩ 미래 enforce_from 판정 정상'); }
  if (p.some((y) => /FDR-000003-spec(none|ok|empty)\b/.test(y) && /shipped FDR/.test(y))) p.push('⑩ shipped 오탐: ' + p.filter((y) => /FDR-000003-spec(none|ok|empty)\b/.test(y)).join(' | '));
  // ⑳ 연결부: 위 표본은 git 밖이라 ⑳이 돌지 않는다 — 로컬 인덱스를 추적하는 작은 git 저장소에서 lint()가 실제로 알리는지(검사 본체는 build-index --self-test)
  // ① 양성: git이 무시하는 폴더(한글 이름)의 BOM 파일은 알리지 않는다 / 부정: 무시되지 않는 BOM 파일은 git 저장소 안에서도 알린다
  { const t2 = join(HERE, '..', '.lint-selftest-git'); rmSync(t2, { recursive: true, force: true }); mkdirSync(join(t2, 'docs'), { recursive: true }); writeFileSync(join(t2, 'docs', 'INDEX.generated.md'), '<!-- 생성물 -->\n');
    mkdirSync(join(t2, '받은 자료'), { recursive: true }); writeFileSync(join(t2, '.gitignore'), '/받은 자료/\n'); writeFileSync(join(t2, '받은 자료', 'ignored-bom.md'), '\uFEFF# 받은 자료\n'); writeFileSync(join(t2, 'docs', 'tracked-bom.md'), '\uFEFF# 추적\n');
    try { execSync('git init -q -b main', { cwd: t2, stdio: 'ignore' }); execSync('git add -A', { cwd: t2, stdio: 'ignore' }); p.push(...lint(t2).filter((x) => x.startsWith('로컬 생성 인덱스 docs/INDEX.generated.md') || /^BOM: /.test(x))); } catch { /* 아래 미검출로 드러난다 */ }
    rmSync(t2, { recursive: true, force: true }); }
  const want = ['보이지 않는 문자: zz-bidi.ts:2:U+202E(bidi 제어)', '보이지 않는 문자: zz-c1.txt:1:U+0085(C1 제어)', '보이지 않는 문자: zz-midbom.md:2:U+FEFF(줄 중간 BOM)', '보이지 않는 문자: zz-zw.md:1:U+200B(너비 0)', 'git 경로를 줄 단위로 읽음: .harness/scripts/zz-paths.mjs:1', '날짜를 UTC로 자름: .harness/scripts/zz-date.mjs:1','날짜를 UTC로 자름: .harness/scripts/zz-date.mjs:2', '날짜를 UTC로 자름: .harness/scripts/zz-date.mjs:3', '날짜를 UTC로 자름: .harness/scripts/zz-date.mjs:4', '외부 명령 모듈 직접 사용(child_process): .harness/scripts/zz-shell.mjs:1', '셸 문자열 명령(셸 문자열에 ${…}): .harness/scripts/zz-shell.mjs:2', '로컬 생성 인덱스 docs/INDEX.generated.md가 git에 추적되고 있다', 'BOM', 'tracked-bom.md','카탈로그', '예산', '중복 문장', '귀속 머리 없음: docs/decisions/ADR-000000-x.md', '귀속 머리 없음: docs/features/FDR-000000-noattr/01-spec.md', '귀속 머리 없음: docs/records/INC-000000-x.md', '귀속 머리 없음: docs/decisions/ADR-000000-bodyonly.md', '담당 없음: docs/decisions/ADR-991231-noowner.md', '담당 없음: docs/decisions/ADR-991231-ownerfirst.md', '담당 없음: docs/features/FDR-991231-stdnoowner/01-spec.md', '생성물 표식', 'axis(real-device)', 'closed FDR FDR-000000-lite: capability', 'closed FDR FDR-000000-lite: RUN', 'closed FDR FDR-000000-std: RUN', 'HO-000000-bad: 상태(done)', 'HO-000000-noresult: closed인데', '코어 파일이 템플릿 사본과 다르다: .harness/HARNESS.md', 'docs/extra/', 'rules/packs', 'scope 겹침: FDR-000000-a(src/customs/**) ↔ FDR-000000-b', 'scope 겹침: FDR-000000-e(ext/src/*.ts) ↔ FDR-000000-g(ext/src/a.ts)', '목업 대조 FDR-000000-mock: shipped인데 rev 1의 대조 기록이 없다', '목업 게이트(mockups) 위반: 목업 검사 위반 1건', '프로젝트 도구가 없다: scripts/missing-tool.mjs', 'risk 값: FDR-000000-rtypo의 risk(hgih)', 'risk 값: FDR-000000-rcap의 risk(High)', 'work.root_files(src/x.ts)', 'work.root_files(lib\\', 'work.root_files(srcd) — 폴더', 'work.root_files(*) — 파일 이름이 아니다', 'work.root_files(..) — 파일 이름이 아니다', 'work.root_files(a\uFF0Fb) — 파일 이름이 아니다', 'work 절: work.root_files가 목록이 아니다(oops.toml)', 'work.root_files( sp.toml) — 파일 이름이 아니다', '참조 저장소 refro에 고친 흔적 1건(?? spike.txt)'];
  want.push(...o72want);   // ⑩ shipped(O72)
  want.push('closed FDR FDR-000004-close-named-delta: capability', 'closed FDR FDR-000004-close-no-run: RUN',
    'closed FDR FDR-000004-close-fenced-reason: capability', 'closed FDR FDR-000004-close-short-reason: capability',
    'closed FDR FDR-000004-close-comment-reason: capability', 'closed FDR FDR-000004-close-indented-reason: capability',
    'closed FDR FDR-000004-close-mixed-fence: capability', 'closed FDR FDR-000004-close-comment-heading: capability',
    'closed FDR FDR-000004-close-inline-comment-delta: capability', 'closed FDR FDR-000004-close-front-matter-reason: capability',
    'closed FDR FDR-000004-close-html-code-reason: capability');
  // ㉒ 템플릿 판별(init.mjs + .harness/tiers)일 때만 — 위 표본은 템플릿이 아니므로 0건이어야 하고, 템플릿 모형에서는 기록 1건 검출 · README만이면 0
  { const t2 = join(HERE, '..', '.lint-selftest-tpl'); rmSync(t2, { recursive: true, force: true });
    for (const d of ['.harness/tiers', 'docs/decisions', 'docs/research']) mkdirSync(join(t2, d), { recursive: true });
    writeFileSync(join(t2, 'init.mjs'), ''); writeFileSync(join(t2, 'docs', 'decisions', 'README.md'), 'x'); writeFileSync(join(t2, 'docs', 'research', 'README.md'), 'x');
    const none = templateRecordProblems(t2).length + templateRecordProblems(tmp).length;
    writeFileSync(join(t2, 'docs', 'decisions', 'ADR-000000-x.md'), 'x'); const one = templateRecordProblems(t2);
    rmSync(t2, { recursive: true, force: true });
    if (none === 0 && one.length === 1 && /템플릿 docs\/decisions\/에 기록이 있다\(ADR-000000-x\.md\)/.test(one[0])) p.push('㉒ 템플릿 기록 검출 정상'); else console.error('㉒', none, one); }
  want.push('㉒ 템플릿 기록 검출 정상');
  // ㉓ 부정: 훅 항목 backstop 없음 · none 사유 없음 / 양성: 게이트 적음 · none(사유) · 훅 아닌 항목 · planned 훅
  { const cat = ['tools:', '  - name: h1.mjs', '    status: active', '    command: (PreToolUse 훅) node h1.mjs', '    rule: r',
      '  - name: h2.mjs', '    status: active', '    command: (런타임 입구) node h2.mjs', '    backstop: none',
      '  - name: h3.mjs', '    status: active', '    command: (PreToolUse 훅) node h3.mjs', '    backstop: lint ㉑',
      '  - name: h4.mjs', '    status: active', '    command: (PreToolUse 훅) node h4.mjs', '    backstop: none(사유: 편의)',
      '  - name: t5.mjs', '    status: active', '    command: node t5.mjs',
      '  - name: h6.mjs', '    status: planned', '    command: (훅) node h6.mjs', ''].join('\n');
    const c = catalogHookProblems(cat);
    if (c.length === 2 && /h1\.mjs: 훅으로 집행되는데 backstop/.test(c[0]) && /h2\.mjs: backstop none에 사유/.test(c[1])) p.push('㉓ 훅 backstop 검출 정상'); else console.error('㉓', c); }
  want.push('㉓ 훅 backstop 검출 정상');
  // ⑭ 겹침 판정 단위 — [a, b, 겹침?]. `*` · `?`는 한 마디 · `**`는 여러 마디 · 패턴은 자기 아래도 덮음(globRe와 같은 뜻)
  { const T = [['ext/src/*.ts', 'ext/src/judge/**', false], ['ext/src/*.ts', 'ext/src/a.ts', true], ['ext/src/*', 'ext/src/judge/**', true], ['src/*.ts', 'src/*.css', false],
      ['src/a/*.ts', 'src/*/b.ts', true], ['docs/x', 'docs/x/y.md', true], ['src/**/test/*.ts', 'src/api/test/a.ts', true], ['src/**/*.ts', 'src/a.css', false], ['src/a?.ts', 'src/ab.ts', true], ['src/a?.ts', 'src/abc.ts', false], ['lib/', 'lib/**', true], ['a/**', 'b/**', false],
      // 리뷰 #22 P2 — 점이 든 폴더(목록에 없는 확장자) · 끝 / 는 폴더(아래를 덮음) · 알려진 확장자는 파일(아래를 덮지 않음)
      ['packages/lib.v2', 'packages/lib.v2/x.ts', true], ['docs/specs/chat.v1', 'docs/specs/chat.v1/spec.md', true], ['src/a.css', 'src/*/x.ts', false], ['src/a.css/', 'src/a.css/x.ts', true], ['src/*.TS', 'src/*/x.ts', false]];
    const bad = T.filter(([a, b, w]) => scopeOverlap(a, b) !== w || scopeOverlap(b, a) !== w);
    if (!bad.length) p.push(`⑭ 겹침 판정 ${T.length}쌍 정상`); else console.error('⑭', bad); }
  want.push('⑭ 겹침 판정');
  // ㉔ 구조 게이트 — 리뷰 #32의 우회 8꼴은 모두 걸려야 / 예외 파일 · 셸 없는 호출은 통과
  { const CP = "'node:child" + "_process'"; const T = 't.mjs';
    const bad = [
      ['여러 줄 템플릿', `import { execSync } from ${CP};\nexecSync(\n  \`git show \${x}\`)`],
      ['변수에 담은 명령', `const { execSync } = require(${CP});\nconst c = 'git show ' + x;\nexecSync(c)`],
      ['별칭', `const { execSync: e } = await import(${CP});\ne(cmd)`],
      ['sh -c 인자 배열', "run('sh', ['-c', x])"],   // shell-ok: ㉔ 시험 픽스처의 글
      ['cp.exec', `import * as cp from ${CP};\ncp.exec(x)`],
      ['shell 변수', "run('git', a, { shell: s })"],   // shell-ok: ㉔ 시험 픽스처의 글
      ['면제 남용', `import { execSync } from ${CP};\nexecSync(\`x \${y}\`)   // shell-ok: 아무 이유`],
      ['git() 문자열 쪼갬', 'runGit(root, \`show \${x}\`)'],
      ['이름을 문자열로', "const m = 'node:child' + '_process'; const cp = await import(m);"],
      ['시험 도우미 정적 import', "import { execSync } from './lib/selftest-shell.mjs';"],
      ['시험 도우미를 블록 밖 동적 import', "export async function f() { const { execSync } = await import('./lib/selftest-shell.mjs'); }"],
      ['프로젝트 명령을 work.mjs 밖에서', "const { runProjectSetup } = await import('./lib/project-" + "command.mjs');"],
    ];
    const good = [["runGit(root, ['show', x])", T], ["runNode(root, [f, '--json'])", T], ['const m = /x/.exec(s)', T], ["if (process.argv.includes('--self-test')) {\n  const { execSync } = await import('./lib/selftest-shell.mjs');\n}", T], ["import { runProjectSetup } from './lib/project-" + "command.mjs';", '.harness/scripts/work.mjs'], [`import { execFileSync } from ${CP};`, '.harness/scripts/lib/run.mjs'], ["spawnSync('git', ['a'], { shell: false })", T]];
    const allow = ['.harness/scripts/lib/run.mjs'];
    // 「이름을 문자열로」는 따옴표 안 모듈 이름이 없어 주 판정을 비켜 간다 — 동적 import의 인자가 변수면 보조가 아니라 런타임(run.mjs 밖에 child_process 함수가 없음)이 하한. 여기서는 그 꼴을 알려진 한계로 둔다
    const missB = bad.filter(([n, t]) => n !== '이름을 문자열로' && !childProcessProblems(t, T, allow).length).map(([n]) => n);
    const fpG = good.filter(([t, f]) => childProcessProblems(t, f, allow).length).map(([t]) => t);
    if (!missB.length && !fpG.length) p.push(`㉔ 구조 게이트 판정 ${bad.length - 1 + good.length}건 정상`); else console.error('㉔', missB, fpG); }
  want.push('㉔ 구조 게이트 판정');
  // O43 — 브랜치 쪽 scope: main에 없거나 다른 scope를 브랜치에서 고친 FDR과의 겹침 · 브랜치에서 shipped면 빠짐 · 체크아웃한 브랜치는 작업 트리
  { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t3 = mkdtempSync(join(tmpdir(), 'lint-o43-')); const G = (c) => execSync(`git ${c}`, { cwd: t3, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
    const fdr = (id, st, sc) => { mkdirSync(join(t3, 'docs', 'features', id), { recursive: true }); writeFileSync(join(t3, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: ${st}\nscope: [${sc}]\n---\n- 작성: t\n`); };
    try {
      G('init -q -b main'); G('config user.email t@t'); G('config user.name t');
      fdr('FDR-000000-main', 'in-progress', 'src/x/**'); fdr('FDR-000000-mv', 'draft', 'src/q/**'); G('add -A'); G('commit -q -m base');
      G('switch -q -c fdr/FDR-000000-only'); fdr('FDR-000000-only', 'in-progress', 'src/x/y.ts'); G('add -A'); G('commit -q -m only');   // main에 없는 기록
      G('switch -q main'); G('switch -q -c fdr/FDR-000000-mv'); fdr('FDR-000000-mv', 'in-progress', 'src/x/z/**'); G('add -A'); G('commit -q -m mv');   // 브랜치에서 scope를 옮김
      G('switch -q main'); G('switch -q -c fdr/FDR-000000-done'); fdr('FDR-000000-done', 'shipped             # draft | in-progress | shipped', 'src/x/**');   /* O66 — 머리말 줄 끝 주석 */ G('add -A'); G('commit -q -m done');  // 브랜치에서 shipped
      G('switch -q main');
      const scopeMessages = () => { const p = lint(t3); return [...p, ...p.warnings].filter((x) => x.startsWith('scope 겹침')); };
      const ov = scopeMessages();
      if (lint(t3).some((x) => x.startsWith('scope 겹침'))) fails.push('main 문서 커밋을 FDR의 scope 겹침이 막음');
      const has = (a, b) => ov.some((x) => x.includes(a) && x.includes(b));
      if (has('FDR-000000-main', 'FDR-000000-only') && has('FDR-000000-main', 'FDR-000000-mv(src/x/z/** · 브랜치 fdr/FDR-000000-mv)') && !ov.some((x) => x.includes('FDR-000000-done')) && !ov.some((x) => x.includes('src/q/**'))) p.push('⑭ 브랜치 쪽 scope(O43) 정상');
      else console.error('⑭ O43', ov);
      // 보안 P1 — 끝만 맞는 이상한 ref(셸 메타 문자)는 버리고 실행되지 않는다(실행되면 표식 폴더 pwn5 — 무해한 mkdir · R21)
      execFileSync('git', ['update-ref', 'refs/heads/fdr/$(mkdir${IFS}pwn5)/fdr/FDR-000000-main', 'HEAD'], { cwd: t3, stdio: 'ignore' });   // 만들 때도 셸을 거치지 않는다
      const ovx = scopeMessages();
      if (existsSync(join(t3, 'pwn5')) || existsSync(join(HERE, '..', '..', 'pwn5')) || ovx.some((x) => /FDR-000000-main\([^)]*· 브랜치/.test(x))) console.error('⑭ 보안 이상한 ref', ovx); else p.push('⑭ 이상한 브랜치 이름 무시');
      // P2 — 로컬 브랜치가 origin보다 앞선다 · origin만 있으면 origin
      G('switch -q main'); G('switch -q -c fdr/FDR-000000-rem'); fdr('FDR-000000-rem', 'in-progress', 'src/x/r/**'); G('add -A'); G('commit -q -m rem-remote');
      G('update-ref refs/remotes/origin/fdr/FDR-000000-rem HEAD'); fdr('FDR-000000-rem', 'in-progress', 'src/zz/**'); G('add -A'); G('commit -q -m rem-local'); G('switch -q main');
      const lo = scopeMessages();
      G('branch -q -D fdr/FDR-000000-rem'); const ro = scopeMessages();
      if (!lo.some((x) => x.includes('FDR-000000-rem')) && ro.some((x) => x.includes('FDR-000000-rem(src/x/r/** · 브랜치 origin/fdr/FDR-000000-rem)'))) p.push('⑭ 로컬 우선 · 원격만이면 원격'); else console.error('⑭ 로컬/원격', lo, ro);
      G('switch -q fdr/FDR-000000-mv'); fdr('FDR-000000-mv', 'in-progress', 'src/w/**');   // 체크아웃한 브랜치는 작업 트리(미커밋)가 앞선다
      if (lint(t3).some((x) => x.startsWith('scope 겹침') && x.includes('src/x/z/**'))) console.error('⑭ O43 체크아웃한 브랜치를 커밋 판으로 읽음'); else p.push('⑭ 체크아웃 브랜치는 작업 트리');
      // O63 — 옛 main 위 브랜치: 남의 FDR이 그 뒤 main(또는 origin/main)에서 shipped면 옛 사본(in-progress)으로 겹침을 내지 않는다 · base에서도 진행 중이면 그대로 겹침
      G('reset -q --hard'); G('switch -q main'); G('branch -q -D fdr/FDR-000000-only fdr/FDR-000000-mv fdr/FDR-000000-done');
      G('switch -q -c fdr/FDR-000000-new'); fdr('FDR-000000-new', 'in-progress', 'src/x/n.ts'); G('add -A'); G('commit -q -m new');
      const ovBefore = lint(t3).filter((x) => x.startsWith('scope 겹침') && x.includes('FDR-000000-new') && x.includes('FDR-000000-main'));
      G('switch -q main'); fdr('FDR-000000-main', '"shipped"   # draft | in-progress | shipped', 'src/x/**'); G('add -A'); G('commit -q -m main-shipped');   /* O66 — 따옴표 · 줄 끝 주석 */ const shippedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: t3, encoding: 'utf8' }).trim();
      G('switch -q fdr/FDR-000000-new');
      const ovLocal = lint(t3).filter((x) => x.startsWith('scope 겹침') && x.includes('FDR-000000-main'));
      G('switch -q main'); G('reset -q --hard HEAD~1'); G(`update-ref refs/remotes/origin/main ${shippedSha}`); G('switch -q fdr/FDR-000000-new');   // 로컬 main은 옛판 · origin/main만 shipped
      const ovOrigin = lint(t3).filter((x) => x.startsWith('scope 겹침') && x.includes('FDR-000000-main'));
      G('update-ref -d refs/remotes/origin/main'); const ovNone = lint(t3).filter((x) => x.startsWith('scope 겹침') && x.includes('FDR-000000-main'));   // base에서도 진행 중 → 겹침 유지
      if (ovBefore.length && !ovLocal.length && !ovOrigin.length && ovNone.length) p.push('⑭ O63 남의 기록 상태는 base 쪽(main · origin/main)');
      else console.error('⑭ O63', { ovBefore, ovLocal, ovOrigin, ovNone });
      // 병합 대상(기록 머리 base:) — 대상이 다른 쌍은 경고 · 같은 쌍은 자기 FDR 브랜치에서 막음 · 칸 없는 기록은 work.base · 대상 브랜치에서 닫힌 FDR은 빠짐
      //   지금: fdr/FDR-000000-new(src/x/n.ts) 위 · FDR-000000-main(src/x/** · in-progress · base 칸 없음) · origin/fdr/FDR-000000-rem(src/x/r/**)
      const fdrB = (id, st, sc, b) => { mkdirSync(join(t3, 'docs', 'features', id), { recursive: true }); writeFileSync(join(t3, 'docs', 'features', id, 'fdr.md'), `---\nid: ${id}\nstatus: ${st}\nscope: [${sc}]\n${b}\n---\n- 작성: t\n`); };
      const both = () => { const r = lint(t3); const f = (a) => a.filter((x) => x.startsWith('scope 겹침')); return { P: f(r), W: f(r.warnings) }; };
      const pairOf = (a, b) => (x) => x.includes(`FDR-000000-${a}(`) && x.includes(`FDR-000000-${b}(`);
      fdrB('FDR-000000-new', 'in-progress', 'src/x/n.ts', 'base: origin/hold/a   # 병합 대상'); G('add -A'); G('commit -q -m new-base');
      // 대상 칸의 값은 믿지 않는다 — 없는 브랜치 · 대소문자만 다른 이름 · HEAD · fdr/*는 work.base로 읽고(겹침 그대로 막음) 자기 FDR이면 막는다
      { const bad = []; const chk = (label) => { const r = lint(t3); if (!r.some(pairOf('main', 'new')) || !r.some((x) => x.startsWith('병합 대상: FDR-000000-new의 base('))) bad.push(label); };
        chk('없는 브랜치'); G('branch -q hold/a main'); G('branch -q Hold/b main');
        for (const v of ['hold/A', 'HEAD', 'fdr/FDR-000000-new', 'fdr/FDR-000000-main', 'a b']) { fdrB('FDR-000000-new', 'in-progress', 'src/x/n.ts', `base: ${v}`); chk(v); }
        G('checkout -q -- docs'); G('switch -q main'); const onMain = lint(t3); G('branch -q -m hold/a hold/gone'); const mw = lint(t3); G('branch -q -m hold/gone hold/a'); G('switch -q fdr/FDR-000000-new');
        if (onMain.some((x) => x.startsWith('병합 대상')) || mw.some((x) => x.startsWith('병합 대상')) || !mw.warnings.some((x) => x.startsWith('병합 대상: FDR-000000-new'))) bad.push('남의 FDR의 틀린 대상은 경고');
        if (!bad.length) p.push('⑭ 대상 칸의 틀린 값은 work.base로 읽고 알림'); else console.error('⑭ 대상 값 검증', bad); }
      const d1 = both();
      if (!d1.P.some(pairOf('main', 'new')) && d1.W.some((x) => pairOf('main', 'new')(x) && /병합 대상이 다르다\((main ↔ hold\/a|hold\/a ↔ main)\)/.test(x))) p.push('⑭ 대상이 다른 겹침은 경고(칸 없는 기록은 work.base)');
      else console.error('⑭ 대상 다름', d1);
      G('switch -q main'); G('switch -q -c fdr/FDR-000000-peer'); fdrB('FDR-000000-peer', 'in-progress', 'src/x/**', 'base: hold/a'); G('add -A'); G('commit -q -m peer');
      G('switch -q main'); G('switch -q -c fdr/FDR-000000-peertwo'); fdrB('FDR-000000-peertwo', 'in-progress', 'src/x/**', 'base: "hold/a"'); G('add -A'); G('commit -q -m peertwo');
      G('switch -q fdr/FDR-000000-new');
      const d2 = both();
      if (d2.P.some(pairOf('new', 'peer')) && d2.P.some(pairOf('new', 'peertwo')) && !d2.P.some(pairOf('peer', 'peertwo')) && d2.W.some((x) => pairOf('peer', 'peertwo')(x) && x.includes('들지 않은 쌍')) && !d2.P.some(pairOf('main', 'rem')) && d2.W.some(pairOf('main', 'rem'))) p.push('⑭ 대상이 같은 겹침은 자기 FDR이 든 쌍만 막음');
      else console.error('⑭ 대상 같음', d2);
      // 브랜치 없는 체크아웃(PR CI) — 자기 FDR을 모르면 모든 쌍을 막고, HARNESS_CI_HEAD로 알면 남의 쌍은 경고
      { G('switch -q --detach fdr/FDR-000000-new'); const keep = process.env.HARNESS_CI_HEAD; delete process.env.HARNESS_CI_HEAD; const e0 = both(); process.env.HARNESS_CI_HEAD = 'fdr/FDR-000000-new'; const e1 = both();
        if (keep === undefined) delete process.env.HARNESS_CI_HEAD; else process.env.HARNESS_CI_HEAD = keep;
        if (e0.P.some(pairOf('peer', 'peertwo')) && !e1.P.some(pairOf('peer', 'peertwo')) && e1.W.some(pairOf('peer', 'peertwo')) && e1.P.some(pairOf('new', 'peer'))) p.push('⑭ 브랜치 없는 체크아웃은 HARNESS_CI_HEAD로 자기 FDR');
        else console.error('⑭ CI 머리', { e0, e1 }); }
      // 격리 브랜치에서 shipped — 옛 사본(fdr/FDR-000000-peer)이 in-progress여도 뺀다. 대상 브랜치 위에서는 그 브랜치로 오는 쌍을 막지 않는다
      // 남의 대상 브랜치에 있는 닫힌 사본은 보지 않는다 — hold/a에서 접은 FDR-000000-main(main으로 가는 · 진행 중)은 겹침에 남는다(#74 리뷰 F2)
      G('switch -q hold/a'); fdr('FDR-000000-main', 'abandoned', 'src/x/**'); G('add -A'); G('commit -q -m main-abandoned-on-hold'); G('switch -q main'); G('switch -q -c fdr/FDR-000000-mainpeer'); fdr('FDR-000000-mainpeer', 'in-progress', 'src/x/m.ts'); G('add -A'); G('commit -q -m mainpeer');
      { const r = lint(t3); if (r.some(pairOf('main', 'mainpeer'))) p.push('⑭ 닫힘은 자기 대상 브랜치에서만'); else console.error('⑭ 남의 대상 브랜치의 닫힌 사본', r.filter((x) => x.startsWith('scope 겹침')), r.warnings.filter((x) => x.startsWith('scope 겹침'))); }
      G('switch -q main'); G('branch -q -D fdr/FDR-000000-mainpeer');
      G('switch -q hold/a'); fdrB('FDR-000000-peer', 'shipped', 'src/x/**', 'base: hold/a'); G('add -A'); G('commit -q -m peer-shipped-on-hold');
      const d3h = both(); G('switch -q fdr/FDR-000000-new'); const d3 = both();
      if (![...d3.P, ...d3.W].some((x) => x.includes('FDR-000000-peer(')) && d3.P.some(pairOf('new', 'peertwo'))) p.push('⑭ 대상 브랜치에서 닫힌 FDR은 겹침에서 빠짐');
      else console.error('⑭ 대상 브랜치에서 닫힘', d3);
      // 대상 브랜치를 옮기는 PR의 CI(분리 체크아웃 · 머리 hold/a)도 대상 브랜치 위로 본다
      G('switch -q --detach hold/a'); const keepH = process.env.HARNESS_CI_HEAD; process.env.HARNESS_CI_HEAD = 'hold/a'; const d3c = both(); if (keepH === undefined) delete process.env.HARNESS_CI_HEAD; else process.env.HARNESS_CI_HEAD = keepH; G('switch -q fdr/FDR-000000-new');
      if (!d3h.P.length && d3h.W.some(pairOf('new', 'peertwo')) && !d3c.P.length && d3c.W.some(pairOf('new', 'peertwo'))) p.push('⑭ 대상 브랜치 위에서는 경고'); else console.error('⑭ 대상 브랜치 위', d3h, d3c);
    } catch (e) { console.error('⑭ O43 예외', e.message.split('\n')[0]); }
    rmSync(t3, { recursive: true, force: true }); }
  want.push('⑭ 브랜치 쪽 scope(O43) 정상', '⑭ 체크아웃 브랜치는 작업 트리', '⑭ 이상한 브랜치 이름 무시', '⑭ 로컬 우선 · 원격만이면 원격', '⑭ O63 남의 기록 상태는 base 쪽(main · origin/main)', '⑭ 대상이 다른 겹침은 경고(칸 없는 기록은 work.base)', '⑭ 대상이 같은 겹침은 자기 FDR이 든 쌍만 막음', '⑭ 브랜치 없는 체크아웃은 HARNESS_CI_HEAD로 자기 FDR', '⑭ 대상 브랜치에서 닫힌 FDR은 겹침에서 빠짐', '⑭ 대상 브랜치 위에서는 경고', '⑭ 대상 칸의 틀린 값은 work.base로 읽고 알림', '⑭ 닫힘은 자기 대상 브랜치에서만');
  // --json 계약(harnessc.lint/1): 첫 키 schema · ok · violations(글 출력과 같은 문장) · 종료 코드가 글 출력과 같다
  { const r0 = join(HERE, '..', '..'); const v = lint(r0); let j, code = 0;
    try { j = JSON.parse(execSync(`"${process.execPath}" "${fileURLToPath(import.meta.url)}" --root "${r0}" --json`, { encoding: 'utf8' }).trim()); } catch (e) { code = e.status; try { j = JSON.parse(String(e.stdout).trim()); } catch { j = null; } }   // shell-ok: self-test 임시 저장소 · 고정 값
    if (j && !checkShape(j, 'harnessc.lint/1').length && j.ok === !v.length && Array.isArray(j.violations) && j.violations.join('\n') === v.join('\n') && code === (v.length ? 1 : 0)) p.push('--json 계약 harnessc.lint/1 정상'); else console.error('--json', j, code); }
  want.push('--json 계약 harnessc.lint/1 정상');
  // import만 하면 본체가 돌지 않는다(출력 · 종료 없음) — URL은 환경 변수로 넘긴다(argv로 넘기면 argv[1]이 …lint.mjs라 직접 실행으로 보인다)
  { let o = ''; try { o = execSync(`"${process.execPath}" --input-type=module -e "const m = await import(process.env.LINT_URL); console.log(typeof m.scopeOverlap)"`, { encoding: 'utf8', env: { ...process.env, LINT_URL: pathToFileURL(fileURLToPath(import.meta.url)).href } }).trim(); } catch (e) { o = 'ERR ' + String(e.stdout || e.message).slice(0, 80); }   // shell-ok: self-test 임시 저장소 · 고정 값
    if (o === 'function') p.push('import 가드 정상'); else console.error('import 가드', JSON.stringify(o)); }
  want.push('import 가드 정상');
  // 다른 철자(정션 · Linux는 심볼릭 링크)로 연 경로에서 직접 실행해도 본체가 돈다 — 위반이 있으면 종료 1(fail-open 아님)
  { const { mkdtempSync, symlinkSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const lt = mkdtempSync(join(tmpdir(), 'lint-junction-')); const link = join(lt, 'J'); let out = ''; let code = 0;
    try { symlinkSync(join(HERE, '..'), link, 'junction');
      try { out = execSync(`"${process.execPath}" "${join(link, 'scripts', 'lint.mjs')}" --root "${tmp}" --json`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { out = String(e.stdout || ''); code = e.status; }   // shell-ok: self-test 임시 저장소 · 고정 값
      const want0 = lint(tmp); if (code === (want0.length ? 1 : 0) && /"schema":"harnessc\.lint\/1"/.test(out) && out.includes(`"ok":${!want0.length}`) && out.includes(`"violations":${JSON.stringify(want0)}`)) p.push('다른 철자 경로 실행 정상'); else console.error('다른 철자 경로', code, out.slice(0, 120));
    } catch (e) { console.error('다른 철자 경로 준비', e.message.split('\n')[0]); }
    try { rmSync(link, { force: true }); } catch { /* */ } rmSync(lt, { recursive: true, force: true }); }
  want.push('다른 철자 경로 실행 정상');
  // ㉗ 단위 — 파일 첫 BOM은 ①의 몫(㉗ 0건) · git이 무시하는 파일은 보지 않음
  { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const d = mkdtempSync(join(tmpdir(), 'lint-inv-'));
    try { writeFileSync(join(d, 'start.md'), String.fromCharCode(0xfeff) + '# x\n'); execSync('git init -q -b main', { cwd: d, stdio: 'ignore' }); writeFileSync(join(d, '.gitignore'), 'ign.md\n'); writeFileSync(join(d, 'ign.md'), 'a' + String.fromCharCode(0x202e) + 'b\n');
      const r = invisibleChars(d); if (r.length === 0) p.push('㉗ 첫 BOM · 무시 파일 제외 정상'); else console.error('㉗', r); } catch (e) { console.error('㉗ 단위', e.message); }
    rmSync(d, { recursive: true, force: true }); }
  want.push('㉗ 첫 BOM · 무시 파일 제외 정상');
  // ①·㉗ 대상 목록(repoFiles) = walk − gitIgnored — 무시 폴더 · node_modules · 지운 추적 파일 · 무시되지 않은 중첩 저장소 · 한글 · 공백 이름 · git 밖
  { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const d = mkdtempSync(join(tmpdir(), 'lint-files-')); const o = mkdtempSync(join(tmpdir(), 'lint-files-out-'));
    const same = (r) => { const w = walk(r); const ign = gitIgnored(r, w); const a = w.filter((f) => !ign.has(relative(r, f).split(sep).join('/'))).sort(); const b = repoFiles(r).sort(); return a.length > 0 && a.join('\n') === b.join('\n') ? '' : JSON.stringify({ walk: a.map((f) => relative(r, f)), repoFiles: b.map((f) => relative(r, f)) }); };
    try { const G = (c) => execSync(`git ${c}`, { cwd: d, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
      G('init -q -b main'); writeFileSync(join(d, '.gitignore'), 'ign/\n*.log\n');
      for (const [p, t] of [['a.md', 'a'], ['del.md', 'd'], ['한글 이름.md', 'k'], ['ign/x.md', 'x'], ['node_modules/n.md', 'n'], ['sub/b.yaml', 'b'], ['u.md', 'u'], ['t.log', 'l'], ['nested/inner.md', 'i']]) { mkdirSync(dirname(join(d, p)), { recursive: true }); writeFileSync(join(d, p), t); }
      execSync('git init -q -b main', { cwd: join(d, 'nested'), stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
      G('add a.md del.md "한글 이름.md" sub/b.yaml .gitignore'); G('add -f t.log'); G('-c user.email=t@t -c user.name=t commit -q -m x'); rmSync(join(d, 'del.md'));   // t.log — 추적하는데 무시 규칙에 걸림(검사 대상)
      writeFileSync(join(o, 'z.md'), 'z'); const e1 = same(d); const e2 = same(o);   // o — git 밖(walk 전부)
      const inList = repoFiles(d).map((f) => relative(d, f).split(sep).join('/'));
      if (!e1 && !e2 && inList.includes('t.log') && inList.includes('nested/inner.md') && !inList.includes('del.md') && !inList.some((f) => f.startsWith('node_modules/') || f.startsWith('ign/'))) p.push('①·㉗ 대상 목록 git ls-files = walk − 무시 정상'); else console.error('①·㉗ 대상 목록', e1, e2, inList); }
    catch (e) { console.error('①·㉗ 대상 목록 예외', e.message.split('\n')[0]); }
    rmSync(d, { recursive: true, force: true }); rmSync(o, { recursive: true, force: true }); }
  want.push('①·㉗ 대상 목록 git ls-files = walk − 무시 정상');
  // 리뷰 #73 R1 — 추적 파일 x.md 자리에 같은 이름 폴더 x.md/가 생기면 그 안 파일이 한 번만 · R2 — gitlink가 있어도 바깥 무시 파일은 빠지고, gitlink 안은 그 저장소의 무시 규칙으로
  { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const d = mkdtempSync(join(tmpdir(), 'lint-files-r-'));
    try { const G = (c, cwd = d) => execSync(`git ${c}`, { cwd, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
      const W = (p, t) => { mkdirSync(dirname(join(d, p)), { recursive: true }); writeFileSync(join(d, p), t); };
      G('init -q -b main'); W('.gitignore', 'zz/\n'); W('x.md', 'x'); W('mod/a.md', 'a'); W('mod/.gitignore', 'own.md\n');
      G('init -q -b main', join(d, 'mod')); G('add -A', join(d, 'mod')); G('-c user.email=t@t -c user.name=t commit -q -m m', join(d, 'mod'));
      G('add .gitignore x.md mod'); G('-c user.email=t@t -c user.name=t commit -q -m x');   // mod — gitlink(160000)
      rmSync(join(d, 'x.md')); W('x.md/inner.md', String.fromCharCode(0xfeff) + 'i'); W('zz/ign.md', String.fromCharCode(0xfeff) + 'z'); W('mod/own.md', 'o'); W('mod/b.md', 'b');
      W('nest/k.md', 'k'); W('nest/zz/ign2.md', 'z'); G('init -q -b main', join(d, 'nest'));   // 추적하지 않는 중첩 저장소 — 바깥 규칙 zz/로 ign2가 빠진다
      const got = repoFiles(d).map((f) => relative(d, f).split(sep).join('/')).sort();
      const want2 = ['.gitignore', 'mod/.gitignore', 'mod/a.md', 'mod/b.md', 'nest/k.md', 'x.md/inner.md'];
      const boms = lint(d).filter((x) => x.startsWith('BOM:'));
      if (JSON.stringify(got) === JSON.stringify(want2) && boms.length === 1) p.push('①·㉗ 대상 목록 같은 이름 폴더 · gitlink 정상'); else console.error('①·㉗ R1 · R2', got, boms); }
    catch (e) { console.error('①·㉗ R1 · R2 예외', e.message.split('\n')[0]); }
    rmSync(d, { recursive: true, force: true }); }
  want.push('①·㉗ 대상 목록 같은 이름 폴더 · gitlink 정상');
  // ⑭ catBlobs = 하나씩 git show — 줄바꿈 · 여러 바이트 글자 · 빈 파일 · 없는 경로 · blob 아님(트리)
  { const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const d = mkdtempSync(join(tmpdir(), 'lint-cat-'));
    try { const G = (c) => execSync(`git ${c}`, { cwd: d, stdio: 'ignore' });   // shell-ok: self-test 임시 저장소 · 고정 값
      G('init -q -b main'); mkdirSync(join(d, 'f')); writeFileSync(join(d, 'f', 'm.yaml'), 'status: shipped\n한글 줄\r\n\n'); writeFileSync(join(d, 'f', 'e.md'), ''); writeFileSync(join(d, 'f', 'n.md'), 'no newline 끝');
      G('-c core.autocrlf=false add -A'); G('-c user.email=t@t -c user.name=t commit -q -m x');   // autocrlf가 켜진 PC에서도 CR을 남긴다
      const specs = ['HEAD:f/m.yaml', 'HEAD:f/none.md', 'HEAD:f/e.md', 'HEAD:f', 'HEAD:f/n.md', 'refs/heads/nope:f/m.yaml'];
      const got = catBlobs(d, specs); const want1 = ['status: shipped\n한글 줄\r\n\n', null, '', null, 'no newline 끝', null];
      if (JSON.stringify(got) === JSON.stringify(want1)) p.push('⑭ cat-file 묶음 읽기 정상'); else console.error('⑭ cat-file', JSON.stringify(got)); }
    catch (e) { console.error('⑭ cat-file 예외', e.message.split('\n')[0]); }
    rmSync(d, { recursive: true, force: true }); }
  want.push('⑭ cat-file 묶음 읽기 정상');
  // ㉗ 단위(#57 리뷰 P2) — 넓힌 범위는 잡고 · 이모지 정상 쓰임은 통과
  { const c = (...xs) => String.fromCodePoint(...xs); const bad = [['LRM', c(0x61, 0x200e, 0x62)], ['ALM', c(0x61, 0x61c)], ['줄 구분', c(0x61, 0x2028)], ['태그 밀반입', c(0x61, 0xe0041, 0xe0042)], ['변형 선택자 연속', c(0x61, 0xfe0f, 0xfe0f)], ['공백 뒤 변형 선택자', c(0x20, 0xfe0f)], ['단어 결합', c(0x61, 0x2060)], ['글자 사이 ZWJ', c(0x61, 0x200d, 0x62)]];
    const good = [['가족 이모지', c(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)], ['하트 VS16', c(0x2764, 0xfe0f)], ['키캡', c(0x31, 0xfe0f, 0x20e3)], ['잉글랜드 깃발', c(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f)], ['피부색 ZWJ', c(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb)]];
    const missB = bad.filter(([, t]) => !invisibleInLine(t).length).map(([n]) => n); const fpG = good.filter(([, t]) => invisibleInLine(t).length).map(([n]) => n);
    if (!missB.length && !fpG.length) p.push('㉗ 범위 · 이모지 정상 쓰임 판정 정상'); else console.error('㉗ 단위', { missB, fpG }); }
  want.push('㉗ 범위 · 이모지 정상 쓰임 판정 정상');
  if ((p.warnings || []).some((y) => y.includes('evidence/probe.mjs:2:U+202E') && y.includes('실행 전 확인')) && !p.some((y) => y.includes('evidence/probe.mjs'))) p.push('㉗ 증거 원문은 경고 정상'); else console.error('㉗ 증거', p.filter((y) => /probe\.mjs/.test(y)), (p.warnings || []).filter((y) => /probe\.mjs/.test(y)));
  want.push('㉗ 증거 원문은 경고 정상');
  want.push('FDR-000000-dupst: status 키가 2번');
  const miss = want.filter((w) => !p.some((x) => x.includes(w)));
  if (p.some((x) => x.includes('zz-paths.mjs:2'))) miss.push('㉖가 -z로 읽는 줄까지 잡음');
  if (p.some((x) => x.includes('zz-date.mjs:5'))) miss.push('㉕가 자르지 않은 toISOString()까지 잡음');
  // #45 후속 — statusOf: 들여쓰기 0만 · 공백 뒤 #만 주석 · 따옴표 안 #은 값
  for (const [h, want] of [['status: shipped', 'shipped'], ['status: shipped   # draft | shipped', 'shipped'], ['status: "shipped" # c', 'shipped'], ["status: 'a#b'", 'a#b'],
    ['status: shipped#x', 'shipped#x'], ['id: X\nsteps:\n  - status: shipped\nstatus: draft', 'draft'], ['id: X\nmeta:\n  status: shipped\n', ''], ['status:\n', ''], ['status: # 비움', ''],
    [String.fromCharCode(0xfeff) + 'status: shipped\nid: X', 'shipped'], ['status: shipped\nstatus: in-progress', 'in-progress'], ['status:shipped', ''], ['status:\tshipped', 'shipped']]) {
    if (statusOf(h) !== want) miss.push(`statusOf(${JSON.stringify(h)}) = ${JSON.stringify(statusOf(h))} (기대 ${JSON.stringify(want)})`);
  }
  const falsePos = p.filter((x) => /zz-escaped\.md/.test(x) || /^⑩ (shipped 오탐|enforce_from 앞 기록이|미래 enforce_from 판정 틀림)/.test(x) || /zz-shell.mjs:3/.test(x) || x.includes('FDR-000000-ok') || x.includes('FDR-000000-longhead') || x.includes('ADR-991231-ownerok') || x.includes('FDR-991231-stdowner') || /담당 없음: .*-000000-/.test(x) || x.includes('FDR-000000-rok') || x.includes('HO-000000-ok') || x.includes('FDR-000000-mockwip') || /scope 겹침.*FDR-000000-[cdf]/.test(x) || /참조 저장소 mockups/.test(x) || /ok-tool|validate\.mjs/.test(x) || /root_files\(pyproject/.test(x) || /ignored-bom/.test(x) || /참조 저장소 refclean에 고친 흔적/.test(x));
  falsePos.push(...p.filter((x) => /FDR-000004-close-(std-ok|lite-ok|example-delta-ok)\b/.test(x) || x.includes('FDR-000004-close-no-run: capability')));
  console.log(miss.length || falsePos.length ? `self-test FAIL (미검출: ${miss.join(', ')} · 오탐: ${falsePos.join(', ')})\n` + p.join('\n') : `self-test OK (${want.length}종 검출 · 기록 자리 3곳 · 프로젝트 도구)`);
  process.exit(miss.length || falsePos.length ? 1 : 0);
}
const root = process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : join(HERE, '..', '..');
if (IS_MAIN) {
const p = lint(root);
// --json: 기계 출력 한 줄(계약 harnessc.lint/1 — ADR-261201-script-json) · 종료 코드는 글 출력과 같다
//   warnings(O72 — 키 추가라 같은 버전): 막지 않는 보고(⑩ 이행 전 shipped의 스펙 병합). 수가 줄어드는 것이 진척
const w = p.warnings || [];
if (process.argv.includes('--json')) { console.log(JSON.stringify({ schema: 'harnessc.lint/1', ok: !p.length, violations: [...p], warnings: w })); process.exit(p.length ? 1 : 0); }
if (w.length) console.log(`harness lint 경고 ${w.length}건(막지 않음):\n- ` + w.slice(0, 10).join('\n- ') + (w.length > 10 ? `\n- … 외 ${w.length - 10}건(--json에 전부)` : ''));
if (p.length) { console.log('harness lint 위반 ' + p.length + '건:\n- ' + p.join('\n- ')); process.exit(1); }
console.log('harness lint OK');
}
