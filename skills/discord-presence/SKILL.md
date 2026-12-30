---
name: discord-presence
description: Manage Google Antigravity Discord Rich Presence status, language (EN/FR), Discord Application Client ID, privacy mode, pause/resume, templates, preview, and live IPC test.
---

# Discord Rich Presence

Use the bundled CLI to inspect or configure Discord Rich Presence without editing internal config files by hand:

```sh
PLUGIN_CLI="${PLUGIN_ROOT:-$HOME/.gemini/config/plugins/discord-presence}/src/cli.mjs"
node "$PLUGIN_CLI" status
```

## Common Commands

| Action | Command |
| :--- | :--- |
| Check daemon, socket, and active activity | `node "$PLUGIN_CLI" status` |
| Preview formatted Discord activity payload | `node "$PLUGIN_CLI" preview` |
| Test live Discord IPC connection | `node "$PLUGIN_CLI" test` |
| Switch language (`en`, `fr`, or `auto`) | `node "$PLUGIN_CLI" lang fr` |
| Set Discord Application Client ID | `node "$PLUGIN_CLI" client-id <APPLICATION_ID>` |
| Pause / resume presence | `node "$PLUGIN_CLI" pause` / `node "$PLUGIN_CLI" resume` |
| Toggle privacy mode (hide title & workspace) | `node "$PLUGIN_CLI" privacy on` / `off` |
| Get full configuration | `node "$PLUGIN_CLI" config get` |
| Update any option or template | `node "$PLUGIN_CLI" config set <key> <value>` |
| Reset configuration to defaults | `node "$PLUGIN_CLI" config reset` |

## Configuration Keys

- `locale`: `"auto"`, `"en"`, or `"fr"`
- `clientId`: Discord Application ID (numeric string)
- `privacyMode`: `true` / `false` (hides conversation title and workspace name)
- `showTitle`, `showWorkspace`, `showModel`, `showToolActivity`, `showTimestamp`: booleans
- `resetTimerOnWorkspaceChange`: boolean
- `pollIntervalSeconds`: `1..60` (default `3`)
- `idleTimeoutSeconds`: `15..86400` (default `300`)
- `clearOnIdle`: boolean (default `false`)
- `largeImage`: HTTPS URL or Discord Developer Portal asset key
- `smallImage`: optional HTTPS URL or asset key for the small circular badge (leave empty to automatically use the active model's logo with its name on hover)
- `templates.detailsActive`, `templates.stateActive`, `templates.detailsIdle`, `templates.stateIdle`, `templates.largeImageText`, `templates.smallImageText`

## Notes

- Changes saved via the CLI take effect immediately because the sidecar watches `~/.gemini/antigravity/discord-presence/config.json`.
- If the sidecar is not yet running after first install in the Antigravity App, restarting the app starts it automatically.
- If you also use VS Code with a patched `icrawl.discord-vscode` extension reading Antigravity state, set `"discord.antigravityMode": "off"` in VS Code to avoid duplicate presence updates.
