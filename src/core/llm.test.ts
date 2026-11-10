// Fallback timing of the model chain against a fake OpenRouter (no network, no cost).
import { afterEach, describe, expect, test } from "bun:test";
import { isConnectionError, openRouterChain } from "./llm";

describe("connection errors", () => {
  test.each(["FailedToOpenSocket", "ConnectionRefused", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT"])("recognizes %s", (code) => {
    expect(isConnectionError(Object.assign(new Error("connection failed"), { code }))).toBe(true);
  });

  test("recognizes timeouts and wrapped fetch errors", () => {
    expect(isConnectionError(new DOMException("Timed out", "TimeoutError"))).toBe(true);
    expect(isConnectionError(new TypeError("fetch failed"))).toBe(true);
    expect(isConnectionError(new Error("request failed", { cause: { code: "EAI_AGAIN" } }))).toBe(true);
  });

  test("does not classify parsing or programming errors as connection failures", () => {
    for (const error of [new SyntaxError("Invalid JSON"), new TypeError("Cannot read properties of null"), new Error("OpenRouter 400"), null, "ConnectionRefused"]) {
      expect(isConnectionError(error)).toBe(false);
    }
  });

  test("handles a cyclic error cause", () => {
    const error = new Error("unexpected error");
    error.cause = error;
    expect(isConnectionError(error)).toBe(false);
  });
});

type Behaviour = { delayMs?: number; status?: number };
let behaviour: Record<string, Behaviour> = {};
let calls: string[] = [];
const realFetch = globalThis.fetch;

function fakeFetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const model = JSON.parse(String(init?.body)).model as string;
  calls.push(model);
  const b = behaviour[model] ?? {};
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const body = b.status && b.status !== 200
        ? { error: { message: "rate limited", code: b.status } }
        : { choices: [{ message: { content: JSON.stringify({ answeredBy: model }) } }], usage: { cost: 0 } };
      resolve(new Response(JSON.stringify(body), { status: b.status ?? 200 }));
    }, b.delayMs ?? 1);
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(init.signal!.reason);
    });
  });
}

const req = { step: "parse" as const, system: "", user: "", schemaName: "x", schema: {}, maxTokens: 10 };
const chain = () => openRouterChain({ apiKey: "test", specs: "free/primary@off+paid/fallback@off", primaryTimeoutMs: 100 });

describe("model chain", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
    behaviour = {};
    calls = [];
  });

  test("a fast primary answers, the fallback is never called", async () => {
    globalThis.fetch = fakeFetch as typeof fetch;
    const r = await chain().json<{ answeredBy: string }>(req);
    expect(r.data.answeredBy).toBe("free/primary");
    expect(calls).toEqual(["free/primary"]);
  });

  test("a slow primary is cut off at the timeout and the fallback answers", async () => {
    globalThis.fetch = fakeFetch as typeof fetch;
    behaviour["free/primary"] = { delayMs: 2000 };
    const started = Date.now();
    const r = await chain().json<{ answeredBy: string }>(req);
    expect(r.data.answeredBy).toBe("paid/fallback");
    expect(Date.now() - started).toBeLessThan(500); // 100 ms timeout, one try, then the fallback
    expect(calls).toEqual(["free/primary", "paid/fallback"]);
  });

  test("a rate-limited primary goes to the fallback at once instead of waiting", async () => {
    globalThis.fetch = fakeFetch as typeof fetch;
    behaviour["free/primary"] = { status: 429 };
    const started = Date.now();
    const r = await chain().json<{ answeredBy: string }>(req);
    expect(r.data.answeredBy).toBe("paid/fallback");
    expect(Date.now() - started).toBeLessThan(500);
    expect(calls).toEqual(["free/primary", "paid/fallback"]);
  });

  test("an error from the primary goes to the fallback", async () => {
    globalThis.fetch = fakeFetch as typeof fetch;
    behaviour["free/primary"] = { status: 500 };
    expect((await chain().json<{ answeredBy: string }>(req)).data.answeredBy).toBe("paid/fallback");
  });
});
