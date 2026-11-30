# 실측 F — Continue(VS Code 확장 2.0.0)에서 하네스 판정을 거치게 하는 법

> 근거는 설치된 확장 번들(`continue.continue-2.0.0-win32-x64/out/extension.js` · `gui/assets/index.js` · `config-yaml-schema.json`)을 직접 읽은 것이다. 줄 번호는 2.0.0 기준이고 판이 바뀌면 달라진다.

## 확인한 사실

| 사실 | 근거 |
|---|---|
| 루트 `AGENTS.md`(없으면 `AGENT.md`·`CLAUDE.md`)를 **항상 적용 규칙**으로 읽는다 | `SUPPORTED_AGENT_FILES = ["AGENTS.md", "AGENT.md", "CLAUDE.md"]` · `loadMarkdownRules` → `alwaysApply: true` (extension.js:258458~) |
| 저장소의 `.continue/<블록>/*.yaml`을 불러온다 — 블록: models·context·data·mcpServers·rules·prompts·docs | `BLOCK_TYPES`(223453) · `loadConfigYaml` → `getAllDotContinueDefinitionFiles(… includeGlobal: true, includeWorkspace: true …)`(799101) |
| stdio MCP 서버 블록: `name · command · args · env · cwd` | `stdioMcpServerSchema`(223218) |
| `cwd`를 비우면 워크스페이스 루트에서 띄운다 | `resolveCwd` → `resolveWorkspaceCwd(void 0)`(277107) |
| 도구 정책(Ask/Automatic/Excluded) UI 값은 웹뷰 localStorage `persist:root`의 `ui.toolSettings` — 파일로 배포할 수 없다 | gui index.js `setToolPolicy` · `localStorage.getItem("persist:root")` |
| **모델 설정 `chatOptions.toolOverrides.<도구>.disabled: true`는 그 도구를 모델에 보내기 전에 목록에서 뺀다** — 파일(config.yaml)에 있으므로 스크립트로 넣을 수 있다 | `applyToolOverrides`: `if (override.disabled) { toolsByName.delete(override.name) }`(242686) · `streamChat`에서 적용(243547) · GUI `streamNormalInput`에서도 적용 |
| 훅은 없다 | `PreToolUse` 0건 · 도구 실행 전 외부 호출 지점 없음 |

## 내장 도구 (2.0.0)

쓰기·실행: `create_new_file` · `edit_existing_file` · `single_find_and_replace` · `multi_edit` · `run_terminal_command` · `create_rule_block`
읽기: `read_file` · `read_file_range` · `read_currently_open_file` · `ls` · `view_subdirectory` · `view_repo_map` · `view_diff` · `file_glob_search` · `grep_search` · `codebase` · `fetch_url_content` · `search_web` · `request_rule` · `read_skill`

## 배치

**저장소에 둔다 (한 번 · 모든 PC 공통)** — `.continue/mcpServers/harness.yaml`

```yaml
name: harness
version: 0.0.1
schema: v1
mcpServers:
  - name: harness
    command: node
    args: [.harness/scripts/harness-mcp.mjs]   # cwd 생략 = 워크스페이스 루트
```

**PC마다 한 번 (설정 스크립트가 쓴다)** — `~/.continue/config.yaml`의 모든 모델에

```yaml
    chatOptions:
      toolOverrides:
        create_new_file:         { disabled: true }
        edit_existing_file:      { disabled: true }
        single_find_and_replace: { disabled: true }
        multi_edit:              { disabled: true }
        run_terminal_command:    { disabled: true }
        create_rule_block:       { disabled: true }
```

## 한계

- `toolOverrides`는 **모델마다** 붙는다 — 사용자가 모델을 새로 넣으면 그 모델엔 내장 쓰기 도구가 돌아온다. 설정 스크립트에 `--check`를 두어 세션 카드가 경고하게 한다.
- MCP 도구로 바꾸면 내장 편집의 diff 미리보기·적용 화면을 잃는다(MCP 결과는 텍스트).
- 셸 문자열 판정의 한계(`node -e` 내부 쓰기)는 그대로다 — 실측 F 10번 → 게이트 B가 받는다.
- 확장 판이 바뀌면 도구 이름·키가 바뀔 수 있다 — `--check`가 "모르는 도구 이름" 경고(`applyToolOverrides`가 내는 것과 같은 판정)를 낸다.
- 회사 LLM 중계(OpenAI 호환)를 쓰는 경우: 요청의 `tools` 배열에서 위 6개 이름을 빼거나 거부하면 PC 설정 없이도 중앙에서 같은 효과 — 중계 운영 쪽 몫이라 방법론 코어에는 넣지 않는다(실측하지 않음).
