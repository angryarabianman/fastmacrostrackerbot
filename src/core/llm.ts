import type { Usage } from "./types";

export interface JsonRequest {
  step: Usage["step"];
  system: string;
  user: string;
  schemaName: string;
  schema: object;
  maxTokens: number;
  /**
   * A long request (a pasted recipe) takes a model much longer to answer; it overrides every timeout of the chain,
   * because handing it to the fallback after 10 s would only start the same long wait over.
   */
  timeoutMs?: number;
}

export interface LlmClient {
  readonly model: string;
  json<T>(req: JsonRequest): Promise<{ data: T; usage: Usage }>;
}

const CONNECTION_ERROR_CODES = new Set([
  "FailedToOpenSocket", "ConnectionRefused", "ConnectionClosed", "ECONNREFUSED", "ECONNRESET",
  "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH",
]);

/** Fetch failures differ by runtime; Node may wrap the socket error in a cause. */
export function isConnectionError(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (error && typeof error === "object" && !seen.has(error)) {
    seen.add(error);
    const e = error as { code?: string; name?: string; message?: string; cause?: unknown };
    if (CONNECTION_ERROR_CODES.has(e.code ?? "") || e.name === "TimeoutError") return true;
    if (e.name === "TypeError" && /^(fetch failed|failed to fetch|network request failed)$/i.test(e.message ?? "")) return true;
    error = e.cause;
  }
  return false;
}

/**
 * Chosen by eval (2026-11-05): free Nemotron 3.5 Super VL passed 96% of cases at $0 (p50 2.8 s, but spikes up to 30 s,
 * shared free limits of 20 req/min and 1000/day). DeepSeek V4.1 Flash (92%, ~$0.27 per 1k messages) takes over
 * whenever Nemotron errors, hits a limit or does not answer within PRIMARY_TIMEOUT_MS.
 */
export const DEFAULT_MODEL = "nvidia/nemotron-3.5-super-vl:free@off+deepseek/deepseek-v4.1-flash@off";
export const PRIMARY_TIMEOUT_MS = 10_000;

export type Reasoning = "default" | "off" | "low" | "medium" | "high";
/** schema: strict json_schema (default); json: plain JSON mode; prompt: schema only in the prompt */
export type JsonMode = "schema" | "json" | "prompt";

/**
 * Model spec: "deepseek/deepseek-v4.1-flash", with a reasoning suffix "…@low", and for models without
 * structured outputs a JSON mode suffix: "google/gemma-4-31b-it:free@off#json", "…#prompt".
 */
