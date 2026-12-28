# Foundry MCP Module

Minimal client-only Foundry VTT module that connects to the MCP proxy and imports JSON payloads into Foundry documents.

## Live bridge
Lets Claude read and edit the world while a GM has it open.

1. On the computer running the MCP server, copy the pairing token: `pbcopy < ~/.config/foundry-mcp/token`
2. In Foundry: *Configure Settings → Foundry MCP → Bridge pairing token*. Paste and save.
3. Allow the browser's prompt to connect to apps on this device. Use a Chromium browser; Safari may block the connection.

The settings are stored in this browser only. Only GMs connect, and only one GM tab per world is active at a time.

## On Vampire (WoD5e) sheets
- Pick a clan, predator type, merit, flaw, background, weapon or armor from the sheet's + buttons. Choices come from the world's compendiums and Items tab.
- Choosing a clan shows its Disciplines. Adding a Discipline dot asks which power to take.
- Choosing a predator type offers what it gives. Changing or removing it takes the old gains back.
- Rest the pointer on a rules keyword, or the name of a weapon or piece of gear, for about half a second to see what it means.

The module ships no rulebook content. It shows whatever the world's compendiums hold.

## Settings
- **Live bridge / Bridge pairing token / Bridge address**: see above.
- **Runner URL**: Base URL of the runner (e.g., `https://your-app.up.railway.app`).
- **Runner Token**: Shared secret sent in `X-Foundry-Runner-Token`.

## Prompt Panel
Open **Prompt Panel** from module settings to send a prompt to the runner. The response and JSON payload will display in the panel and can be imported directly.

## Local MCP + Tunnel (Forge)
If your MCP server runs locally, use a tunnel to expose it to Forge:

1. Run MCP on `localhost:8787`.
2. Start a Cloudflare tunnel: `./scripts/start-tunnel.sh`
3. Paste the tunnel URL into **Runner URL**.
4. Use your MCP token as **Runner Token** (sent in `X-Foundry-Runner-Token`).

## Obsidian mode (Prompt Panel)
Select provider **obsidian** to request payloads from the local Obsidian agent. Optionally provide comma-separated paths and a type filter.

## Import Payload Schema (MVP)
Paste JSON into the Import dialog using the following shapes.

### Single document
```json
{
  "document": {
    "type": "JournalEntry",
    "data": {
      "name": "MCP Journal",
      "content": "<p>Hello from Codex.</p>"
    }
  }
}
```

### Multiple documents
```json
{
  "documents": [
    {
      "type": "Item",
      "data": { "name": "MCP Potion", "type": "consumable" }
    },
    {
      "type": "JournalEntry",
      "data": { "name": "MCP Notes", "content": "<p>Notes...</p>" }
    }
  ]
}
```

### Create compendium then add documents
```json
{
  "compendiums": [
    {
      "name": "mcp-items",
      "label": "MCP Items",
      "type": "Item",
      "package": "world"
    }
  ],
  "documents": [
    {
      "type": "Item",
      "pack": "world.mcp-items",
      "data": { "name": "MCP Sword", "type": "weapon" }
    }
  ]
}
```

## Notes
- `type` should match Foundry document types (e.g., `JournalEntry`, `Item`, `Actor`, `Scene`).
- `data` should match the document schema for that type.
- `pack` must be the full pack key (e.g., `world.mcp-items`).
