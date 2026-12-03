#!/usr/bin/env node
// template-integrity.mjs — 템플릿 저장소를 프로젝트 manifest 없이 판별할 수 있는, 커밋된 무결성 기준을 만든다.
// 익스텐션은 신뢰한 base 커밋에서 이 파일을 읽고 그 커밋의 코어를 대조한다. 작업 트리의 가변 코드를 신뢰 기준으로 쓰지 않는다.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { hashCore, sha } from './lib/core-files.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
export const OUTPUT = '.harness/template-integrity.json';
const SOURCE_FILES = ['harness.yaml', 'init.mjs'];
const rd = (p) => readFileSync(p, 'utf8');
const normalizedHash = (p) => sha(rd(p).replace(/\r\n/g, '\n'));
const scalar = (text, key) => ((text.match(new RegExp(`^\\s*${key}:\\s*([^#\\n]*?)\\s*(#.*)?$`, 'm')) || [])[1] || '').trim().replace(/^["']|["']$/g, '');

export function manifest(root) {
  const yaml = rd(join(root, 'harness.yaml'));
  const source = {};
  for (const rel of SOURCE_FILES) {
    const p = join(root, rel);
    if (!existsSync(p)) throw new Error(`템플릿 기준 파일이 없다: ${rel}`);
    source[rel] = normalizedHash(p);
  }
  return {
    schema: 'harnessC.template-integrity',
    version: 1,
    coreVersion: scalar(yaml, 'harness'),
    projectPlaceholder: scalar(yaml, 'project'),
    upstreamRepo: scalar(yaml, 'repo'),
    source,
    core: hashCore(root),
  };
}

export const render = (root = ROOT) => JSON.stringify(manifest(root), null, 2) + '\n';

export function check(root = ROOT) {
  const p = join(root, OUTPUT);
  if (!existsSync(p)) return { ok: false, message: `${OUTPUT}가 없다 — node .harness/scripts/template-integrity.mjs --write` };
  const want = render(root), have = rd(p);
  return have === want ? { ok: true, message: 'template integrity OK' } : { ok: false, message: `${OUTPUT}가 현재 템플릿과 다르다 — node .harness/scripts/template-integrity.mjs --write` };
}

function selfTest() {
  const t = mkdtempSync(join(tmpdir(), 'harness-template-integrity-'));
  const fails = [];
  try {
    mkdirSync(join(t, 'rules'), { recursive: true });
    writeFileSync(join(t, 'harness.yaml'), 'harness: 9.8.7\nproject: "{{PROJECT_NAME}}"\nupstream:\n  repo: owner/template\n');
    writeFileSync(join(t, 'init.mjs'), '// init\n');
    writeFileSync(join(t, 'rules', 'product.md'), '# {{PROJECT_NAME}}\n');
    const a = manifest(t);
    if (a.schema !== 'harnessC.template-integrity' || a.version !== 1 || a.coreVersion !== '9.8.7') fails.push('스키마·버전');
    if (a.projectPlaceholder !== '{{PROJECT_NAME}}' || a.upstreamRepo !== 'owner/template') fails.push('템플릿 표지·upstream');
    if (!a.source['init.mjs'] || !a.source['harness.yaml']) fails.push('출처 해시');
    mkdirSync(join(t, '.harness'), { recursive: true }); writeFileSync(join(t, OUTPUT), render(t));
    if (!check(t).ok) fails.push('생성 직후 check');
    writeFileSync(join(t, 'init.mjs'), '// changed\n');
    if (check(t).ok) fails.push('출처 변경 미검출');
  } catch (e) { fails.push(e.message); }
  finally { rmSync(t, { recursive: true, force: true }); }
  console.log(fails.length ? `self-test FAIL: ${fails.join(' · ')}` : 'self-test OK (스키마·표지·upstream·출처 해시·최신성)');
  return fails.length ? 1 : 0;
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) process.exit(selfTest());
if (args.some((a) => !['--check', '--write'].includes(a)) || (args.includes('--check') && args.includes('--write'))) {
  console.error('사용: node .harness/scripts/template-integrity.mjs [--write | --check | --self-test]'); process.exit(2);
}
if (args.includes('--check')) { const r = check(); console.log(r.message); process.exit(r.ok ? 0 : 1); }
const out = join(ROOT, OUTPUT); writeFileSync(out, render()); console.log(`${OUTPUT} 갱신`);
