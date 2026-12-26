/**
 * 纸飞机双向中继 Bot · 纯净版（Cloudflare Worker）
 *
 * 只做一件事：
 *   用户私聊 Bot → 原样复制给管理员 → 管理员回复那条消息 → 原样复制回用户。
 *
 * 不包含广告、赞助链接、菜单、群组、人机验证、广播、统计等任何附加功能。
 * 功能设计参考过以下开源项目（核心代码为独立重写，未复制其实现）：
 *   - https://github.com/nyahajimi/RelayCat （MIT，私聊双向中继）
 *   - https://github.com/Msrgroup/telegram-bot-worker （群组话题式私聊转发）
 *
 * 环境变量 / 绑定：
 *   BOT_TOKEN       BotFather 发的 Token（Secret）
 *   ADMIN_ID        管理员自己的 Telegram 数字 ID
 *   WEBHOOK_SECRET  setWebhook 用密钥，需与 Telegram 请求头一致（Secret）
 *   SETUP_KEY       访问 /setup 注册 Webhook 的一次性口令（Secret，注册后可删除）
 *   RELAY_KV        KV 命名空间绑定，保存“管理员收到的消息 → 用户 ID”的路由
 */

const API_BASE = "https://api.telegram.org";
const ROUTE_PREFIX = "route:";
const SEEN_PREFIX = "seen:";
const ROUTE_TTL_SECONDS = 30 * 24 * 60 * 60; // 路由保留 30 天

export const MESSAGES = Object.freeze({
  welcome: "你好，请直接发送消息，我会转达；对方的回复也会发到这里。",
  adminHint: "请直接回复我转发的消息（或“新联系人”提示）来联系对方。",
  routeMissing: "这条消息不是从对方那里转发来的，无法确定回复给谁。请直接回复我转发的消息。",
  routeSaveFailed: "消息已转达，但回复路由保存失败。请检查 RELAY_KV 绑定。",
  routeLoadFailed: "读取回复路由失败。请检查 RELAY_KV 绑定后重试。",
  unsupported: "这条消息暂时无法转发，请换一种方式发送。",
});

class TelegramError extends Error {
  constructor(method, description, status = 0) {
    super(`${method}: ${description}`);
    this.name = "TelegramError";
    this.description = description;
    this.status = status;
  }
}

/** 读取并校验必要配置；缺项时给出可操作的错误信息。 */
function readConfig(env) {
  const token = String(env?.BOT_TOKEN ?? "").trim();
  const adminId = Number(String(env?.ADMIN_ID ?? "").trim());
  if (!token) throw new Error("配置错误：缺少 BOT_TOKEN");
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new Error("配置错误：ADMIN_ID 必须是 Telegram 数字 ID");
  }
  if (!env?.RELAY_KV) throw new Error("配置错误：缺少 KV 绑定 RELAY_KV");
  return { token, adminId, kv: env.RELAY_KV };
}