export function parseModelSpec(spec: string): { model: string; reasoning: Reasoning; mode: JsonMode } {
  const [main, mode] = spec.split("#");
  const [model, r] = main.split("@");
  return { model, reasoning: (r as Reasoning) ?? "default", mode: (mode as JsonMode) ?? "schema" };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// free models allow ~20 requests/min; wait instead of failing
const MAX_RATE_LIMIT_WAITS = 6;

export interface OpenRouterOptions {
  apiKey: string;
  spec: string;
  timeoutMs?: number;
  /** tries per request (default 2) */
  attempts?: number;
  /** wait and retry on 429 instead of failing (default true); a primary with a fallback should fail fast */
  waitOnRateLimit?: boolean;
}

export function openRouter(opts: OpenRouterOptions): LlmClient {
  const attempts = opts.attempts ?? 2;
  const waitOnRateLimit = opts.waitOnRateLimit ?? true;
  const { model, reasoning, mode } = parseModelSpec(opts.spec);
  return {
    model: opts.spec,
    async json<T>(req: JsonRequest) {
      const schemaHint = mode === "schema"
        ? ""
        : `\n\nReply with one JSON object and nothing else, matching this JSON Schema:\n${JSON.stringify(req.schema)}`;
      const body: Record<string, unknown> = {
        model,
        temperature: 0,
        // reasoning tokens count against max_tokens, and many models reason by default
        max_tokens: req.maxTokens + (reasoning === "off" ? 0 : 4000),
        messages: [
          { role: "system", content: req.system + schemaHint },
          { role: "user", content: req.user },
        ],
        usage: { include: true },
      };
      if (mode === "schema") {
        body.response_format = { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } };
        body.provider = { require_parameters: true };
      } else if (mode === "json") {
        body.response_format = { type: "json_object" };
      }
      if (reasoning === "off") body.reasoning = { enabled: false };
      else if (reasoning !== "default") body.reasoning = { effort: reasoning, exclude: true };

      let lastError: unknown;
      let rateWaits = 0;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const started = Date.now();
        try {
          const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(req.timeoutMs ?? opts.timeoutMs ?? 30_000),
          });
          if (res.status === 429 && waitOnRateLimit && rateWaits < MAX_RATE_LIMIT_WAITS) {
            rateWaits++;
            attempt--;
            const retryAfter = Number(res.headers.get("retry-after"));
            await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 5000 * rateWaits);
            continue;
          }
          const json = (await res.json()) as any;
          if (!res.ok || json.error) throw new Error(`OpenRouter ${res.status}: ${JSON.stringify(json.error ?? json)}`);
          const content: string = json.choices?.[0]?.message?.content ?? "";
          if (!content.trim()) {
            const finish = json.choices?.[0]?.finish_reason;
            const reasoning = json.usage?.completion_tokens_details?.reasoning_tokens;
            // retrying the same request would burn the same budget again — let a fallback handle it
            throw Object.assign(
              new Error(`empty content (${req.step}): finish_reason=${finish}, completion_tokens=${json.usage?.completion_tokens}, reasoning_tokens=${reasoning}, provider=${json.provider}`),
              { noRetry: true },
            );
          }
          const data = parseJson(content) as T;
          return {
            data,
            usage: {
              step: req.step,
              promptTokens: json.usage?.prompt_tokens ?? 0,
              completionTokens: json.usage?.completion_tokens ?? 0,
              cost: json.usage?.cost ?? 0,
              latencyMs: Date.now() - started,
            },
          };
        } catch (e) {
          lastError = e;
          if ((e as { noRetry?: boolean }).noRetry) break;
        }
      }
      throw lastError;
    },
  };
}

/**
 * Reasoning models sometimes spend the whole budget thinking (finish_reason=length) or time out.
 * Then the same request goes to the fallback, typically the same model with reasoning off.
 */
export function withFallback(primary: LlmClient, fallback: LlmClient): LlmClient {
  return {
    model: `${primary.model} → ${fallback.model}`,
    async json<T>(req: JsonRequest) {
      try {
        return await primary.json<T>(req);
      } catch {
        return await fallback.json<T>(req);
      }
    },
  };
}

/**
 * Model specs joined by "+": "a+b" → a, falling back to b. Every model but the last gets one try with a short
 * timeout and no waiting on rate limits, so a slow or busy primary costs at most primaryTimeoutMs.
 */
export function openRouterChain(opts: { apiKey: string; specs: string; timeoutMs?: number; primaryTimeoutMs?: number }): LlmClient {
  const specs = opts.specs.split("+").map((x) => x.trim());
  const clients = specs.map((spec, i) =>
    i < specs.length - 1
      ? openRouter({ apiKey: opts.apiKey, spec, timeoutMs: opts.primaryTimeoutMs ?? PRIMARY_TIMEOUT_MS, attempts: 1, waitOnRateLimit: false })
      : openRouter({ apiKey: opts.apiKey, spec, timeoutMs: opts.timeoutMs }),
  );
  return clients.reduceRight((next, c) => withFallback(c, next));
}

/** Models without structured outputs may wrap JSON in fences or a sentence. */
function parseJson(s: string): unknown {
  const fenced = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  const text = fenced ? fenced[1] : s;
  try {
    return JSON.parse(text);
  } catch (e) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw e;
  }
}
