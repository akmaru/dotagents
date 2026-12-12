# dotagents

Personal AI agent skills managed as an [APM](https://github.com/microsoft/apm) marketplace.

## Skills

| Skill | Description |
|-------|-------------|
| [grill-me](packages/grill-me/.apm/skills/grill-me/SKILL.md) | Interview the user relentlessly about a plan or design until reaching shared understanding |
| [grill-with-docs](packages/grill-with-docs/.apm/skills/grill-with-docs/SKILL.md) | Same interview inside a repo, in rounds with recommended answers, writing resolved terms to `CONTEXT.md` and hard-to-reverse decisions to MADR ADRs as you go |
| [beads](packages/beads/.apm/skills/beads/SKILL.md) | Beads issue tracking workflow — create/update/close issues around every task |
| [rust](packages/rust/.apm/skills/rust/SKILL.md) | Rust development workflow with rust-analyzer LSP integration |
| [madr-writer](packages/madr-writer/.apm/skills/madr-writer/SKILL.md) | Author Architecture Decision Records in MADR format |
| [refine-design](packages/refine-design/.apm/skills/refine-design/SKILL.md) | Pressure-test and refine a design decision — alternatives, trade-offs, consistency |
| [context-budget](packages/context-budget/.apm/skills/context-budget/SKILL.md) | Measure Claude Code context usage and reduce it with evidence (measurement lives in `user/bin/claude-context.py`) |
| [glossary](packages/glossary/.apm/skills/glossary/SKILL.md) | The single source of the glossary format (`CONTEXT.md` / `CONTEXT-MAP.md`); every package that handles the glossary depends on it |
| [ontology](packages/ontology/.apm/skills/ontology/SKILL.md) | Add structure to the glossary (kinds, is-a, disjointness/coverage, relations, axioms, cases); grill it, sync it, and verify it statically or with Alloy |
| [skill-creator](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/skill-creator) | Create new skills, improve existing skills, and measure skill performance |

## Usage

### Install via APM marketplace

```bash
apm marketplace add akmaru/dotagents
apm install grill-me@dotagents
```

### User scope (all projects)

```bash
apm install -g grill-me@dotagents
```

### Project scope (current project only)

```bash
apm install grill-me@dotagents
```

### Use via MCP (`https://skills.akmaru.dev/mcp`)

The skills are also served through the MCP Skills extension, so you can use them without installing via APM. Only
the entries of `marketplace.packages` in the root `apm.yml` whose source is under `./packages/` are served, and their
names carry the `dotagents` prefix ([skills-mcp/README.md](skills-mcp/README.md),
[ADR 0030](docs/adr/0030-skills-mcp-server-image-in-dotagents.md)). The server requires no authentication.

**Claude Code** ([Claude Code: MCP](https://code.claude.com/docs/en/mcp))

```bash
claude mcp add --transport http --scope user akmaru-dotagents https://skills.akmaru.dev/mcp
claude mcp list   # akmaru-dotagents shows as Connected
```

- The server is also in `mcp/master-mcp.json`, so `sync-mcp.sh` (run by `./install.sh`) registers it for Claude Code,
  VS Code and GitLab Duo under the same name. The command above is for machines without this setup.
- With `--scope user`, the server is available in every repository you start Claude Code in.
- Restart Claude Code, then check that `/mcp` shows `akmaru-dotagents` as connected and that `/skills` lists the
  dotagents skills.
- On a machine where the same skills are also installed via APM, each skill is visible through both routes. To check
  the MCP route on its own, try it on a machine without the APM install.

**claude.ai** ([Get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp))

1. In claude.ai, open "Customize" (settings) → "Connectors" and click "Add custom connector".
2. Enter a name (e.g. `akmaru-dotagents`) and the URL `https://skills.akmaru.dev/mcp`. Leave authentication off.
3. In a new chat, check that the connector is enabled, then ask for a skill by name.

- On a personal Pro / Max plan you can add it yourself. On a Team / Enterprise plan an Owner adds it from the
  organization settings.
- The authentication setting cannot be changed later. To change it, remove the connector and add it again.
- claude.ai connects to the server from Anthropic's cloud, not from your device, so the server must be reachable from
  the internet.

## User-level agent config (`user/`)

`user/` holds personal user-scope config for Claude Code. It is **not** an
APM package and is not listed in the marketplace — it is distributed by native symlink instead of `apm compile`
(see [docs/adr/0004](docs/adr/0004-user-config-distribution-symlink-import.md)).

```
user/
├── AGENTS.md      # canonical cross-agent global prompt
├── CLAUDE.md      # @import AGENTS.md + Claude-specific additions (work import)
├── settings.json  # Claude Code settings
├── rules/         # Claude-only, path-scoped rules (recursive, paths: frontmatter)
├── agents/        # agent role definitions (researcher / designer / critic / verifier / reviewer), one file per role
├── workflows/     # saved dynamic workflows: one per SCC (/design, /build, /review) + /web-research (model-pinned copy of /deep-research)
├── bin/           # hook and status-line scripts (workflow-graph-*.sh, hindsight-retain-hook.sh, ...)
└── install.sh     # symlinks the above into ~/.claude
```

## Setup (`install.sh`, `mcp/`, `hindsight/`)

```bash
./install.sh
```

Installs the Claude Code CLI, then runs `user/install.sh`, `mcp/install.sh` and `hindsight/install-client.sh`. Network access is confined
to this top-level script so the ones it calls stay purely local (which is what lets `tests/test_install.py`
exercise them against a throwaway HOME).

On Windows, run the same script from Git Bash ([ADR 0031](docs/adr/0031-windows-install-via-git-bash.md)).
Enable Developer Mode first (Settings > System > For developers) so `ln -s` can create native symlinks,
and install the prerequisites:

```bash
winget install jqlang.jq     # the script links a shim that makes jq.exe print LF
uv tool install apm-cli
uv python install --default  # puts python3 on PATH for claude-context.py
./install.sh
```

| Path | Purpose |
|------|---------|
| `mcp/` | MCP server config, synced to Claude Code / Desktop / VS Code / GitLab Duo — see [mcp/README.md](mcp/README.md) |
| `hindsight/` | [Hindsight](https://github.com/vectorize-io/hindsight) agent memory: server and client setup — see [hindsight/README.md](hindsight/README.md) |

`install.sh` also runs `hindsight/install-client.sh`. The server itself runs on a k3s cluster managed in
[akmaru/ai-cluster](https://github.com/akmaru/ai-cluster) (private); the client only needs the API key registered locally (Keychain / libsecret / file — the
script prints the options and skips itself when the key is missing, so the rest of the install still completes).

- `AGENTS.md` is the single source of truth. `CLAUDE.md` imports it without duplication
  ([docs/adr/0005](docs/adr/0005-agents-md-canonical.md)).
- `agents/*.md` are role definitions the main session delegates to (sub-agents), gated by
  `disallowedTools`; they are symlinked per file into
  `~/.claude/agents/` ([docs/adr/0014](docs/adr/0014-agent-roles-dual-key-per-file-symlink.md)). Generic
  names such as `critic` can be shadowed by a project's own `.claude/agents/`. The `explainer` role runs as a
  persistent session in a herdr pane ([docs/design/explainer-pane.md](docs/design/explainer-pane.md)).
- The overall workflow is modelled as three strongly connected components (design / build / review),
  each holding one ledger file and leaving on recurrence rather than an iteration cap
  ([docs/adr/0018](docs/adr/0018-workflow-graph-three-sccs.md)). Inside each SCC a saved workflow
  (`workflows/*.js`, linked into `~/.claude/workflows/`) runs the machine nodes; the main session handles the
  human nodes following the `workflow-graph` skill; hooks in `bin/` inject the ledger state on every prompt and
  refuse `gh pr create` / `gh pr merge` until the exit condition holds
  ([docs/adr/0020](docs/adr/0020-workflow-graph-control-flow.md),
  [docs/design/workflow-graph.md](docs/design/workflow-graph.md)).

Install:

```bash
user/install.sh
```

## Adding a skill

1. Create the package under `packages/<name>/` with the skill at `.apm/skills/<name>/SKILL.md`,
   following the [agentskills.io spec](https://agentskills.io/specification):

```markdown
---
name: <name>
description: <what it does and when to use it, max 1024 chars>
---

## Instructions
...
```

2. Add a package manifest `packages/<name>/apm.yml`:

```yaml
name: <name>
version: 0.1.0
description: <short description>
author: akmaru
license: MIT
includes: auto
dependencies:
  apm: []
  mcp: []
```

3. Register the package in the root `apm.yml` `marketplace.packages` block:

```yaml
marketplace:
  packages:
    - name: <name>
      source: ./packages/<name>
```

4. Regenerate the marketplace index, then add the skill to the tables in this README and `CLAUDE.md`:

```bash
apm pack
```

## Development

Dev tools (pytest / pyyaml / pre-commit) are managed by [uv](https://docs.astral.sh/uv/) and stay
project-local — no global installs required.

```bash
uv sync                    # provision dev tools into .venv
uv run pre-commit install  # enable the pre-commit hooks
uv run pytest tests/ -v
```

The pre-commit hook runs `apm pack --check-clean` to verify the checked-in
`.claude-plugin/marketplace.json` matches `apm.yml` (see [docs/adr/0003](docs/adr/0003-marketplace-source-of-truth.md)),
so it requires `apm` on `PATH`.

`tests/test_e2e_marketplace.py` drives the real consumer UX end-to-end
(`apm marketplace add` → `apm install <pkg>@dotagents` → skill deployed) in an isolated `HOME`.
The `apm` CLI comes from the `apm-cli` dev dependency, so `uv run pytest` exercises it both
locally and in CI (it is skipped only if `apm` is not on `PATH`). Tests run automatically on push
and pull requests via GitHub Actions.
