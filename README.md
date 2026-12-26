# 纸飞机双向中继 Bot · 纯净版

![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-orange?logo=cloudflare&logoColor=white)
![Telegram Bot API](https://img.shields.io/badge/Telegram-Bot%20API-26A5E4?logo=telegram&logoColor=white)
![License MIT](https://img.shields.io/badge/license-MIT-green)
![Tests](https://img.shields.io/badge/tests-16%20passed-brightgreen)

一个运行在 **Cloudflare Workers** 上的 Telegram 私聊双向机器人，只保留最核心的一件事：

```text
用户私聊 Bot  ──►  管理员收到（原样转发，显示对方昵称与头像）
                        │
                        ▼
用户收到      ◄──  管理员回复那条消息（原样复制）
```

没有广告、赞助链接、推广语、水印、菜单、群组话题、人机验证、广播、统计、命令或按钮。

- 源码只有一个文件：[src/worker.js](src/worker.js)，无第三方依赖。
- 部署只需要 Cloudflare Workers + 一个 KV 命名空间。
- 不收集任何用户数据；KV 里只存「消息 ID → 用户 ID」路由，30 天自动过期。

## 目录

```text
.
├── src/worker.js            Worker 全部源码（入口、路由、Telegram API 调用）
├── test/worker.test.mjs     核心行为单元测试（13 项，全部 mock Telegram API）
├── test/entry.test.mjs      仓库入口、配置与去广告约束测试（3 项）
├── wrangler.toml            Wrangler 配置模板（需替换 KV id）
├── .dev.vars.example        本地 wrangler dev 环境变量示例
├── package.json             只有 test / dev / deploy 三个脚本
├── LICENSE                  MIT
└── README.md                本文档
```

## 和开源项目的关系

2026-12-20 在 GitHub 调研后，主要参考了两个项目的功能设计：

| 项目 | 技术 | 原有功能 | 本版处理 |
| --- | --- | --- | --- |
| [nyahajimi/RelayCat](https://github.com/nyahajimi/RelayCat)（MIT） | PHP + Webhook | 私聊双向中继、Google reCAPTCHA、JWT、屏蔽词、限流、封禁、命令 | 只保留「用户私聊 ↔ 管理员回复」的中继思路；去掉验证、命令、过滤、限流、封禁、JSON 文件存储 |
| [Msrgroup/telegram-bot-worker](https://github.com/Msrgroup/telegram-bot-worker) | JS + Cloudflare Workers | 私聊转发到超级群组的论坛话题、KV、话题管理、广播、统计 | 只借鉴 Workers + KV 的部署形态；去掉群组、话题、命令、广播、统计 |

检查上游公开代码后：**核心代码里没有发现向消息中插广告的逻辑**；能看到的是第二个项目 README 里的「赞助 / 爱发电」链接和友链致谢。改造版把 README 里的推广内容也不带入成品，用户能看到的只有转发内容、一张首次联系人信息卡和必要的错误提示，全部不含外链。

核心代码为独立重写，未复制上游实现；RelayCat 为 MIT 许可。

## 快速开始（二次开发者）

### 环境要求

- Node.js 18 及以上（仅运行测试和 Wrangler 时需要）
- Cloudflare 账号
- Telegram Bot Token（[BotFather](https://t.me/BotFather) 创建）

### 1. 克隆并跑测试

```bash
git clone https://github.com/scaryburial/tg-pure-relay.git
cd tg-pure-relay
npm test
```

16 项测试全部通过即说明代码与运行环境正常。

### 2. 本地调试（可选）

```bash
cp .dev.vars.example .dev.vars   # 填入自己的测试 Token、管理员 ID 和随机口令
npx wrangler kv namespace create RELAY_KV   # 把返回的 id 填进 wrangler.toml
npx wrangler dev
```

.dev.vars 已被 .gitignore 忽略，不要提交。

### 3. 部署（Wrangler 命令行）

```bash
npx wrangler login
npx wrangler kv namespace create RELAY_KV
# 把命令输出的 id 填进 wrangler.toml 的 REPLACE_WITH_YOUR_KV_NAMESPACE_ID
npx wrangler secret put BOT_TOKEN
npx wrangler secret put ADMIN_ID
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put SETUP_KEY
npx wrangler deploy
```

### 4. 注册 Webhook

先在 Telegram 打开你的 Bot 点 START（管理员必须先启动 Bot），然后访问：

```text
https://<你的Worker域名>/setup?key=<SETUP_KEY>
```

返回 `{"ok":true,...}` 后，建议删除 `SETUP_KEY` 关闭注册入口。

> 不使用命令行也可以在 Cloudflare 网页控制台部署，步骤见下一节；手机也能完成。

## 部署：网页控制台（适合手机/不想装工具时）

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，进入 **Workers & Pages** → **Create Worker**，名字例如 `tg-pure-relay`，先按默认模板部署。
2. 进入这个 Worker → **Edit code**，删掉默认代码，把 `src/worker.js` 全部内容粘贴进去 → **Deploy**。
3. 左侧 **Storage & Databases → KV** → **Create a namespace**（如 `relay-kv`）。
4. 回到 Worker → **Settings → Bindings → Add → KV namespace**，Variable name 填 `RELAY_KV`，命名空间选 `relay-kv`，保存。
5. 在 **Settings → Variables and Secrets** 中添加下面四个变量（名字必须完全一致）：

| 名称 | 类型 | 值 |
| --- | --- | --- |
| `BOT_TOKEN` | Secret | BotFather 给的 Token |
| `ADMIN_ID` | Text 或 Secret | 你的 Telegram 数字 ID（不是用户名） |
| `WEBHOOK_SECRET` | Secret | 随机密钥，建议 32 位以上，仅字母数字下划线连字符 |
| `SETUP_KEY` | Secret | 随机注册口令 |

6. 有效部署后访问 `https://<你的Worker域名>/setup?key=<SETUP_KEY>` 注册 Webhook；成功后删除或更换 `SETUP_KEY`。

## 工作原理

源码按以下流程组织，均不依赖第三方库：

1. Telegram 把用户/管理员消息 POST 到 `/webhook`，请求头必须带正确的 `X-Telegram-Bot-Api-Secret-Token`。
2. 用户私聊消息：`forwardMessage` 原样转发给管理员（每条都带发送者昵称与头像，点名字可看资料）；对方关闭转发时退回 `copyMessage` 并补一条「来自：昵称（@用户名，ID）」标签。KV 记录「管理员收到的消息 → 用户 ID」；该用户第一次有效联系时，管理员还会收到一张纯文本「新联系人」信息卡。
3. 管理员回复 Bot 发来的某条消息：用 `reply_to_message.message_id` 查 KV 找到用户 ID，再 `copyMessage` 原样复制回用户。
4. 用户发 `/start`：只回一句欢迎语，不通知管理员、不建路由。
5. 只有 `from.id === ADMIN_ID` 的私聊消息才会触发向用户发送；群组消息、来自 Bot 的消息、未回复具体消息的管理员消息都会被忽略或提示用法。
6. 收到的不是有效 JSON 返回 400；密钥错误或未配置 `WEBHOOK_SECRET` 一律 403（fail closed）。

## 初次配置要点

1. **BOT_TOKEN**：在 [@BotFather](https://t.me/BotFather) 发送 `/newbot`，按提示设置名称和用户名，最后得到形如 `123456789:AA...` 的 Token。
2. **ADMIN_ID**（你自己的 Telegram 数字 ID）：给新 Bot 发一条消息，然后打开 `https://api.telegram.org/bot<你的BOT_TOKEN>/getUpdates`，在返回 JSON 里找 `"from":{"id":123456789,...}`，这个数字就是你的 ID。
3. **WEBHOOK_SECRET**：仅字母、数字、下划线和连字符，长度 1–256。
4. **SETUP_KEY**：只有你知道的注册口令，注册后建议删除。

## HTTP 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/` 或 `/healthz` | 返回 `ok`，用于存活检查 |
| `POST` | `/webhook` | Telegram Update 入口；必须带 `X-Telegram-Bot-Api-Secret-Token` |
| `GET` | `/setup?key=SETUP_KEY` | 校验 `RELAY_KV` 可读写、调用 `setWebhook`、只设置 `/start` 命令、返回 Webhook 状态 JSON |

`/setup` 成功响应示例：

```json
{
  "ok": true,
  "webhook": "https://tg-pure-relay.example.workers.dev/webhook",
  "commands": "ok",
  "pending_update_count": 0,
  "last_error_message": null
}
```

## KV 数据结构

| Key | Value | TTL |
| --- | --- | --- |
| `route:<管理员收到的消息 ID>` | 用户数字 ID | 30 天 |
| `seen:<用户 ID>` | `1` | 不自动过期（首次联系标记） |
| `__setup_check__` | `ok` | 60 秒，仅 /setup 自检时临时存在 |

KV 不保存任何聊天内容、不保存管理员消息内容，也不保存用户资料。

## 环境变量

| 名称 | 必填 | 说明 |
| --- | --- | --- |
| `BOT_TOKEN` | 是 | Telegram Bot Token，建议存 Secret |
| `ADMIN_ID` | 是 | 管理员数字 ID；管理员必须先给 Bot 点 START |
| `WEBHOOK_SECRET` | 是 | Webhook 校验密钥；未配置时 `/webhook` 全部 403 |
| `SETUP_KEY` | 否（仅注册时） | 访问 `/setup` 的口令；部署后删除 |
| `RELAY_KV` | 是 | KV 命名空间绑定，变量名必须为 `RELAY_KV` |

## 代码结构（给二次开发者）

源码在 `src/worker.js`，导出 `MESSAGES`、`handleUpdate`、`handleFetch` 和默认的 `{ fetch }`：

| 导出 / 函数 | 作用 |
| --- | --- |
| `MESSAGES` | 所有面向用户/管理员的提示文案，集中修改即可换文案 |
| `handleFetch(request, env, ctx)` | 入口路由：`/webhook`、`/setup`、`/`、`/healthz` |
| `handleUpdate(env, update)` | 单条 Telegram Update 处理，按管理员/用户分流 |
| `handleUser(env, message)` | 用户消息转发给管理员（失败退回复制并标注）、首次信息卡、保存路由 |
| `handleAdmin(env, message)` | 管理员回复转发回对应用户 |
| `tg / tryTg` | Telegram Bot API JSON 调用；失败时不暴露 Token |
| `contactCard(from)` | 首次联系信息卡格式（纯文本） |
| `bindRoute(kv, adminMessageId, userId)` | 写入带 30 天 TTL 的回复路由 |

### 测试策略

所有测试在 Node 原生 `node:test` 中运行，不访问网络：

- `test/worker.test.mjs` 用假的 `globalThis.fetch` 和内存 KV 模拟 Telegram API，覆盖：`/start`、首次联系人信息卡与路由、管理员回复（回复复制消息/信息卡）、无回复提示、找不到路由、转发失败、Webhook 密钥校验、忽略群组和 Bot 消息、`/setup` 成功/失败、健康检查。
- `test/entry.test.mjs` 校验默认导出 `fetch`、`wrangler.toml` 入口与 KV 绑定、以及源码不含上游推广链接。

新增功能时请同步补测试：在 `test/worker.test.mjs` 里直接 `import { handleUpdate } from "../src/worker.js"`，用 `fakeKV` 和自定义 `fetch` 即可。

## 行为说明

- **仅单管理员私聊**：所有非管理员的私聊消息都会转发给管理员；管理员只能通过「回复 Bot 发来的消息」来回复。
- **消息类型**：文字、图片、文件、视频、语音、贴纸等，凡 Telegram `forwardMessage`/`copyMessage` 支持的都原样转发；不支持的消息会提示「暂时无法转发」。
- **显示发送者**：用户消息转发给管理员时会显示对方昵称与头像；管理员回复用复制，用户只看到 Bot 发来的普通消息，看不到管理员账号。
- **/start**：用户发 `/start` 只会收到一句欢迎语，不会通知管理员；之后正常发消息即可。
- **命令**：没有其他命令、菜单或按钮，只设置 `/start` 一个入口。
- **路由有效期 30 天**：管理员 30 天后回复旧消息会提示找不到对象；对方再发一条新消息即可恢复。
- **不同步编辑与删除**：消息发出后，在 Telegram 里编辑或删除它，不会同步到对方。相册会按多张独立消息转发。
- **已读状态**：Telegram Bot API 不向普通 Bot 提供查看用户是否已读的能力，因此本机器人不显示已读；管理员与用户的聊天中也不会暴露对方已读状态。
- **Privacy / 权限**：不需要群组权限，不需要关闭 Bot 隐私模式，也不需要数据库。

## 安全与隐私

- Webhook 只接受带正确 `X-Telegram-Bot-Api-Secret-Token` 的请求；没配 `WEBHOOK_SECRET` 时一律拒绝。
- 只有 `from.id` 等于 `ADMIN_ID` 的私聊消息才会触发向用户发送；其他任何人都不会被当作管理员。
- 消息内容经 Telegram 与 Cloudflare Worker 中转，路由表存于你的 KV；没有第三方广告、统计或外链。
- 不要把 `BOT_TOKEN`、`WEBHOOK_SECRET`、`SETUP_KEY` 或 Cloudflare API Token 写进代码仓库；`.dev.vars` 已被 `.gitignore` 忽略。Token 若泄露，立即到 BotFather 用 `/revoke` 重置。
- 不要把 Cloudflare API Token 贴进 Issue、PR 或聊天记录；可以使用最小权限的临时令牌。

## 排查

- **/setup 返回 500**：看 `error` 字段。常见原因是变量名拼错、`RELAY_KV` 未绑定、`ADMIN_ID` 不是纯数字、`WEBHOOK_SECRET` 含不允许的字符。
- **用户发 /start 没反应**：确认 `/setup` 返回过 `ok:true`；打开 `https://api.telegram.org/bot<TOKEN>/getWebhookInfo` 看 `url` 是否为你的 Worker、`last_error_message` 是否为空。
- **管理员收不到用户消息**：确认管理员已先给 Bot 点过 START；确认 `ADMIN_ID` 是管理员本人的数字 ID；确认 KV 绑定变量名是 `RELAY_KV`。
- **管理员回复后用户没收到**：必须是「回复 Bot 发来的那条消息或信息卡」；若原消息已超过 30 天，让对方重新发一条。
- **本地验证**：运行 `npm test`，当前版本 16 项测试全部通过。

## 二次开发建议

1. 先从 `MESSAGES` 改文案，这是最不影响逻辑的改动。
2. 需要过滤敏感词/限流时，在 `handleUser` 的复制前增加判断，并补对应单元测试；保持 KV 中不保存聊天内容。
3. 需要新增命令时，沿用 `/start` 的拦截方式并在 `setMyCommands` 里同步声明；不要加入推广链接或广告。
4. 需要换存储时，`bindRoute` 与 `handleAdmin` 里的 KV 调用是仅有的存储接口，替换这两处即可。

## 许可

MIT，见 [LICENSE](LICENSE)。
