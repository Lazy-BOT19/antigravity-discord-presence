<div align="center">
  <img src="assets/logo.svg" alt="Antigravity Discord Rich Presence logo" width="96" height="96" />
  <h1>antigravity-discord-presence</h1>
  <p>Discord Rich Presence plugin for Google Antigravity with live lifecycle hooks, a persistent background sidecar, and bilingual EN/FR output.</p>
  <p>
    <img src="https://img.shields.io/badge/node-%3E%3D22.5-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.5" />
    <img src="https://img.shields.io/badge/dependencies-0-475569?style=flat-square" alt="Zero dependencies" />
    <img src="https://img.shields.io/badge/lang-EN%20%2F%20FR-5865F2?style=flat-square" alt="EN / FR" />
    <img src="https://img.shields.io/badge/license-MIT-334155?style=flat-square" alt="MIT License" />
  </p>
  <p>
    <a href="#features">Features</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#installation">Installation</a> ·
    <a href="#discord-application-setup">Discord Setup</a> ·
    <a href="#configuration">Configuration</a> ·
    <a href="#cli-reference">CLI</a> ·
    <a href="#license">License</a>
  </p>
</div>

## Features

- Displays live Google Antigravity activity on your Discord profile: conversation title, active tool/file action, workspace name, elapsed timer, and the active AI model's logo + name in the small circular badge (`small_image` / `small_text` on hover) so the main status lines stay concise.
- Zero runtime dependencies: pure Node.js ES modules using built-in `node:net` for Discord IPC and read-only `node:sqlite` for conversation metadata.
- Dual-mode operation: runs as a managed Antigravity App **sidecar** (`sidecars/discord-rpc/sidecar.json`), and falls back to an auto-spawned ephemeral daemon from lifecycle hooks when used outside the App (CLI/IDE).
- Bilingual interface and activity strings in **English (`en`)** and **French (`fr`)**, with automatic locale detection (`auto`).
- Privacy controls (`privacyMode`, `showTitle`, `showWorkspace`, `showModel`, `showToolActivity`, `clearOnIdle`) and customizable templates.
- Safe by design: hooks always fail open with strict protojson responses, and IPC updates are deduplicated and rate-limited.

## Architecture

```mermaid
flowchart LR
  AG["Google Antigravity"] -->|"hooks.json events"| H["src/hook.mjs"]
  H -->|"atomic write"| LS["live-state.json"]
  AG -->|"conversation_summaries.db (ro)"| D["src/daemon.mjs"]
  LS -->|"fs.watch"| D
  CFG["config.json"] -->|"fs.watch"| D
  D -->|"Discord IPC socket"| DC["Discord Desktop"]
```

## Requirements

- Node.js `>= 22.5.0` (for built-in `node:sqlite`).
- Discord Desktop running locally.
- A Discord Application ID (Client ID) created in the Discord Developer Portal.

## Installation

1. Clone this repository:

   ```sh
   git clone https://github.com/Lazy-BOT19/antigravity-discord-presence.git
   cd antigravity-discord-presence
   ```

2. Install the plugin into `~/.gemini/config/plugins/discord-presence`:

   ```sh
   npm run install-plugin
   ```

3. Configure your Discord Application Client ID and preferred language:

   ```sh
   node ~/.gemini/config/plugins/discord-presence/src/cli.mjs client-id <YOUR_APPLICATION_ID>
   node ~/.gemini/config/plugins/discord-presence/src/cli.mjs lang fr   # or en / auto
   ```

4. Verify connectivity against your running Discord Desktop client:

   ```sh
   node ~/.gemini/config/plugins/discord-presence/src/cli.mjs test
   ```

5. Restart the Antigravity App if the plugin sidecar has not started automatically yet.

> If you also run VS Code with a patched `icrawl.discord-vscode` extension that reads Antigravity state, set `"discord.antigravityMode": "off"` in VS Code to avoid competing presence updates.

