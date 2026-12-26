<div align="center">

# React Hono Template

面向 Cloudflare 的多租户 SaaS 全栈模板。自带一套能跑起来的任务协作应用，用来把组织、项目、看板、订阅和 AI 这条链路走通。克隆之后，换成你自己的业务即可。

[![stars](https://img.shields.io/github/stars/poco-ai/react-hono-template?style=flat&logo=github&label=stars&color=1f6feb)](https://github.com/poco-ai/react-hono-template/stargazers)
[![version](https://img.shields.io/badge/version-0.0.1-f97316?style=flat)](https://github.com/poco-ai/react-hono-template)
[![docs](https://img.shields.io/badge/%E6%96%87%E6%A1%A3-%E6%9F%A5%E7%9C%8B%E6%96%87%E6%A1%A3-7c3aed?style=flat)](./docs/README.md)

<br/>

![React](https://img.shields.io/badge/React-19-087EA4?style=flat&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat&logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat&logo=tailwindcss&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-E36002?style=flat&logo=hono&logoColor=white)
![Cloudflare](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat&logo=cloudflare&logoColor=white)
![Bun](https://img.shields.io/badge/Bun-000000?style=flat&logo=bun&logoColor=white)
![Drizzle](https://img.shields.io/badge/Drizzle-000000?style=flat&logo=drizzle&logoColor=C5F74F)

</div>

界面支持中文 / English，以及浅色、深色和跟随系统。

## 功能

- **组织与账号**：多租户工作区，owner / admin / member，邮件邀请；邮箱密码、邮箱验证码，可选 Google、GitHub 登录与 Cloudflare Turnstile 防刷
- **任务协作**：项目内编号（`PROJ-123`）、状态、优先级、标签、负责人、截止日期；列表筛选、拖拽看板、批量编辑、CSV 导入导出，Markdown 描述与评论，活动时间线
<!-- @feature:ops-console:start -->
- **运营后台** 支持增长趋势、用户与组织时间线、审计筛选和脱敏导出
<!-- @feature:ops-console:end -->
<!-- @feature:analytics:start -->
- **PostHog** 提供服务端采集、注册激活漏斗和次周留存
<!-- @feature:analytics:end -->
<!-- @feature:ops-alerts:start -->
- **告警中心** 支持飞书、企业微信、Telegram 和 Discord，默认只记录站内事件
<!-- @feature:ops-alerts:end -->
<!-- @feature:ops-settings:start -->
- **运营设置** 支持渠道凭据加密、测试、版本恢复和公开公告
<!-- @feature:ops-settings:end -->
<!-- @feature:support-view:start -->
- **只读代看** 为管理员提供限时、限定组织的支持摘要
<!-- @feature:support-view:end -->
<!-- @feature:attachments:start -->
- **附件与对象存储**：走 S3 协议（R2 / RustFS / MinIO）的预签名直传
<!-- @feature:attachments:end -->
<!-- @feature:api-keys:start -->
- **API Key 与限流**：`sk_` API Key、按套餐限流、OpenAPI 文档
<!-- @feature:api-keys:end -->
<!-- @feature:webhooks:start -->
- **出站 Webhook**：带标准签名的异步投递与重试（Cloudflare Queues 或 Redis / 进程内回退）
<!-- @feature:webhooks:end -->
<!-- @feature:billing:start -->
- **订阅计费**：Stripe 的 Free / Pro 配额；本地可以不开 Stripe，用模拟账单走完升级
<!-- @feature:billing:end -->
<!-- @feature:oauth-provider:start -->
- **OAuth 2.1 / OIDC**：独立身份提供者（IdP）模式与客户端管理
<!-- @feature:oauth-provider:end -->
<!-- @feature:ai:start -->
- **AI 助手**：组织数据上的流式对话，写操作需要确认
<!-- @feature:ai:end -->
<!-- @feature:mcp:start -->
- **远程 MCP**：同一套能力暴露给 Claude、Cursor 等客户端
<!-- @feature:mcp:end -->

## 技术栈

| | |
| --- | --- |
| 前端 | React 19、Vite、TanStack Router / Query、Tailwind CSS v4、shadcn/ui |
| 后端 | Hono，运行在 Cloudflare Workers（或自建 Bun 进程） |
| 数据 | Cloudflare D1 / SQLite / PostgreSQL、Drizzle ORM |
| 认证 | better-auth |
| 校验 | Zod，API 和表单共用 `packages/shared` |
| 工程 | Bun、Turborepo、Biome、Cloudflare CLI (`cf`) |

## 快速开始

本仓库使用 [Bun](https://bun.sh) 1.4.5；本地工具链与 Cloudflare CLI (`cf`) 需要 Node.js 22.23.0 或更高版本（见 `.nvmrc`）。

```sh
bun install
cp apps/api/.dev.vars.example apps/api/.dev.vars
bun run --cwd apps/api db:migrate:local
bun run dev
```

打开 <http://localhost:5173>。第一个注册的用户会成为平台管理员。API 在 `:8787`，页面上的 `/api` 会代理过去。

到这一步就可以在本地用起来：账单走模拟模式，附件在配好存储之前会返回 503，验证码和重置链接打在 Worker 控制台。接对象存储、邮件、Stripe 或真实模型见[本地开发](docs/本地开发.md)。

如需按预设裁剪生成独立新项目（如 `minimal` / `auth-hub` / `saas` / `ai`），可执行：

```sh
bun run create-app ../my-app --preset saas --verify
```

## 内置 AI Agent Skills

仓库在 [`.agents/skills/`](.agents/skills/) 下内置了 5 个轻量交互式 Skill（并配合根目录 [AGENTS.md](AGENTS.md) 架构说明），方便新手开发者与 AI Coding Agent（Antigravity / Codex / Claude Code 等）一步步完成环境配置与功能迭代：

| Skill | 适用场景 |
| --- | --- |
| [`bootstrap-env`](.agents/skills/bootstrap-env/SKILL.md) | 零基础本地起步：自动体检并引导安装 Node/fnm/nvm、Bun、国内网络镜像、`.dev.vars` 与本地 D1 |
| [`setup-cloud`](.agents/skills/setup-cloud/SKILL.md) | 交互式配置 Cloudflare Workers（`cf` CLI：D1/KV/R2/Queues/Secrets/CI）或 Docker 自建与三方服务 |
| [`customize-starter`](.agents/skills/customize-starter/SKILL.md) | 预设裁剪、品牌换皮与去 [tweakcn.com](https://tweakcn.com/) 一键替换 `theme.css` 主题 |
| [`add-feature`](.agents/skills/add-feature/SKILL.md) | 1→N 轻量功能迭代：3–5 个问题定契约，按 6 步垂直切片规范同步落地前后端、双库迁移、i18n 与 AI/MCP 工具 |
| [`preflight-ship`](.agents/skills/preflight-ship/SKILL.md) | 发布前 CI 全量体检、生产安全红线扫描与远程迁移审批门禁 |

## 目录

```text
apps/api           Hono API，部署到 Cloudflare Workers（或自建 Bun 服务）
apps/web           React 单页应用，部署为 Workers 静态资源
packages/shared    前后端共用的 Zod schema、套餐限额、错误码与单测（packages/shared/tests）
packages/ui        shadcn/ui 组件
docs               部署、环境变量和生产说明
```

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `bun run dev` | 同时启动 API（:8787）和 Web（:5173） |
| `bun run test` | `packages/shared/tests`、`packages/create-app/tests`、API 与 Web 回归测试 |
| `bun run check` | Biome CI（格式 + lint + assist，警告视为错误） |
| `bun run lint` | Biome 检查 |
| `bun run typecheck` | 全仓类型检查 |
| `bun run build` | 构建 Web |

## 文档

| 文档 | 内容 |
| --- | --- |
| [本地开发](docs/本地开发.md) | 附件、邮件、社交登录、AI |
| [环境变量](docs/环境变量.md) | 全部配置项，本地和生产怎么放 |
| [运营后台](docs/运营后台.md) | 总览、增长、用户和组织排查、私有设置与只读代看 |
| [运营告警](docs/运营告警.md) | 多渠道投递、PostHog 接入、复核、重试与日报 |
| [部署](docs/部署.md) | 首次上线、CI、发布前检查 |
| [自建部署](docs/自建部署.md) | Bun、SQLite / PostgreSQL、Redis、Docker Compose |
| [AI 与 MCP](docs/AI与MCP.md) | 对话、工具调用、远程 MCP |
| [生产说明](docs/生产说明.md) | 模板里故意留下的简化，以及对应的升级方向 |

## 致谢

真诚、友善、团结、专业，感谢 [LinuxDo 论坛](https://linux.do/latest) 与社区里每一位朋友的交流、反馈和支持。
