import { test } from "node:test";
import { readFile } from "node:fs/promises";

import worker from "../src/worker.js";

test("模块入口符合 Cloudflare Workers 约定（导出 fetch）", () => {
  if (typeof worker.fetch !== "function") {
    throw new Error("src/worker.js 默认导出缺少 fetch 处理函数");
  }
});

test("wrangler.toml 声明的入口和 KV 绑定与源码一致", async () => {
  const toml = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  if (!/^main\s*=\s*"src\/worker\.js"/m.test(toml)) {
    throw new Error("wrangler.toml 的 main 必须指向 src/worker.js");
  }
  if (!/^binding\s*=\s*"RELAY_KV"/m.test(toml)) {
    throw new Error("wrangler.toml 必须声明 RELAY_KV 绑定");
  }
});

test("示例源码中不含上游广告或赞助相关外链", async () => {
  const source = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
  for (const banned of ["afdian", "t.me/", "sponsor", "推广"]) {
    if (source.includes(banned)) throw new Error(`源码不应包含：${banned}`);
  }
});
