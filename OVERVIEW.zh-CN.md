# CodeBuddy Hub

CodeBuddy Hub 在单个 Paseo 插件中整合了 CodeBuddy 多账号管理、浏览器登录、每日积分领取、自定义供应商与模型管理、用量余额统计、每轮积分报告以及 WorkBuddy 会话导入。插件界面通过 Paseo 内置国际化系统支持英文与简体中文。

## 功能概览

- **账号管理与每日积分**：读取共享的 cc-switch 账号库，展示当前 CodeBuddy CLI 使用的账号，支持切换账号、移除账号、同步当前登录以及重载 CodeBuddy Agent。每张账号卡片可独立查询并领取国内版（`www.workbuddy.cn`）或国际版（`www.workbuddy.ai`）每日奖励；当存在可领取账号时，工具栏会显示一键领积分按钮。
- **浏览器 OAuth 登录**：支持国内版（CN）、国际版（INTL）、企业域名 SSO（云托管或私有部署）以及腾讯内部 iOA 四种登录方式。完成登录后会自动保存到 cc-switch 账号库，并可选择立即切换。
- **自定义供应商与模型**：管理 `~/.codebuddy/models.json` 中的自定义配置，按供应商与接口地址分组，提供预设（OpenAI、OpenAI Responses、DeepSeek、OpenRouter、智谱 GLM、硅基流动、Ollama、自定义兼容）、批量添加模型、远程 `/models` 拉取、启用/停用切换以及编辑与删除弹窗。
- **用量余额与每轮积分**：在 Paseo 用量面板中注册 CodeBuddy 用量源，展示积分总额、剩余额度、上限与周期截止日期。在 CodeBuddy 或 WorkBuddy 供应商的每一轮对话结束后，读取本地会话日志汇总本轮积分（含子代理），并在时间线追加 `codebuddy-turn-credits` 行。
- **WorkBuddy 会话导入**：列出工作目录仍然存在的本地国内版（`~/.workbuddy`）和国际版（`~/.workbuddy-ai`）WorkBuddy 桌面端会话，将选中的 JSONL 记录复制到 CodeBuddy 会话目录。

## 工作原理

- **统一供应商封装**：通过 Paseo SDK 的 `spawnProcess` 启动本地 CodeBuddy CLI（`codebuddy --acp`），并通过 `terminateProcess` 结束进程，在 `codebuddy-code` ACP 供应商中直接集成 WorkBuddy 会话列表与回放，避免在 Paseo 模型与配置切换器中出现重复的 `WorkBuddy` 项。
- **外部切号自动同步**：使用 `fs.watch` 监听本地 CodeBuddy 认证文件（带防抖与 3 秒兜底轮询），以 `uid@domain` 与 `refreshToken` 的 SHA-256 哈希（缺失时回退为 `accessToken` 哈希）判断账号变化，忽略 CLI 仅刷新 `accessToken` 的静默更新，并抑制插件自身写入触发的重复事件。`agent.open.before` 钩子会在冷启动时预热 Paseo API 引用，在凭据变化后清理过期缓存，并向交互式 CodeBuddy 会话注入 `CODEBUDDY_INTERNET_ENVIRONMENT` 与 `PASEO_CODEBUDDY_AUTH_REV`。若某轮对话仍返回 HTTP `401` 认证错误，插件会按凭据指纹执行有界自动恢复（最多重载 1 次，带 15 秒冷却）。
- **安全更新 `models.json`**：自定义供应商跟随本机 CLI 而非当前登录账号，切换账号时不会被清除。API Key 支持明文与 `${ENV_VAR}` 占位符，返回给界面时统一脱敏；编辑时会原样保留加密密钥对象和未知 JSON 字段。当文件中不存在 `availableModels` 时不会主动创建，已存在时则保持同步。

## 安装前置条件与配置