## Discord Application Setup

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create a **New Application** named `Antigravity` (the name appears after "Playing" on your Discord profile).
2. Copy the **Application ID** from the General Information page.
3. Pass it to the plugin CLI: `node ~/.gemini/config/plugins/discord-presence/src/cli.mjs client-id <APPLICATION_ID>`.

No bot token, OAuth secret, or permissions are required. By default, the plugin uses `https://antigravity.google/assets/image/antigravity-logo.png` as the large image; you can replace it with any HTTPS image URL or an uploaded Rich Presence asset key via `config set largeImage <value>`.

## Configuration

User configuration is stored outside the repository at `~/.gemini/antigravity/discord-presence/config.json` (override with `ANTIGRAVITY_DISCORD_DATA_DIR`).

| Key | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | Enables or disables the daemon connection. |
| `paused` | `boolean` | `false` | Temporarily clears Discord activity while keeping config intact. |
| `clientId` | `string` | `""` | Discord Application Client ID (15–22 digits). |
| `locale` | `"auto" \| "en" \| "fr"` | `"auto"` | Display language for Discord status and CLI output. |
| `privacyMode` | `boolean` | `false` | Hides conversation title, workspace name, and active file details. |
| `showTitle` | `boolean` | `true` | Shows the active conversation title. |
| `showWorkspace` | `boolean` | `true` | Shows the active workspace name. |
| `showModel` | `boolean` | `true` | Shows the active model logo and name in the small circular badge (`small_image` / `small_text`). |
| `showToolActivity` | `boolean` | `true` | Shows the current tool action (editing, reading, running command, etc.). |
| `showTimestamp` | `boolean` | `true` | Shows elapsed session time. |
| `resetTimerOnWorkspaceChange` | `boolean` | `false` | Resets elapsed timer when switching workspaces. |
| `pollIntervalSeconds` | `number` | `3` | Polling interval for conversation DB updates (`1`–`60`). |
| `idleTimeoutSeconds` | `number` | `300` | Seconds of inactivity before switching to idle status. |
| `clearOnIdle` | `boolean` | `false` | Clears Rich Presence entirely when idle. |
| `autoSpawnDaemonOnHook` | `boolean` | `true` | Starts an ephemeral daemon from hooks if no sidecar is active. |
| `ephemeralIdleExitSeconds` | `number` | `600` | Idle duration before an ephemeral daemon exits. |
| `largeImage` | `string` | Antigravity logo URL | HTTPS URL or Discord Rich Presence asset key. |
| `smallImage` | `string` | `""` (auto) | Custom small circular badge image (HTTPS URL or asset key). Leave empty to automatically match the active model logo. |

<details>
<summary>Custom templates and placeholders</summary>

Override any template via `config set templates.<name> "<template>"` (empty string restores the active locale default):

- `templates.detailsActive`, `templates.stateActive`
- `templates.detailsIdle`, `templates.stateIdle`
- `templates.largeImageText`, `templates.smallImageText`

Supported placeholders: `{title}`, `{status}`, `{action}`, `{workspace}`, `{model}`, `{file}`, `{lang}`, `{steps}`, `{branch}`, `{repo}`, `{app}`. Orphaned `·` separators are stripped automatically when optional values are empty.

</details>

## CLI Reference

| Command | Description |
| :--- | :--- |
| `status` | Shows daemon PID/mode, IPC connection, socket path, language, and current activity. |
| `preview` | Prints the formatted Discord activity JSON payload without sending it. |
| `test` | Performs a live IPC handshake, sends one activity update, then clears it. |
| `lang <en\|fr\|auto>` | Updates display language immediately. |
| `client-id <id>` | Sets the Discord Application Client ID. |
| `pause` / `resume` | Pauses or resumes Rich Presence updates. |
| `privacy <on\|off>` | Toggles privacy mode. |
| `config get [key]` | Prints the full config or a single key. |
| `config set <key> <value>` | Updates any config key or template. |
| `config reset` | Restores all defaults. |

## Testing

```sh
npm test
```

## License

Released under the [MIT License](LICENSE).