/** 调用 Telegram Bot API；失败时抛出 TelegramError（不记录 Token）。 */
async function tg(env, method, payload) {
  const { token } = readConfig(env);
  let res;
  try {
    res = await fetch(`${API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new TelegramError(method, `网络错误：${error?.message || error}`);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // 非 JSON 响应在下方统一处理
  }
  if (!res.ok || !data || data.ok !== true) {
    const description = data?.description || res.statusText || "请求失败";
    throw new TelegramError(method, description, data?.error_code || res.status);
  }
  return data.result;
}

/** 不抛异常的 Telegram 调用，供“尽力通知”场景使用。 */
async function tryTg(env, method, payload) {
  try {
    return { ok: true, result: await tg(env, method, payload) };
  } catch (error) {
    console.error(`[telegram] ${method} failed: ${error.message}`);
    return { ok: false, error: error.message, description: error.description };
  }
}

function clean(value, maxLength = 128) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

/** 一行简短的发送者标签，用于“转发被关闭、退回复制”时标明是谁。 */
function senderLabel(from) {
  const name = clean([from.first_name, from.last_name].filter(Boolean).join(" "), 80) || "未设置";
  const username = from.username ? `@${clean(from.username, 64)}` : "未设置";
  return `${name}（${username}，ID ${from.id}）`;
}

/** 首次联系时发给管理员的一张纯文本信息卡，不包含任何外链。 */
function contactCard(from) {
  const name = clean([from.first_name, from.last_name].filter(Boolean).join(" "), 80) || "未设置";
  const username = from.username ? `@${clean(from.username, 64)}` : "未设置";
  return `新联系人\n姓名：${name}\n用户名：${username}\nID：${from.id}\n直接回复消息即可回复。`;
}

function isStart(message) {
  return typeof message.text === "string" && /^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/.test(message.text.trim());
}

async function bindRoute(kv, adminMessageId, userId) {
  await kv.put(`${ROUTE_PREFIX}${adminMessageId}`, String(userId), {
    expirationTtl: ROUTE_TTL_SECONDS,
  });
}

async function handleUser(env, message) {
  const { adminId, kv } = readConfig(env);
  const from = message.from;

  // /start 只回一句使用说明，不打扰管理员，也不建立路由。
  if (isStart(message)) {
    await tg(env, "sendMessage", { chat_id: from.id, text: MESSAGES.welcome });
    return;
  }

  // 1. 优先“转发”给管理员：Telegram 会在每条消息上显示发送者昵称与头像，
  //    管理员能一眼分清是谁在说话。管理员回复仍用 copyMessage，用户看不到管理员账号。
  //    若对方关闭了转发（受保护内容），退回 copyMessage，并补一条发送者标签。
  const forwarded = await tryTg(env, "forwardMessage", {
    chat_id: adminId,
    from_chat_id: message.chat.id,
    message_id: message.message_id,
  });
  let delivered = forwarded;
  if (!forwarded.ok) {
    delivered = await tryTg(env, "copyMessage", {
      chat_id: adminId,
      from_chat_id: message.chat.id,
      message_id: message.message_id,
    });
  }

  if (!delivered.ok) {
    await tryTg(env, "sendMessage", {
      chat_id: adminId,
      text: `转发失败：${delivered.description || delivered.error}\n用户 ID：${from.id}`,
    });
    await tryTg(env, "sendMessage", { chat_id: from.id, text: MESSAGES.unsupported });
    return;
  }

  // 转发被对方关闭时，复制成功后补一条发送者标签，管理员仍能分辨是谁。
  if (!forwarded.ok) {
    await tryTg(env, "sendMessage", {
      chat_id: adminId,
      text: `来自：${senderLabel(from)}`,
      reply_to_message_id: delivered.result.message_id,
    });
  }

  // 2. 记录“管理员看到的这条消息 → 用户 ID”，管理员回复时据此找回用户。
  let routeWarned = false;
  try {
    await bindRoute(kv, delivered.result.message_id, from.id);
  } catch (error) {
    console.error(`[kv] bind copied message failed: ${error?.message || error}`);
    routeWarned = true;
    await tryTg(env, "sendMessage", { chat_id: adminId, text: MESSAGES.routeSaveFailed });
  }

  // 3. 第一次收到该用户的有效消息时，给管理员发一张信息卡；之后不再重复。
  let alreadySeen = true;
  try {
    alreadySeen = (await kv.get(`${SEEN_PREFIX}${from.id}`)) !== null;
  } catch (error) {
    console.error(`[kv] read seen flag failed: ${error?.message || error}`);
    alreadySeen = true; // 标记读不到时，优先保证消息中继，不重复发卡片。
  }
  if (alreadySeen) return;

  const card = await tryTg(env, "sendMessage", { chat_id: adminId, text: contactCard(from) });
  if (card.ok) {
    try {
      await bindRoute(kv, card.result.message_id, from.id);
    } catch (error) {
      console.error(`[kv] bind contact card failed: ${error?.message || error}`);
      if (!routeWarned) {
        routeWarned = true;
        await tryTg(env, "sendMessage", { chat_id: adminId, text: MESSAGES.routeSaveFailed });
      }
    }
  }
  try {
    await kv.put(`${SEEN_PREFIX}${from.id}`, "1");
  } catch (error) {
    console.error(`[kv] write seen flag failed: ${error?.message || error}`);
  }
}

async function handleAdmin(env, message) {
  const { kv } = readConfig(env);
  const replied = message.reply_to_message;
  const adminChatId = message.chat.id;

  // 没有“回复某条消息”时，不猜测收件人，直接提示用法。
  if (!replied) {
    await tg(env, "sendMessage", { chat_id: adminChatId, text: MESSAGES.adminHint });
    return;
  }

  let target = null;
  try {
    target = await kv.get(`${ROUTE_PREFIX}${replied.message_id}`);
  } catch (error) {
    console.error(`[kv] read route failed: ${error?.message || error}`);
    await tryTg(env, "sendMessage", { chat_id: adminChatId, text: MESSAGES.routeLoadFailed });
    return;
  }

  const userId = Number(target);
  if (!target || !Number.isSafeInteger(userId) || userId <= 0) {
    await tg(env, "sendMessage", { chat_id: adminChatId, text: MESSAGES.routeMissing });
    return;
  }

  // 把管理员这条回复原样复制给用户；不带“由管理员回复”等额外标记。
  const sent = await tryTg(env, "copyMessage", {
    chat_id: userId,
    from_chat_id: adminChatId,
    message_id: message.message_id,
  });
  if (!sent.ok) {
    await tryTg(env, "sendMessage", {
      chat_id: adminChatId,
      text: `发送失败：${sent.description || sent.error}`,
    });
  }
}

/** 处理一条 Telegram Update（只处理私聊中的 message）。 */
export async function handleUpdate(env, update) {
  const message = update?.message;
  if (!message?.chat || message.chat.type !== "private" || !message.from?.id) return;
  if (message.from.is_bot) return; // 防止与其他 Bot 互相转发形成循环

  const { adminId } = readConfig(env);
  if (String(message.from.id) === String(adminId)) {
    await handleAdmin(env, message);
    return;
  }
  await handleUser(env, message);
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** GET /setup?key=SETUP_KEY：校验 KV、注册 Webhook，并设置唯一的 /start 菜单。 */
async function handleSetup(url, env) {
  if (!env?.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const { kv } = readConfig(env);
    const secret = String(env.WEBHOOK_SECRET ?? "");
    if (!secret) throw new Error("配置错误：缺少 WEBHOOK_SECRET");
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
      throw new Error("WEBHOOK_SECRET 只能由字母、数字、下划线和连字符组成，长度 1–256");
    }

    // 先验证 KV 真的可读写，避免 Webhook 注册成功后才发现无法保存路由。
    await kv.put("__setup_check__", "ok", { expirationTtl: 60 });
    if ((await kv.get("__setup_check__")) !== "ok") {
      throw new Error("KV 读写校验失败，请检查 RELAY_KV 绑定");
    }
    await kv.delete("__setup_check__");

    const webhookUrl = `${url.origin}/webhook`;
    await tg(env, "setWebhook", {
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message"],
      drop_pending_updates: true,
    });

    // 菜单只保留 /start，不添加帮助、广告或其他入口。
    let commands = "ok";
    try {
      await tg(env, "setMyCommands", { commands: [{ command: "start", description: "开始对话" }] });
    } catch (error) {
      commands = "failed";
      console.error(`[setup] setMyCommands failed: ${error.message}`);
    }

    let info = null;
    try {
      info = await tg(env, "getWebhookInfo", {});
    } catch (error) {
      console.error(`[setup] getWebhookInfo failed: ${error.message}`);
    }

    return jsonResponse({
      ok: true,
      webhook: webhookUrl,
      commands,
      pending_update_count: info?.pending_update_count ?? null,
      last_error_message: info?.last_error_message || null,
    });
  } catch (error) {
    console.error(`[setup] failed: ${error.message}`);
    return jsonResponse({ ok: false, error: error.message }, 500);
  }
}

export async function handleFetch(request, env, ctx) {
  const url = new URL(request.url);

  if (url.pathname === "/webhook" && request.method === "POST") {
    // 必须带正确密钥；未配置 WEBHOOK_SECRET 时一律拒绝（fail closed）。
    const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!env?.WEBHOOK_SECRET || given !== env.WEBHOOK_SECRET) {
      return new Response("Forbidden", { status: 403 });
    }
    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    // 先快速回 200，再在后台转发，避免 Telegram 因超时重复推送。
    const task = handleUpdate(env, update).catch((error) => {
      console.error(`[webhook] handleUpdate failed: ${error?.message || error}`);
    });
    if (ctx?.waitUntil) ctx.waitUntil(task);
    else await task;
    return new Response("ok", { status: 200 });
  }

  if (url.pathname === "/setup" && request.method === "GET") {
    return handleSetup(url, env);
  }

  if ((url.pathname === "/" || url.pathname === "/healthz") && request.method === "GET") {
    return new Response("ok", { status: 200 });
  }

  return new Response("Not found", { status: 404 });
}

export default { fetch: handleFetch };
