# Repository Guidelines

> **Governance**: Inherits shared policies from [[Governance/AGENTS.md]]. In case of conflict, this document takes precedence.


## Project Structure & Module Organization
This repo is a small Node.js proxy for Foundry VTT LLM workflows.
- `src/index.js` – Express server with the API routes and OpenAI proxy logic.
- `runner/` – Railway-hosted CLI runner (Codex/Claude) for prompt execution.
- `foundry-mcp/` – Foundry VTT module (client) with prompt panel and import dialog.
- `obsidian-agent/` – Local Obsidian vault agent for Foundry payloads (Express, CJS).
- `mcp-server/` – MCP server (stdio, TypeScript/ESM): live Foundry access, vault reading and payload generation via `@modelcontextprotocol/sdk`.

### Live bridge
`mcp-server` sessions → hub (`mcp-server/src/hub.ts`, 127.0.0.1:31416, started on demand, one per machine) ← WebSocket ← `foundry-mcp` module in the GM's browser tab.
- The module (`foundry-mcp/scripts/commands.js`) runs a fixed command list through Foundry's document API. Never add a script-execution command. Script macros and scene scripts are refused too.
- Servers are registered per project in Claude Code (`claude mcp add-json <name> <json> -s local`): `foundry` (Honkonomicon) and `foundry-vtm`. The mcp-switchboard router is retired. Each entry pins one world with `FOUNDRY_WORLD`. Unpinned servers can only read. A session also stays with the server address it first reached, so a local copy with the same world id cannot receive its writes. Raise `HUB_VERSION` in `config.ts` when hub behavior changes: newer sessions then replace a running older hub.
- State lives in `~/.config/foundry-mcp/`: `token` (pairing secret), `hub.log`, `backups/<world>/` (copies saved before every update and delete).
- Deletes, and updates to more than 10 documents, need a confirmation token from a preview call.
- This repo is public. Never commit text or data derived from rulebooks.

If you add modules, keep feature groupings under `src/` (e.g., `src/routes/`, `src/services/`).

