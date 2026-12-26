# CodeBuddy Hub

CodeBuddy Hub manages CodeBuddy accounts, browser sign-in, daily credit rewards, custom providers and models, usage balance, per-turn credit reporting, and WorkBuddy session import from a single Paseo plugin. Its user interface supports English and Simplified Chinese through Paseo's built-in translation system.

## What it does

- **Accounts and daily credits**: Lists saved CodeBuddy accounts from the shared cc-switch store, shows the active CodeBuddy CLI account, lets you switch accounts, remove stored entries, sync the current CLI login, and reload CodeBuddy agents. Each account card checks and claims its own daily reward on China (`www.workbuddy.cn`) or International (`www.workbuddy.ai`). When one or more accounts have claimable rewards, a toolbar button claims all eligible accounts.
- **Browser sign-in**: Starts OAuth sign-in for China (CN), International (INTL), Enterprise SSO (cloud-hosted or self-hosted), and Tencent internal iOA. Completed logins are stored in the cc-switch store and can activate immediately.
- **Custom providers and models**: Manages custom entries in `~/.codebuddy/models.json` grouped by vendor and endpoint URL, with presets (OpenAI, OpenAI Responses, DeepSeek, OpenRouter, Zhipu GLM, SiliconFlow, Ollama, Custom Compatible), batch model addition, remote `/models` discovery, enable/disable toggles, and edit or delete dialogs.
- **Usage balance and per-turn credits**: Registers a CodeBuddy usage source in Paseo Usage showing credit balance, remaining amount, limit, and cycle end date. After each turn on a CodeBuddy or WorkBuddy provider, it sums reported per-turn credits (including subagents) from the local session log and appends a `codebuddy-turn-credits` timeline row.
- **WorkBuddy session import**: Lists local domestic (`~/.workbuddy`) and international (`~/.workbuddy-ai`) WorkBuddy desktop sessions whose working directories exist and copies selected JSONL transcripts into the CodeBuddy session store.

## How it works

- **Unified provider wrapper**: Registers the `codebuddy-code` ACP provider by launching the local CodeBuddy CLI (`codebuddy --acp`) via Paseo SDK's `spawnProcess` and stopping it via `terminateProcess`. Merging WorkBuddy session listing and replay into `codebuddy-code` avoids a duplicate `WorkBuddy` entry in Paseo's model and profile switcher.
- **External account change sync**: Watches the local CodeBuddy auth file with `fs.watch` (debounced, with a 3-second fallback poll) keyed on `uid@domain` plus a SHA-256 hash of `refreshToken` (falling back to `accessToken` hash). Silent `accessToken`-only refreshes by the CLI are ignored and writes performed by the plugin itself are suppressed. An `agent.open.before` hook warms the Paseo API reference on cold starts, clears stale caches when credentials changed, and injects `CODEBUDDY_INTERNET_ENVIRONMENT` and `PASEO_CODEBUDDY_AUTH_REV` on interactive CodeBuddy sessions. If a turn still fails with HTTP `401`, the plugin performs one bounded auto-recovery reload per credential fingerprint with a 15-second cooldown.
- **Safe `models.json` updates**: Custom providers follow the local CLI rather than the active account, so switching accounts keeps them intact. API keys support plaintext strings and `${ENV_VAR}` placeholders, are masked in client responses, and leave encrypted key objects and unknown JSON fields untouched during edits. `availableModels` is never created if absent, and is kept in sync when already present.

## Setup

- Requires Paseo `0.22.4` or later and the CodeBuddy CLI (`codebuddy`) available on `PATH` (or specified with `CODEBUDDY_CLI`).
- Supported operating systems: macOS, Linux, and Windows.
- Optional: cc-switch stores shared accounts at `~/.cc-switch/codebuddy_accounts.json`. You can also sign in directly from the plugin screen or sync an existing CodeBuddy CLI login.
- Optional environment variables on the daemon host:
  - Paths: `CODEBUDDY_AUTH_STORE`, `CODEBUDDY_CC_SWITCH_PATH`, `CODEBUDDY_SETTINGS_PATH`, `CODEBUDDY_CONFIG_DIR`, `CODEBUDDY_CLI`, `CODEBUDDY_PROJECTS_DIR`, `CODEBUDDY_CREDITS_WORKBUDDY_CN_DIR`, `CODEBUDDY_CREDITS_WORKBUDDY_INTL_DIR`
  - Endpoints: `CODEBUDDY_USAGE_API_BASE`, `CODEBUDDY_LOGIN_CN_BASE`, `CODEBUDDY_LOGIN_INTL_BASE`, `CODEBUDDY_LOGIN_IOA_BASE`, `CODEBUDDY_REWARDS_CN_BASE`, `CODEBUDDY_REWARDS_INTL_BASE`
  - Behavior and rewards: `CODEBUDDY_USAGE_DETAILS` (`1` adds per-package credit rows), `CODEBUDDY_LOGIN_POLL_INTERVAL_MS`, `CODEBUDDY_LOGIN_TIMEOUT_MS`, `CODEBUDDY_REWARDS_CN_TOKEN`, `CODEBUDDY_REWARDS_INTL_TOKEN`, `CODEBUDDY_REWARDS_CN_UID`, `CODEBUDDY_REWARDS_INTL_UID`
- Respects `CODEBUDDY_BASE_URL`: when a provider already sets a custom `CODEBUDDY_BASE_URL`, the plugin does not overwrite `CODEBUDDY_INTERNET_ENVIRONMENT`.

## Capabilities, data, and limits

- **Local files read and written**:
  - CodeBuddy extension auth file (`CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info` under OS user data directories, or `CODEBUDDY_AUTH_STORE`).
  - Shared cc-switch account store (`~/.cc-switch/codebuddy_accounts.json`, or `CODEBUDDY_CC_SWITCH_PATH`).
  - CodeBuddy CLI settings (`~/.codebuddy/settings.json`) and custom models (`~/.codebuddy/models.json`), plus environment and product cache entries under `~/.codebuddy/local_storage/` (unrelated entries are preserved).
  - Local CodeBuddy session logs (`~/.codebuddy/projects` or `CODEBUDDY_PROJECTS_DIR`) and WorkBuddy desktop session directories (`~/.workbuddy`, `~/.workbuddy-ai`) when importing sessions.
- **Network destinations**:
  - Usage and daily rewards: `https://www.workbuddy.cn`, `https://www.workbuddy.ai` (or configured base URL overrides).
  - Browser sign-in: `https://copilot.tencent.com`, `https://www.codebuddy.ai`, or the enterprise SSO endpoint you enter.
  - Remote model discovery: only the endpoint URL you enter when testing or fetching `/models`.
- **Subprocess execution**: Launches the local `codebuddy` binary with `--acp` through Paseo's `spawnProcess` and `terminateProcess` APIs. It does not invoke a shell, and it does not download or install packages or binaries at runtime.
- **Credentials and privacy**: Access tokens are sent only to the matching vendor endpoint, API keys are masked in RPC responses, and secrets are never written to plugin logs or timeline rows.
- **Limits**: Connecting to `www.codebuddy.ai` may require a system proxy depending on your network. iOA sign-in is only reachable from Tencent's internal network. If the CLI does not report per-turn credits in its session log, the timeline row displays `Credits not reported`.
