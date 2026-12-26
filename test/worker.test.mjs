import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import worker, { handleUpdate, MESSAGES } from "../src/worker.js";

const ADMIN = 999;
const USER = 42;
const originalFetch = globalThis.fetch;

let calls;
let env;
let nextMessageId;
let failMethods;

function makeKV() {
  const store = new Map();
  const puts = [];
  return {
    store,
    puts,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, options) {
      store.set(key, String(value));
      puts.push({ key, options });
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

beforeEach(() => {
  calls = [];
  nextMessageId = 500;
  failMethods = new Map();
  env = {
    BOT_TOKEN: "123:test-token",
    ADMIN_ID: String(ADMIN),
    WEBHOOK_SECRET: "hook-secret",
    SETUP_KEY: "setup-key",
    RELAY_KV: makeKV(),
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = url.slice(url.lastIndexOf("/") + 1);
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push({ method, body, url });
    if (failMethods.has(method)) {
      return Response.json({ ok: false, error_code: 400, description: failMethods.get(method) });
    }
    if (method === "copyMessage" || method === "forwardMessage" || method === "sendMessage") {
      return Response.json({ ok: true, result: { message_id: nextMessageId++ } });
    }
    if (method === "setWebhook" || method === "setMyCommands") {
      return Response.json({ ok: true, result: true });
    }
    if (method === "getWebhookInfo") {
      return Response.json({ ok: true, result: { url: "https://bot.example/webhook", pending_update_count: 0 } });
    }
    return Response.json({ ok: false, error_code: 404, description: "Not Found" });
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function userUpdate(updateId, text, overrides = {}) {
  const message = {
    message_id: 10 + updateId,
    date: 1,
    chat: { id: USER, type: "private" },
    from: { id: USER, is_bot: false, first_name: "小明", last_name: "王", username: "ming" },
    text,
    ...overrides,
  };
  return { update_id: updateId, message };
}

function adminUpdate(updateId, text, replyToMessageId = null) {
  const message = {
    message_id: 900 + updateId,
    date: 1,
    chat: { id: ADMIN, type: "private" },
    from: { id: ADMIN, is_bot: false, first_name: "管理员" },
    text,
  };
  if (replyToMessageId !== null) {
    message.reply_to_message = {
      message_id: replyToMessageId,
      date: 1,
      chat: { id: ADMIN, type: "private" },
      from: { id: 123456, is_bot: true, first_name: "Relay" },
    };
  }
  return { update_id: updateId, message };
}

function methods() {
  return calls.map((call) => call.method);
}

function fakeCtx() {
  const promises = [];
  return { promises, waitUntil(promise) { promises.push(promise); } };
}

test("/start 只回欢迎语，不通知管理员，也不写路由", async () => {
  await handleUpdate(env, userUpdate(1, "/start"));
  assert.deepEqual(methods(), ["sendMessage"]);
  assert.deepEqual(calls[0].body, { chat_id: USER, text: MESSAGES.welcome });
  assert.equal(env.RELAY_KV.store.size, 0);
});

test("首次私聊：转发给管理员、发信息卡并保存两条路由；第二条消息不再发卡", async () => {
  await handleUpdate(env, userUpdate(1, "你好"));
  assert.deepEqual(methods(), ["forwardMessage", "sendMessage"]);

  assert.deepEqual(calls[0].body, { chat_id: ADMIN, from_chat_id: USER, message_id: 11 });
  assert.equal(calls[1].body.chat_id, ADMIN);
  assert.match(calls[1].body.text, /^新联系人/);
  assert.match(calls[1].body.text, /姓名：小明 王/);
  assert.match(calls[1].body.text, /用户名：@ming/);
  assert.match(calls[1].body.text, /ID：42/);
  assert.equal(env.RELAY_KV.store.get("route:500"), "42");
  assert.equal(env.RELAY_KV.store.get("route:501"), "42");
  assert.equal(env.RELAY_KV.store.get("seen:42"), "1");
  assert.equal(env.RELAY_KV.puts.find((put) => put.key === "route:500").options.expirationTtl, 30 * 24 * 60 * 60);

  calls.length = 0;
  await handleUpdate(env, userUpdate(2, "第二条"));
  assert.deepEqual(methods(), ["forwardMessage"]);
  assert.deepEqual(calls[0].body, { chat_id: ADMIN, from_chat_id: USER, message_id: 12 });
  assert.equal(env.RELAY_KV.store.get("route:502"), "42");
});

test("对方关闭转发时退回复制，并补发送者标签", async () => {
  failMethods.set("forwardMessage", "Bad Request: chat forwarded content is protected");
  await handleUpdate(env, userUpdate(1, "受保护消息"));
  assert.deepEqual(methods(), ["forwardMessage", "copyMessage", "sendMessage", "sendMessage"]);
  assert.equal(calls[1].body.chat_id, ADMIN);
  assert.match(calls[2].body.text, /^来自：小明 王（@ming，ID 42）/);
  assert.equal(calls[2].body.reply_to_message_id, 500);
  assert.equal(env.RELAY_KV.store.get("route:500"), "42");
});

test("管理员回复被复制的消息，原样复制回用户", async () => {
  await handleUpdate(env, userUpdate(1, "你好"));
  calls.length = 0;

  await handleUpdate(env, adminUpdate(2, "收到", 500));
  assert.deepEqual(methods(), ["copyMessage"]);
  assert.deepEqual(calls[0].body, { chat_id: USER, from_chat_id: ADMIN, message_id: 902 });
});

test("管理员回复“新联系人”信息卡也能找到用户", async () => {
  await handleUpdate(env, userUpdate(1, "你好"));
  calls.length = 0;

  await handleUpdate(env, adminUpdate(2, "回复信息卡", 501));
  assert.deepEqual(methods(), ["copyMessage"]);
  assert.equal(calls[0].body.chat_id, USER);
});

test("管理员没有回复具体消息时只收到用法提示，不会误发给用户", async () => {
  await handleUpdate(env, adminUpdate(1, "在吗"));
  assert.deepEqual(methods(), ["sendMessage"]);
  assert.deepEqual(calls[0].body, { chat_id: ADMIN, text: MESSAGES.adminHint });
});

test("管理员回复无法识别的消息时不会外发", async () => {
  await handleUpdate(env, adminUpdate(1, "回复旧消息", 777));
  assert.deepEqual(methods(), ["sendMessage"]);
  assert.deepEqual(calls[0].body, { chat_id: ADMIN, text: MESSAGES.routeMissing });
});

test("用户消息无法转发也无法复制时：告知管理员和用户，且不保存路由", async () => {
  failMethods.set("forwardMessage", "Bad Request: message can't be forwarded");
  failMethods.set("copyMessage", "Bad Request: message can't be copied");
  await handleUpdate(env, userUpdate(1, "无法复制的消息"));
  assert.deepEqual(methods(), ["forwardMessage", "copyMessage", "sendMessage", "sendMessage"]);
  assert.equal(calls[2].body.chat_id, ADMIN);
  assert.match(calls[2].body.text, /转发失败/);
  assert.deepEqual(calls[3].body, { chat_id: USER, text: MESSAGES.unsupported });
  assert.equal(env.RELAY_KV.store.size, 0);
});

test("管理员回复发送失败时通知管理员", async () => {
  await handleUpdate(env, userUpdate(1, "你好"));
  calls.length = 0;
  failMethods.set("copyMessage", "Forbidden: bot was blocked by the user");

  await handleUpdate(env, adminUpdate(2, "收到", 500));
  assert.deepEqual(methods(), ["copyMessage", "sendMessage"]);
  assert.equal(calls[1].body.chat_id, ADMIN);
  assert.match(calls[1].body.text, /^发送失败：Forbidden: bot was blocked by the user/);
});

test("Webhook 缺少或带错密钥时返回 403 且不转发；正确密钥时异步处理", async () => {
  const makeRequest = (headers = {}) =>
    new Request("https://bot.example/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(userUpdate(1, "你好")),
    });

  let res = await worker.fetch(makeRequest(), env, fakeCtx());
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);

  res = await worker.fetch(makeRequest({ "X-Telegram-Bot-Api-Secret-Token": "wrong" }), env, fakeCtx());
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);

  const ctx = fakeCtx();
  res = await worker.fetch(makeRequest({ "X-Telegram-Bot-Api-Secret-Token": "hook-secret" }), env, ctx);
  assert.equal(res.status, 200);
  await Promise.all(ctx.promises);
  assert.deepEqual(methods(), ["forwardMessage", "sendMessage"]);
});

test("忽略群组消息和来自 Bot 的消息", async () => {
  await handleUpdate(env, userUpdate(1, "群消息", { chat: { id: -100123, type: "group" } }));
  await handleUpdate(env, userUpdate(2, "Bot 消息", { from: { id: 555, is_bot: true, first_name: "OtherBot" } }));
  assert.equal(calls.length, 0);
});

test("/setup 用正确口令校验 KV 并注册 Webhook，只设置 /start 命令", async () => {
  let res = await worker.fetch(new Request("https://bot.example/setup?key=wrong"), env, {});
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);

  res = await worker.fetch(new Request("https://bot.example/setup?key=setup-key"), env, {});
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.webhook, "https://bot.example/webhook");
  assert.equal(data.commands, "ok");

  const setWebhook = calls.find((call) => call.method === "setWebhook");
  assert.deepEqual(setWebhook.body, {
    url: "https://bot.example/webhook",
    secret_token: "hook-secret",
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  const setCommands = calls.find((call) => call.method === "setMyCommands");
  assert.deepEqual(setCommands.body, { commands: [{ command: "start", description: "开始对话" }] });
  assert.equal(calls.some((call) => JSON.stringify(call.body).includes(env.BOT_TOKEN)), false);
  assert.equal(env.RELAY_KV.store.has("__setup_check__"), false);
});

test("/setup 在缺少 KV 绑定时返回错误且不注册 Webhook", async () => {
  delete env.RELAY_KV;
  const res = await worker.fetch(new Request("https://bot.example/setup?key=setup-key"), env, {});
  assert.equal(res.status, 500);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /RELAY_KV/);
  assert.equal(calls.length, 0);
});

test("健康检查返回 ok，未知路径返回 404", async () => {
  let res = await worker.fetch(new Request("https://bot.example/"), env, {});
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "ok");
  res = await worker.fetch(new Request("https://bot.example/nope"), env, {});
  assert.equal(res.status, 404);
});