## Build, Test, and Development Commands
- `npm install` – install dependencies (root proxy).
- `npm start` – run the proxy (uses `node src/index.js`).
- `cd mcp-server && npm install && npm run build` – build the MCP server (TypeScript → `dist/`).
- `cd mcp-server && node dist/server.js` – run the MCP server (stdio transport, requires `VAULT_PATH`; `FOUNDRY_WORLD` to allow writes; optional `FOUNDRY_HUB_PORT`, `FOUNDRY_ALLOWED_ORIGINS`).
- `cd mcp-server && npm run build && npm test` – run the tests (Vitest; also cover the module's scripts).

Node 18+ is required (see `package.json`). The root proxy and obsidian-agent are plain JavaScript (CJS). The MCP server is TypeScript (ESM) with its own `package.json` and build step.

## Coding Style & Naming Conventions
- Indentation: 2 spaces (match `src/index.js`).
- Naming: `camelCase` for variables/functions, `PascalCase` for classes, `kebab-case` for filenames.
- Prefer small, single-purpose helpers (e.g., request validation, auth, normalization).

If you introduce a formatter or linter (Prettier/ESLint), add configs at the repo root and treat them as source of truth.

## Testing Guidelines
Tests live in `mcp-server/test/*.test.ts` and run with Vitest in CI. Build first: one test drives the compiled server.

## Commit & Pull Request Guidelines
Git history uses concise, imperative messages (e.g., “Harden proxy with CORS…”). Keep commits scoped and readable.
PRs should include:
- Summary of changes
- Testing notes (even if “not run”)
- Any relevant logs or screenshots for behavior changes

## Security & Configuration Tips
This service depends on environment variables:
- `PROXY_TOKEN` – required for request auth.
- `OPENAI_API_KEY` – required for upstream calls.
- Optional: `OPENAI_BASE_URL`, `DEFAULT_MODEL`, `ALLOWED_ORIGINS`, `REQUEST_TIMEOUT_MS`, `MAX_PROMPT_CHARS`.

Do not commit secrets. Provide examples in `.env.example` if you add local config.

## API Surface (Quick Reference)
- `POST /v1/generate` – main generation endpoint for Foundry module requests.
- `GET /v1/providers` – provider/model metadata.
- `GET /health` – health check.

## Agent-Specific Instructions
Keep this document updated as structure, commands, and tooling evolve.

## Next Steps Source of Truth
- Active next steps are GitHub-first and deterministic.
- Follow this fallback order verbatim: `Project item -> repo issues -> explicit no tracked next step`.
- `MEMORY.md` is historical context only, and is not authoritative for active next steps.

## Work Intake

Open issues and task backlog tracked in **Engineering Portfolio** (GitHub Projects #3):
https://github.com/users/breynol01/projects/3

To add work: open a GitHub issue in this repo and it will appear in the project automatically.

## Vampire (WoD5e) tools
- `vtm_create_pc/npc/item/coterie` build documents; names are checked against the live world's own lists.
- `vtm_load_library` loads rules JSON from the vault's `09_Rules/Foundry Data/` into world compendiums, updating items or ready-made characters with the same type and name. `"labelOnly": true` on an item or glossary term marks a name that is also an ordinary word: it is explained as a label, never inside a sentence.
- `vtm_sync_note` turns vault notes into actors and journals and writes `foundry_uuid` back. It reports missing stats and never invents them. Headings of any level that say Secrets, Notes, Storyteller, GM or Private, and callouts titled that way, go on a Storyteller-only page; `%%comments%%` are dropped (`src/wod5e/note.ts`, tested in `test/private-text.test.ts`). A note whose `foundry_uuid` belongs to another note is refused.
- This repo is public. Never commit text or data taken from a rulebook; it lives in the vault.
- Live check: `FOUNDRY_WORLD=vtm node mcp-server/scripts/smoke-live.mjs` (creates and removes `ZZ Test` documents).

- `foundry-mcp/scripts/picker.js`: on WoD5e sheets, the **+** beside Clan and Predator Type offers the ones in the compendiums and Items tab, and a swap button changes the current one.
- `foundry-mcp/scripts/clan-disciplines.js`: adding a clan to a vampire shows its Disciplines (from `flags.foundry-mcp.disciplines` on the clan item) at 0 dots; removing it hides the unused ones.
- `foundry-mcp/scripts/powers.js`: raising a Discipline on an open sheet asks for one power per dot, by level, amalgam and prerequisite (`flags.foundry-mcp.requires` on the power). The sheet's + uses the same list. Edits made through the bridge pass `foundryMcpBridge` so they never open dialogs.
- `foundry-mcp/scripts/picker.js`: also lists merits, flaws, backgrounds, weapons and armor behind the sheet's + buttons.
- `foundry-mcp/scripts/predator.js`: after a predator type is picked, one window offers what it gives (`flags.foundry-mcp.grants` on the type) and adds it. What was added is recorded in `flags.foundry-mcp.gained` on the character's copy, so changing the type or the choices, or removing the type, takes it back first. Advantages picked again are kept as they are.
- `foundry-mcp/scripts/choose.js`: the shared choice dialog.
- `foundry-mcp/scripts/tooltips.js`: rules keywords show their meaning on hover in WoD5e windows, chat and journals. Definitions come from journals flagged `flags.foundry-mcp.glossary` (loaded with `vtm_load_glossary`; a file with `"tooltips": false`, such as the rules reference, only makes a journal) and from compendium items. Clickable labels are never re-wrapped, because WoD5e handlers may read the clicked element.
- `foundry-mcp/scripts/library.js`: loads every visible item of a type, and `readable()` strips secret blocks from rules text for players. Pass any stored HTML through it before showing it. `summary()` cuts an entry at its first `<hr>`: hover cards show the part above it, opened entries show all of it.