- 需要 Paseo `0.22.4` 或更高版本，并在 `PATH` 中安装 CodeBuddy CLI（`codebuddy`），也可通过 `CODEBUDDY_CLI` 指定路径。
- 支持操作系统：macOS、Linux 与 Windows。
- 可选：cc-switch 将共享账号保存在 `~/.cc-switch/codebuddy_accounts.json`。你也可以直接在插件界面内登录，或同步现有的 CodeBuddy CLI 登录状态。
- 守护进程宿主可选环境变量：
  - 路径：`CODEBUDDY_AUTH_STORE`、`CODEBUDDY_CC_SWITCH_PATH`、`CODEBUDDY_SETTINGS_PATH`、`CODEBUDDY_CONFIG_DIR`、`CODEBUDDY_CLI`、`CODEBUDDY_PROJECTS_DIR`、`CODEBUDDY_CREDITS_WORKBUDDY_CN_DIR`、`CODEBUDDY_CREDITS_WORKBUDDY_INTL_DIR`
  - 接口地址：`CODEBUDDY_USAGE_API_BASE`、`CODEBUDDY_LOGIN_CN_BASE`、`CODEBUDDY_LOGIN_INTL_BASE`、`CODEBUDDY_LOGIN_IOA_BASE`、`CODEBUDDY_REWARDS_CN_BASE`、`CODEBUDDY_REWARDS_INTL_BASE`
  - 行为与奖励：`CODEBUDDY_USAGE_DETAILS`（设为 `1` 时显示各积分包明细）、`CODEBUDDY_LOGIN_POLL_INTERVAL_MS`、`CODEBUDDY_LOGIN_TIMEOUT_MS`、`CODEBUDDY_REWARDS_CN_TOKEN`、`CODEBUDDY_REWARDS_INTL_TOKEN`、`CODEBUDDY_REWARDS_CN_UID`、`CODEBUDDY_REWARDS_INTL_UID`
- 尊重 `CODEBUDDY_BASE_URL`：如果某个供应商已经自定义了 `CODEBUDDY_BASE_URL`，插件不会覆盖其 `CODEBUDDY_INTERNET_ENVIRONMENT`。

## 权限、数据与限制

- **读写的本地文件**：
  - CodeBuddy 扩展认证文件（系统用户数据目录下的 `CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`，或由 `CODEBUDDY_AUTH_STORE` 指定）。
  - 共享的 cc-switch 账号存储（`~/.cc-switch/codebuddy_accounts.json`，或由 `CODEBUDDY_CC_SWITCH_PATH` 指定）。
  - CodeBuddy CLI 配置（`~/.codebuddy/settings.json`）与自定义模型配置（`~/.codebuddy/models.json`），以及 `~/.codebuddy/local_storage/` 中的环境与产品缓存条目（保留无关条目）。
  - 本地 CodeBuddy 会话日志（`~/.codebuddy/projects` 或 `CODEBUDDY_PROJECTS_DIR`），以及导入会话时读取的 WorkBuddy 桌面端目录（`~/.workbuddy`、`~/.workbuddy-ai`）。
- **网络请求目标**：
  - 用量与每日奖励：`https://www.workbuddy.cn`、`https://www.workbuddy.ai`（或配置的覆盖地址）。
  - 浏览器登录：`https://copilot.tencent.com`、`https://www.codebuddy.ai`，或你输入的企业 SSO 地址。
  - 远程模型发现：仅访问你在测试或拉取 `/models` 时填写的接口地址。
- **子进程执行**：通过 Paseo 的 `spawnProcess` 与 `terminateProcess` API 启动本地 `codebuddy --acp` 进程，不使用 shell，也不会在运行时下载或安装任何二进制文件或依赖包。
- **凭据与隐私**：访问令牌仅发送至对应的官方接口地址，API Key 在 RPC 响应中脱敏处理，敏感信息不会写入插件日志或时间线行。
- **限制**：部分网络环境访问 `www.codebuddy.ai` 可能需要系统代理；iOA 登录仅限腾讯内部网络使用；如果 CLI 未在会话日志中上报本轮积分，时间线行会显示 `本轮积分未上报`。
