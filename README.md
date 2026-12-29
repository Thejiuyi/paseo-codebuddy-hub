# CodeBuddy Hub

All-in-one [Paseo](https://paseo.sh) plugin for managing CodeBuddy accounts, daily credit rewards, custom providers and models (`~/.codebuddy/models.json`), usage balance, per-turn credit tracking, and WorkBuddy session import.

Supports **English** and **Simplified Chinese** via Paseo's built-in i18n.

## Features

- **Account management & daily credits**: View and switch accounts stored in `~/.cc-switch/codebuddy_accounts.json`, sync the active CLI login, remove entries, reload CodeBuddy agents, and check/claim daily rewards on China (`www.workbuddy.cn`) or International (`www.workbuddy.ai`) per account card.
- **Browser sign-in**: Sign in directly for CN, INTL, Enterprise SSO (cloud-hosted or self-hosted), and Tencent internal iOA.
- **External switch sync**: Watches the local CodeBuddy auth file with `fs.watch` (+ 3s fallback poll), injects the active region env and auth revision via `agent.open.before`, ignores CLI `accessToken`-only refreshes, and performs bounded single-attempt 401 auto-recovery.
- **Custom providers & models**: Manage `~/.codebuddy/models.json` grouped by vendor and endpoint with presets, batch model entry, remote `/models` discovery, enable/disable toggles, and preservation of encrypted key objects and unknown fields.
- **Usage & per-turn credits**: Registers a CodeBuddy usage source in Paseo Usage and appends compact `codebuddy-turn-credits` rows after each CodeBuddy/WorkBuddy turn.
- **WorkBuddy session import**: Integrates WorkBuddy desktop session listing and import (`~/.workbuddy` and `~/.workbuddy-ai`) directly inside the `codebuddy-code` ACP provider.

### WorkBuddy Session Import Troubleshooting

- **Shadowed provider override**: If `codebuddy-code` was previously added from Paseo's built-in ACP catalog (`extends: "acp"`), it shadows this plugin's provider and disables WorkBuddy session listing/import. CodeBuddy Hub detects this automatically and shows a one-click fix banner (or remove the duplicate `codebuddy-code` ACP entry in Paseo **Settings → Providers** and reload the plugin).
- **CLI & scope requirements**: Importing requires the `codebuddy` CLI on `PATH` (or `CODEBUDDY_CLI`). When importing sessions created outside the current workspace directory, switch Paseo's import modal to host-wide scope.

## Screenshots

![Accounts & Daily Credits](assets/screenshot-accounts-en.png)

![Custom Providers & Models](assets/screenshot-providers-en.png)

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

- Reads local CodeBuddy auth files (`Tencent-Cloud.coding-copilot.info`), `~/.cc-switch/codebuddy_accounts.json`, `~/.codebuddy/settings.json`, `~/.codebuddy/models.json`, `~/.codebuddy/projects`, and WorkBuddy desktop session folders when importing.
- Sends access tokens only to matching `workbuddy.cn`, `workbuddy.ai`, `copilot.tencent.com`, `codebuddy.cn`, `codebuddy.ai`, or your configured enterprise SSO endpoint. Remote `/models` discovery contacts only the endpoint URL you specify.
- Masks API keys in UI responses and never logs tokens or credentials.
- Spawns `codebuddy --acp` through Paseo's `spawnProcess`/`terminateProcess` APIs with no shell invocation and no runtime downloads or installs.

See [OVERVIEW.md](OVERVIEW.md) ([中文](OVERVIEW.zh-CN.md)) for full setup and environment variable details.

## License

[MIT](LICENSE)
