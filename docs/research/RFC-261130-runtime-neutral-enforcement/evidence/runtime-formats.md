# 실측 C·D — 런타임별 쓰기 전 가로채기·선언형 권한 (공식 문서 · 2026-11-30)

> 웹 조회 하위 에이전트의 보고를 옮겼다. 「요약」 표시는 페이지 원문이 아닌 요약 — 어댑터 구현 전에 원문으로 다시 확인한다.
> developers.openai.com/codex/* 는 learn.chatgpt.com 으로 308 리다이렉트된다.

## Codex CLI — https://learn.chatgpt.com/docs/hooks · /codex/permissions · /codex/config-file/config-reference

- 이벤트(요약): SessionStart · SessionEnd · PreToolUse · PermissionRequest · PostToolUse · UserPromptSubmit · PreCompact · PostCompact · SubagentStart · SubagentStop · Stop · PreModelRequest · PostModelRequest · Interrupt
- PreToolUse stdin(요약): session_id · transcript_path · cwd · hook_event_name · model · permission_mode · turn_id · tool_name · tool_use_id · tool_input
  - 셸: tool_name `Bash`, `tool_input.command` · 파일 편집: tool_name `apply_patch`, `tool_input.command`(패치 본문 — 파일 경로 칸 없음)
- 거부(요약): exit 2 + stderr, 또는 stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}` — **Claude Code와 같은 모양**. 구형 `{"decision":"block"}`도 허용. PreToolUse에서 `ask` 미지원
- 위치: 프로젝트 `.codex/hooks.json`(신뢰된 프로젝트 레이어에서만) · config.toml `[hooks]` · 사용자 `$CODEX_HOME/hooks.json`
- 신뢰(원문): "Non-managed hooks must be reviewed and trusted before they run." — 해시에 묶여 바뀌면 재신뢰 전까지 건너뜀
- matcher: apply_patch에도 걸림. Edit/Write를 apply_patch 별칭으로 씀
- **선언형 파일 권한**(요약): 권한 프로필로 워크스페이스 안 하위 경로를 read로 둘 수 있다 — 샌드박스(OS)가 집행
  ```toml
  [permissions.project-edit.filesystem.":workspace_roots"]
  "." = "write"
  ".devcontainer" = "read"
  ```
  "More specific entries override broader entries." · `default_permissions`로 지정 · deny 글롭 `"**/*.env" = "deny"` · `:workspace`는 .git·.agents·.codex를 기본 read-only

## Gemini CLI — https://geminicli.com/docs/hooks/reference/ · /docs/reference/policy-engine/ · /docs/reference/tools/

- 문서 상단 공지: "Gemini CLI was replaced by Antigravity CLI on June 18th, 2026" — 대상 런타임 자체가 바뀌는 중
- BeforeTool stdin(원문): tool_name · tool_input · mcp_context · original_request_name + session_id · transcript_path · cwd · hook_event_name · timestamp
- 거부(원문): stdout `{"decision":"deny","reason":"…"}`(별칭 block) 또는 exit 2. **그 밖의 종료 코드는 경고만 하고 진행(fail-open)**
- 도구 이름: `write_file`(file_path, content) · `replace`(file_path, old_string, new_string…) · `run_shell_command`(command, dir_path…)
- 정책 엔진(원문 예):
  ```toml
  [[rule]]
  toolName = "write_file"
  argsPattern = '"file_path":".*\.env"'
  decision = "deny"
  ```
  **Workspace tier(`.gemini/policies`)는 원문상 "currently non-functional"(issue #18186)** — 저장소로 배포 불가, 사용자 `~/.gemini/policies/`만

## Cursor — https://cursor.com/docs/agent/hooks

- 이벤트 21개(요약) — 쓰기 전 전용 이벤트는 없고 `preToolUse` matcher `Write`로 가로챈다(`afterFileEdit`은 사후)
- preToolUse 응답(요약): `"permission": "allow"|"deny"` + user_message · agent_message · updated_input · exit 2도 차단
- 위치: `<project-root>/.cursor/hooks.json` — 원문 "Require the workspace to be trusted to run"
- fail-open(원문): "Other exit codes - Hook failed, action proceeds (fail-open by default)" · `failClosed: true` 설정 시 크래시·타임아웃도 차단

## Continue — https://docs.continue.dev/ide-extensions/agent/how-to-customize · /cli/tool-permissions · /reference

- **훅 없음**(세 페이지 모두)
- IDE: 도구 정책 Ask First · Automatic · Excluded("Do not send the tool to the model") — 원문 "Tool policies are stored locally per user." config 키 없음 → **저장소로 배포 불가**
- CLI: `~/.continue/permissions.yaml` allow/ask/exclude, 경로 글롭 `Write(**/*.ts)` — 사용자 단위, 프로젝트 파일 없음
- config.yaml: `mcpServers` · rules `uses: file://…`

## Claude Code — https://code.claude.com/docs/en/permissions

- `Tool(specifier)` · Write는 `Edit(docs/**)`로 · "A Read deny rule also blocks the Edit and Write tools on the same path" · deny → ask → allow 순
- 한계(원문): Bash 리다이렉트·하위 프로세스는 우회 가능 — "Permission rules are enforced by Claude Code, not by the model." 엄격한 격리는 샌드박스
