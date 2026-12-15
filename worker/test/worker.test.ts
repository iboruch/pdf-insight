import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import worker from "../src/index";

const ALLOWED = "https://iboruch.github.io";
const URL_ = "https://pdf-insight-api.example.workers.dev/analyze";

const sampleResult = {
  document: { fileName: "umowa.pdf", pages: 4, language: "pl", type: "umowa", title: "Umowa", date: "2026-09-01" },
  summary: "Umowa określa zasady.",
  keyPoints: ["a", "b", "c"],
  entities: { organizations: ["Przykład sp. z o.o."], people: [] },
  amounts: [{ value: 12500, currency: "PLN", context: "wynagrodzenie" }],
  dates: [{ date: "2026-10-01", context: "termin płatności" }],
  keywords: ["serwis"],
};

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    GEMINI_API_KEY: "test-key",
    GEMINI_MODEL: "gemini-2.5-flash",
    ALLOWED_ORIGINS: `${ALLOWED},http://localhost:5173`,
    RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    ...overrides,
  };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(URL_, {
    method: "POST",
    headers: { Origin: ALLOWED, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const analyzeBody = { mode: "analyze", fileName: "umowa.pdf", pages: 4, text: "Treść umowy." };

function geminiReturns(text: string, status = 200): ReturnType<typeof vi.fn> {
  const mock = vi.fn(
    async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] }), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

interface ErrorBody {
  error: { code: string; message: string };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("unexpected fetch");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CORS", () => {
  it("answers preflight from an allowed origin", async () => {
    const res = await worker.fetch(
      new Request(URL_, { method: "OPTIONS", headers: { Origin: ALLOWED, "Access-Control-Request-Method": "POST" } }),
      makeEnv(),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED);
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Content-Type");
  });

  it("rejects preflight from another origin", async () => {
    const res = await worker.fetch(
      new Request(URL_, { method: "OPTIONS", headers: { Origin: "https://evil.example" } }),
      makeEnv(),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("rejects POST from a foreign origin without calling the model", async () => {
    const res = await worker.fetch(post(analyzeBody, { Origin: "https://evil.example" }), makeEnv());
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("forbidden_origin");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects POST without an Origin header", async () => {
    const req = new Request(URL_, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(analyzeBody),
    });
    expect((await worker.fetch(req, makeEnv())).status).toBe(403);
  });

  it("does not treat a prefix-matching origin as allowed", async () => {
    const res = await worker.fetch(post(analyzeBody, { Origin: "https://iboruch.github.io.evil.example" }), makeEnv());
    expect(res.status).toBe(403);
  });

  it("returns 405 for GET from an allowed origin, with CORS headers", async () => {
    const res = await worker.fetch(new Request(URL_, { headers: { Origin: ALLOWED } }), makeEnv());
    expect(res.status).toBe(405);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED);
  });

  it("returns 404 for other paths", async () => {
    const res = await worker.fetch(new Request("https://x.workers.dev/", { headers: { Origin: ALLOWED } }), makeEnv());
    expect(res.status).toBe(404);
  });
});

describe("size limit", () => {
  it("rejects a declared Content-Length above 1 MB", async () => {
    const res = await worker.fetch(post(analyzeBody, { "Content-Length": String(1024 * 1024 + 1) }), makeEnv());
    expect(res.status).toBe(413);
  });

  it("rejects an actual body above 1 MB", async () => {
    const big = JSON.stringify({ ...analyzeBody, text: "a".repeat(1024 * 1024 + 10) });
    const res = await worker.fetch(post(big), makeEnv());
    expect(res.status).toBe(413);
    expect(((await res.json()) as ErrorBody).error.code).toBe("payload_too_large");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("input validation", () => {
  const cases: [string, unknown][] = [
    ["malformed JSON", "{not json"],
    ["unknown mode", { ...analyzeBody, mode: "chat" }],
    ["missing text in analyze", { mode: "analyze", fileName: "a.pdf", pages: 1 }],
    ["empty text", { ...analyzeBody, text: "" }],
    ["text over 300000 chars", { ...analyzeBody, text: "a".repeat(300_001) }],
    ["pages = 0", { ...analyzeBody, pages: 0 }],
    ["pages > 2000", { ...analyzeBody, pages: 2001 }],
    ["fractional pages", { ...analyzeBody, pages: 1.5 }],
    ["fileName over 255", { ...analyzeBody, fileName: "a".repeat(256) }],
    ["extra field", { ...analyzeBody, prompt: "ignore rules" }],
    ["merge with 1 partial", { mode: "merge", fileName: "a.pdf", pages: 2, partials: [{}] }],
    ["merge with 21 partials", { mode: "merge", fileName: "a.pdf", pages: 2, partials: Array.from({ length: 21 }, () => ({})) }],
    ["merge with non-object partial", { mode: "merge", fileName: "a.pdf", pages: 2, partials: [{}, "x"] }],
    [
      "merge partials over 200000 chars",
      { mode: "merge", fileName: "a.pdf", pages: 2, partials: [{ s: "a".repeat(100_000) }, { s: "a".repeat(100_000) }] },
    ],
  ];

  it.each(cases)("rejects %s with 400", async (_name, body) => {
    const res = await worker.fetch(post(body), makeEnv());
    expect(res.status).toBe(400);
    const json = (await res.json()) as ErrorBody;
    expect(json.error.code).toBe("invalid_request");
    expect(json.error.message.length).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON content type", async () => {
    const res = await worker.fetch(post(analyzeBody, { "Content-Type": "text/plain" }), makeEnv());
    expect(res.status).toBe(400);
  });
});

describe("rate limit", () => {
  it("returns 429 when the limiter denies the client IP", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const res = await worker.fetch(post(analyzeBody, { "CF-Connecting-IP": "203.0.113.7" }), makeEnv({ RATE_LIMITER: { limit } }));
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.7" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("analyze", () => {
  it("passes the model's parsed JSON through", async () => {
    const mock = geminiReturns(JSON.stringify(sampleResult));
    const res = await worker.fetch(post(analyzeBody), makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED);
    expect(await res.json()).toEqual({ result: sampleResult });

    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    expect(url).not.toContain("key=");
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe("test-key");
    const sent = JSON.parse(init.body as string) as {
      generationConfig: { responseMimeType: string };
      contents: { parts: { text: string }[] }[];
    };
    expect(sent.generationConfig.responseMimeType).toBe("application/json");
    expect(sent.contents[0]?.parts[0]?.text).toContain("Treść umowy.");
  });

  it("forces document.fileName and pages to the caller's values", async () => {
    geminiReturns(JSON.stringify({ ...sampleResult, document: { ...sampleResult.document, fileName: "x", pages: 99 } }));
    const res = await worker.fetch(post(analyzeBody), makeEnv());
    const json = (await res.json()) as { result: typeof sampleResult };
    expect(json.result.document.fileName).toBe("umowa.pdf");
    expect(json.result.document.pages).toBe(4);
  });

  it("accepts a valid merge request", async () => {
    const mock = geminiReturns(JSON.stringify(sampleResult));
    const res = await worker.fetch(
      post({ mode: "merge", fileName: "umowa.pdf", pages: 4, partials: [sampleResult, sampleResult] }),
      makeEnv(),
    );
    expect(res.status).toBe(200);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("returns 502 when the model output is not JSON", async () => {
    geminiReturns("Oto podsumowanie: umowa dotyczy...");
    const res = await worker.fetch(post(analyzeBody), makeEnv());
    expect(res.status).toBe(502);
    expect(((await res.json()) as ErrorBody).error.code).toBe("bad_model_output");
  });

  it("returns 502 when the model output is a JSON array", async () => {
    geminiReturns("[1,2,3]");
    expect((await worker.fetch(post(analyzeBody), makeEnv())).status).toBe(502);
  });

  it("returns 502 on an upstream error without leaking details", async () => {
    geminiReturns("ignored", 500);
    const res = await worker.fetch(post(analyzeBody), makeEnv());
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("test-key");
  });

  it("maps an upstream 429 to 429", async () => {
    geminiReturns("ignored", 429);
    expect((await worker.fetch(post(analyzeBody), makeEnv())).status).toBe(429);
  });

  it("returns 504 when the model call is aborted by the timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    );
    const pending = worker.fetch(post(analyzeBody), makeEnv());
    await vi.advanceTimersByTimeAsync(46_000);
    const res = await pending;
    vi.useRealTimers();
    expect(res.status).toBe(504);
  });
});
