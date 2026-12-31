# CodeBuddy Hub

Focused [Paseo](https://paseo.sh) plugin for the `codebuddy-code` ACP provider, WorkBuddy desktop session import, CodeBuddy usage balance, and per-turn credit tracking.

> **Account switching, daily credit rewards, and custom provider management have moved** to **CC-Switch Hub (`paseo-ccswitch-hub`)** and **CC-Switch**. Add or sign in to CodeBuddy accounts in CC-Switch, then switch accounts and claim daily credits in `paseo-ccswitch-hub`.

Supports **English** and **Simplified Chinese** via Paseo's built-in i18n.

## Features

- **`codebuddy-code` ACP provider**: Spawns `codebuddy --acp` with the workspace `cwd`, `env`, `launchWrap`, and read-only `CODEBUDDY_INTERNET_ENVIRONMENT` detection (preserving explicit `CODEBUDDY_BASE_URL`).
- **WorkBuddy session import**: Lists and replays local WorkBuddy desktop sessions (`~/.workbuddy` and `~/.workbuddy-ai`) inside the `codebuddy-code` provider.
- **Usage & per-turn credits**: Registers the `codebuddy-credits` usage source in Paseo Usage and appends compact `codebuddy-turn-credits` rows after each CodeBuddy/WorkBuddy turn.

### WorkBuddy Session Import Troubleshooting

- **Shadowed provider override**: If `codebuddy-code` was manually added from Paseo's built-in ACP catalog (`extends: "acp"`), it shadows this plugin's provider and disables WorkBuddy session listing/import. Remove the duplicate `codebuddy-code` ACP entry in Paseo **Settings → Providers** and reload the plugin.
- **CLI & scope requirements**: Importing requires the `codebuddy` CLI on `PATH` (or `CODEBUDDY_CLI`). When importing sessions created outside the current workspace directory, switch Paseo's import modal to host-wide scope.

## Screenshots

![Usage Balance](assets/screenshot-usage-en.png)

![Per-Turn Credit Tracking](assets/screenshot-turn-credits-en.png)

## Installation

Requires Paseo `>=0.22.4` and the `codebuddy` CLI installed locally.

```bash
paseo plugin add git:Thejiuyi/paseo-codebuddy-hub
```

## Local Development

```bash
npm install
npm run typecheck
paseo plugin install /absolute/path/to/paseo-codebuddy-hub
paseo plugin reload paseo-codebuddy-hub
```

Check status and logs:

```bash
paseo plugin ls paseo-codebuddy-hub
paseo plugin logs paseo-codebuddy-hub
```

## Privacy & Data Handling

- Read-only access to the local CodeBuddy auth file (`Tencent-Cloud.coding-copilot.info`), `~/.cc-switch/codebuddy_accounts.json` (only `enterprise_endpoint` for region detection), `~/.codebuddy/settings.json`, `~/.codebuddy/projects`, and WorkBuddy desktop session folders when importing.
- Sends access tokens only to matching `workbuddy.cn` or `workbuddy.ai` usage endpoints. Never logs tokens or credentials and performs no auth file writes or background watching.
- Spawns `codebuddy --acp` through Paseo's `spawnProcess`/`terminateProcess` APIs with no shell invocation and no runtime downloads or installs.

See [OVERVIEW.md](OVERVIEW.md) ([中文](OVERVIEW.zh-CN.md)) for full setup and environment variable details.

## License

[MIT](LICENSE)
