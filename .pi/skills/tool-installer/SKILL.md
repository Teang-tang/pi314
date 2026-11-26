---
name: tool-installer
description: Add new capabilities to this Pi project by installing MCP servers or skills into .pi/. Use when the user asks for a new tool, integration, or data source that is not already available.
---

# Adding tools to this project

Two ways to add a capability. Prefer skills for instructions/workflows, MCP for live services and APIs.

## Skills

A skill is a directory under `.pi/skills/<name>/` with a `SKILL.md`:

```markdown
---
name: my-skill
description: One line: what it does and when to use it.
---

Steps, commands, examples, and pitfalls.
```

The description is what the agent sees before loading the skill, so make it searchable. Skills load on demand; a skill under `.pi/skills/` is available after the next session start (`/reload` or restart).

## MCP servers

Edit `.pi/mcp.json` (project scope; the gateway runs with the project trusted, so this file is read):

```json
{
  "mcpServers": {
    "fetch": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-fetch"] },
    "search": { "command": "npx", "args": ["-y", "some-search-mcp"], "exposure": "deferred" }
  }
}
```

- `command`/`args` for stdio servers, or `url` for Streamable HTTP.
- `exposure`: `direct` (tools always visible), `deferred` (loaded on demand by `tool_search`), `codemode` (callable from codemode scripts), `hidden`.
- After editing, restart Pi (or `/mcp reload`) and check `/mcp` for connection errors.

Global servers live in `~/.pi/agent/mcp.json`; project entries override `enabled`, `exposure`, and `toolExposure` only.

## Finding servers

Search npm for `mcp-server-*` or `*-mcp`, or the MCP registry. Check the package's README for required API keys, and prefer servers without credentials when the task allows it. Install only what the task needs; every server is code running on this machine.
