# CodeBuddy Hub

CodeBuddy Hub is a focused Paseo plugin providing the `codebuddy-code` ACP provider wrapper with WorkBuddy desktop session import, usage balance reporting, and per-turn credit timeline rows. Its timeline UI supports English and Simplified Chinese through Paseo's built-in translation system.

> Account switching, daily credit check-in (Buddy Station / INTL Daily Check-in), and custom provider management have moved to **CC-Switch Hub (`paseo-ccswitch-hub`)** and **CC-Switch**. Add or sign in to CodeBuddy accounts in CC-Switch, then switch accounts and claim daily credits in `paseo-ccswitch-hub`.

## What it does

- **Unified `codebuddy-code` ACP provider**: Launches the local CodeBuddy CLI (`codebuddy --acp`) via Paseo SDK's `spawnProcess` and stops it via `terminateProcess`, injecting `CODEBUDDY_INTERNET_ENVIRONMENT` read-only from the current auth domain and saved `enterpriseEndpoint` when `CODEBUDDY_BASE_URL` is not set.
- **WorkBuddy session import**: Lists local domestic (`~/.workbuddy`) and international (`~/.workbuddy-ai`) WorkBuddy desktop sessions whose working directories exist and copies selected JSONL transcripts into the CodeBuddy session store.
- **Usage balance**: Registers the `codebuddy-credits` usage source in Paseo Usage showing credit balance, remaining amount, limit, and cycle end date.
- **Per-turn credits**: After each turn on a CodeBuddy or WorkBuddy provider, sums reported per-turn credits (including subagents) from the local session log and appends a `codebuddy-turn-credits` timeline row.

## Setup

- Requires Paseo `0.22.4` or later and the CodeBuddy CLI (`codebuddy`) available on `PATH` (or specified with `CODEBUDDY_CLI`).
- Supported operating systems: macOS, Linux, and Windows.
- Optional environment variables on the daemon host:
  - Paths: `CODEBUDDY_AUTH_STORE`, `CODEBUDDY_CC_SWITCH_PATH`, `CODEBUDDY_SETTINGS_PATH`, `CODEBUDDY_CONFIG_DIR`, `CODEBUDDY_CLI`, `CODEBUDDY_PROJECTS_DIR`, `CODEBUDDY_CREDITS_WORKBUDDY_CN_DIR`, `CODEBUDDY_CREDITS_WORKBUDDY_INTL_DIR`
  - Endpoints and behavior: `CODEBUDDY_USAGE_API_BASE`, `CODEBUDDY_USAGE_DETAILS` (`1` adds per-package credit rows)
- Respects `CODEBUDDY_BASE_URL`: when a provider already sets a custom `CODEBUDDY_BASE_URL`, the plugin does not overwrite `CODEBUDDY_INTERNET_ENVIRONMENT`.

## Capabilities, data, and limits

- **Local files read**:
  - CodeBuddy extension auth file (`CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info` under OS user data directories, or `CODEBUDDY_AUTH_STORE`) — read-only.
  - Shared cc-switch account store (`~/.cc-switch/codebuddy_accounts.json`, or `CODEBUDDY_CC_SWITCH_PATH`) — reads only `enterprise_endpoint` for region detection.
  - CodeBuddy CLI settings (`~/.codebuddy/settings.json`), local session logs (`~/.codebuddy/projects` or `CODEBUDDY_PROJECTS_DIR`), and WorkBuddy desktop session directories (`~/.workbuddy`, `~/.workbuddy-ai`).
- **Local writes**: Copies selected WorkBuddy session transcripts into the CodeBuddy session store only when importing sessions. No writes to auth files, `settings.json`, or `models.json`.
- **Network destinations**: Usage balance queries contact `https://www.workbuddy.cn` or `https://www.workbuddy.ai` (or `CODEBUDDY_USAGE_API_BASE`).
- **Subprocess execution**: Launches the local `codebuddy` binary with `--acp` through Paseo's `spawnProcess` and `terminateProcess` APIs with no shell invocation and no runtime downloads or installs.
- **Credentials and privacy**: Access tokens are sent only to matching vendor usage endpoints and are never written to plugin logs or timeline rows.
