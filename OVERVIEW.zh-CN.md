# CodeBuddy Hub

CodeBuddy Hub 是一个精简的 Paseo 插件，专注于提供 `codebuddy-code` ACP 供应商封装、WorkBuddy 桌面端会话导入、用量余额统计以及每轮积分时间线展示。时间线界面通过 Paseo 内置国际化系统支持英文与简体中文。

> **多账号切换、每日积分签到（Buddy 加油站 / 国际版每日签到）以及自定义供应商管理已迁移**至 **CC-Switch 协同中心（`paseo-ccswitch-hub`）** 与 **CC-Switch**。请在 CC-Switch 中添加或登录 CodeBuddy 账号，然后在 `paseo-ccswitch-hub` 中切号与领取每日积分。

## 功能概览

- **统一 `codebuddy-code` ACP 供应商封装**：通过 Paseo SDK 的 `spawnProcess` 启动本地 CodeBuddy CLI（`codebuddy --acp`），并通过 `terminateProcess` 结束进程；在未设置 `CODEBUDDY_BASE_URL` 时，以只读方式根据当前认证域名和 `enterpriseEndpoint` 注入 `CODEBUDDY_INTERNET_ENVIRONMENT`。
- **WorkBuddy 会话导入**：列出工作目录仍然存在的本地国内版（`~/.workbuddy`）和国际版（`~/.workbuddy-ai`）WorkBuddy 桌面端会话，并在导入时将选中的 JSONL 记录复制到 CodeBuddy 会话目录。
- **用量余额**：在 Paseo 用量面板中注册 `codebuddy-credits` 用量源，展示积分总额、剩余额度、上限与周期截止日期。
- **每轮积分**：在 CodeBuddy 或 WorkBuddy 供应商的每一轮对话结束后，读取本地会话日志汇总本轮积分（含子代理），并在时间线追加 `codebuddy-turn-credits` 行。

## 安装前置条件与配置

- 需要 Paseo `0.22.4` 或更高版本，并在 `PATH` 中安装 CodeBuddy CLI（`codebuddy`），也可通过 `CODEBUDDY_CLI` 指定路径。
- 支持操作系统：macOS、Linux 与 Windows。
- 守护进程宿主可选环境变量：
  - 路径：`CODEBUDDY_AUTH_STORE`、`CODEBUDDY_CC_SWITCH_PATH`、`CODEBUDDY_SETTINGS_PATH`、`CODEBUDDY_CONFIG_DIR`、`CODEBUDDY_CLI`、`CODEBUDDY_PROJECTS_DIR`、`CODEBUDDY_CREDITS_WORKBUDDY_CN_DIR`、`CODEBUDDY_CREDITS_WORKBUDDY_INTL_DIR`
  - 接口地址与行为：`CODEBUDDY_USAGE_API_BASE`、`CODEBUDDY_USAGE_DETAILS`（设为 `1` 时显示各积分包明细）
- 尊重 `CODEBUDDY_BASE_URL`：如果某个供应商已经自定义了 `CODEBUDDY_BASE_URL`，插件不会覆盖其 `CODEBUDDY_INTERNET_ENVIRONMENT`。

## 权限、数据与限制

- **读取的本地文件**：
  - CodeBuddy 扩展认证文件（系统用户数据目录下的 `CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`，或由 `CODEBUDDY_AUTH_STORE` 指定）—— 只读。
  - 共享的 cc-switch 账号存储（`~/.cc-switch/codebuddy_accounts.json`，或由 `CODEBUDDY_CC_SWITCH_PATH` 指定）—— 仅读取 `enterprise_endpoint` 用于区域识别。
  - CodeBuddy CLI 配置（`~/.codebuddy/settings.json`）、本地会话日志（`~/.codebuddy/projects` 或 `CODEBUDDY_PROJECTS_DIR`）以及 WorkBuddy 桌面端目录（`~/.workbuddy`、`~/.workbuddy-ai`）。
- **写入行为**：仅在导入会话时将选中的 WorkBuddy 会话记录复制到 CodeBuddy 会话目录，不修改认证文件、`settings.json` 或 `models.json`。
- **网络请求目标**：用量余额查询仅访问 `https://www.workbuddy.cn`、`https://www.workbuddy.ai`（或 `CODEBUDDY_USAGE_API_BASE`）。
- **子进程执行**：通过 Paseo 的 `spawnProcess` 与 `terminateProcess` API 启动本地 `codebuddy --acp` 进程，不使用 shell，也不会在运行时下载或安装任何二进制文件或依赖包。
- **凭据与隐私**：访问令牌仅发送至对应的官方用量接口，不会写入插件日志或时间线行。
