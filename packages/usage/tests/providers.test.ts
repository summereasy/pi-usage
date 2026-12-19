import assert from "node:assert/strict";
import { test } from "node:test";
import { AntigravityProvider } from "../src/providers/antigravity.ts";
import { AnthropicProvider, ClaudeCodeProvider } from "../src/providers/claude.ts";
import { CopilotProvider } from "../src/providers/copilot.ts";
import { GrokProvider } from "../src/providers/grok.ts";
import type { ProviderContext } from "../src/providers/index.ts";
import { builtinProviders, type ResolvedProvider, resolveProvider } from "../src/providers/index.ts";
import { blockNetwork, createFakeJwt, fixedNow, fixtures, stubEnv } from "./fixtures.ts";

const context = {
  model: { provider: "custom" },
  modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, headers: { Authorization: "Bearer test" } }) },
} as unknown as ProviderContext;

function resolveSupported(id: string, settings: Parameters<typeof resolveProvider>[1] = new Map()): ResolvedProvider {
  const resolved = resolveProvider(id, settings);
  assert.ok(resolved, id);
  return resolved;
}

test("prefers exact endpoint overrides to family overrides and bundled URLs", () => {
  const exact = ["https://quota.example/codex-account"];
  const family = ["https://quota.example/codex"];
  const overrides = new Map([
    ["openai-codex-2", { endpoints: exact }],
    ["openai-codex", { endpoints: family }],
  ]);
  assert.equal(resolveSupported("openai-codex-2", overrides).endpoints, exact);
  assert.equal(resolveSupported("openai-codex-2", overrides).cacheKey, "openai-codex-2");
  assert.equal(resolveSupported("openai-codex-3", overrides).endpoints, family);
  assert.equal(resolveSupported("openai-codex-3", overrides).cacheKey, "openai-codex-3");
  assert.equal(resolveSupported("openai-codex-work", overrides).endpoints, family);
  assert.equal(resolveSupported("openai-codex-work", overrides).cacheKey, "openai-codex-work");
  assert.equal(resolveSupported("openai-codex-3", new Map()).endpoints, undefined);
  assert.equal(resolveSupported("openai-codex-3", new Map()).cacheKey, "openai-codex-3");
  assert.equal(resolveProvider("missing", overrides), undefined);
});

test("matches each supported Pi provider ID and rejects unrelated or unavailable providers", () => {
  const families: Record<string, string> = {
    "google-ai-ultra": "google-ai-ultra",
    "google-ai-ultra-2": "google-ai-ultra",
    "openai-codex": "openai-codex",
    "openai-codex-2": "openai-codex",
    "openai-codex-work": "openai-codex",
    "command-code": "command-code",
    "command-code-work": "command-code",
    "claude-code": "claude-code",
    "claude-bridge": "claude-code",
    "claude-bridge-work": "claude-code",
    anthropic: "anthropic",
    "anthropic-work": "anthropic",
    "opencode-go": "opencode",
    "opencode-go-2": "opencode",
    opencode: "opencode",
    zai: "zai",
    "zai-coding-cn": "zai",
    "kimi-coding": "kimi",
    "github-copilot": "copilot",
    "github-copilot-work": "copilot",
    copilot: "copilot",
    "copilot-2": "copilot",
    antigravity: "antigravity",
    "antigravity-2": "antigravity",
    agy: "antigravity",
    "agy-work": "antigravity",
    "grok-cli": "grok",
    "pi-grok-build": "grok",
    xai: "xai",
    "xiaomi-token-plan-ams": "xiaomi-token-plan",
    "xiaomi-token-plan-sgp": "xiaomi-token-plan",
    "xiaomi-token-plan-cn": "xiaomi-token-plan",
    xiaomi: "xiaomi",
    radius: "radius",
    "vercel-ai-gateway": "vercel-ai-gateway",
    deepseek: "deepseek",
    openrouter: "openrouter",
    moonshotai: "moonshotai",
    "moonshotai-cn": "moonshotai",
    minimax: "minimax",
    "minimax-cn": "minimax",
  };
  for (const [id, family] of Object.entries(families)) {
    assert.equal(resolveSupported(id).provider.id, family, id);
  }
  assert.equal(new Set(builtinProviders.map((provider) => provider.id)).size, builtinProviders.length);

  // Wrong-provider negatives: never map API-only, SIWC, Vertex, Qwen Token Plan or Meta onto another route.
  const unsupported = [
    "google",
    "google-vertex",
    "google-gemini-cli",
    "google-antigravity",
    "openai",
    "meta",
    "qwen-token-plan",
    "qwen-token-plan-cn",
    "qwen-token-plan-individual",
    "qwen-token-plan-individual-cn",
    "amazon-bedrock",
    "azure",
    "groq",
    "mistral",
    "ollama",
  ];
  for (const id of unsupported) {
    assert.equal(resolveProvider(id, new Map()), undefined, `${id} must stay unmapped`);
  }
});

test("GoogleAiUltraProvider sends Bearer OAuth without DPoP, rejects API keys and surfaces expired auth", async (t) => {
  const seen: { url: string; headers: Record<string, string>; redirect: string | undefined }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    seen.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      redirect: init?.redirect,
    });
    return Response.json(fixtures.googleAiUltraActive.payload);
  });

  const { provider } = resolveSupported("google-ai-ultra");
  const oauthCtx = {
    model: { id: "gemini-4-hydrogen", provider: "google-ai-ultra" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true, headers: { Authorization: "Bearer ya29.ultra-token" } }),
    },
  } as unknown as ProviderContext;

  const snapshot = await provider.fetchUsage(oauthCtx);
  assert.ok(snapshot);
  assert.equal(snapshot.windows[0]?.usedPercent, 14.5);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url, "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota");
  assert.equal(seen[0]?.headers.Authorization, "Bearer ya29.ultra-token");
  assert.equal(seen[0]?.headers.DPoP, undefined);
  assert.equal(seen[0]?.redirect, "error");

  // Gemini API keys and non-OAuth credentials are rejected before any request is sent.
  seen.length = 0;
  for (const badCtx of [
    {
      model: { id: "gemini-4-hydrogen", provider: "google-ai-ultra" },
      modelRegistry: {
        isUsingOAuth: () => false,
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "AIzaSyExampleKey" }),
      },
    },
    {
      model: { id: "gemini-4-hydrogen", provider: "google-ai-ultra" },
      modelRegistry: {
        isUsingOAuth: () => true,
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "AIzaSyLeakedKey" }),
      },
    },
  ]) {
    assert.equal(await provider.fetchUsage(badCtx as unknown as ProviderContext), undefined);
  }
  assert.equal(seen.length, 0);

  // An expired 7-day OAuth refresh error from Pi is surfaced rather than hidden as missing credentials.
  await assert.rejects(
    async () =>
      await provider.fetchUsage({
        model: { id: "gemini-4-hydrogen", provider: "google-ai-ultra" },
        modelRegistry: {
          isUsingOAuth: () => true,
          getApiKeyAndHeaders: async () => ({
            ok: false,
            error: "Google AI Ultra sign-in expired. Run /login google-ai-ultra.",
          }),
        },
      } as unknown as ProviderContext),
    /sign-in expired/u,
  );
  assert.equal(seen.length, 0);
});

test("AnthropicProvider rejects pay-as-you-go API keys and ClaudeCodeProvider uses injected credentials", async (t) => {
  const fetchMock = blockNetwork(t);
  const anthropic = new AnthropicProvider();

  // Pay-as-you-go ANTHROPIC_API_KEY must never reach /api/oauth/*.
  for (const badCtx of [
    {
      model: { provider: "anthropic" },
      modelRegistry: {
        isUsingOAuth: () => false,
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "sk-ant-api03-example" }),
      },
    },
    {
      model: { provider: "anthropic" },
      modelRegistry: {
        isUsingOAuth: () => false,
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "custom-api-key" }),
      },
    },
  ]) {
    assert.equal(await anthropic.fetchUsage(badCtx as unknown as ProviderContext), undefined);
  }
  assert.equal(fetchMock.mock.callCount(), 0);

  // ClaudeCodeProvider with injected reader works for both claude-code and claude-bridge without touching Keychain.
  fetchMock.mock.mockImplementation(async () => Response.json(fixtures.claudeSpendAndScoped.payload));
  const bridge = new ClaudeCodeProvider(async () => ({
    accessToken: "sk-ant-oat01-example",
    accountId: "acct-1",
    plan: "max_5x",
  }));
  const snapshot = await bridge.fetchUsage({
    model: { provider: "claude-bridge" },
    modelRegistry: {},
  } as unknown as ProviderContext);
  assert.ok(snapshot);
  assert.equal(snapshot.plan, "max_5x");
  assert.equal(snapshot.windows[0]?.usedPercent, 18);
  assert.equal(await bridge.resolveAccountKey(), await bridge.resolveAccountKey());
});

test("CodexProvider rejects plain OpenAI API keys and derives stable account keys from JWT claims", async (t) => {
  const fetchMock = blockNetwork(t);
  const { provider } = resolveSupported("openai-codex-work");

  assert.equal(
    await provider.fetchUsage({
      model: { provider: "openai-codex-work" },
      modelRegistry: {
        isUsingOAuth: () => false,
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "sk-proj-example" }),
      },
    } as unknown as ProviderContext),
    undefined,
  );
  assert.equal(fetchMock.mock.callCount(), 0);

  const jwtA1 = createFakeJwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_A" }, jti: "1" });
  const jwtA2 = createFakeJwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_A" }, jti: "2" });
  const jwtB = createFakeJwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_B" }, jti: "3" });
  const ctxWith = (token: string) =>
    ({
      model: { provider: "openai-codex" },
      modelRegistry: { isUsingOAuth: () => true, getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }) },
    }) as unknown as ProviderContext;

  const keyA1 = await provider.resolveAccountKey(ctxWith(jwtA1));
  const keyA2 = await provider.resolveAccountKey(ctxWith(jwtA2));
  const keyB = await provider.resolveAccountKey(ctxWith(jwtB));
  assert.ok(keyA1);
  assert.equal(keyA1, keyA2);
  assert.notEqual(keyA1, keyB);
});

test("XaiProvider separates Pi OAuth SuperGrok billing from Management API prepaid balance", async (t) => {
  stubEnv(t, { XAI_MANAGEMENT_API_KEY: "mgmt-secret", XAI_TEAM_ID: "team-123" });
  const seen: { url: string; headers: Record<string, string> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url.endsWith("/v1/billing?format=credits")) {
      return Response.json(fixtures.grokUnifiedCreditsProbe.payload);
    }
    if (url.endsWith("/v1/billing")) {
      return Response.json(fixtures.grokUnifiedMonthly.payload);
    }
    return Response.json({ total: { val: "-2500" } });
  });

  const { provider } = resolveSupported("xai");
  const oauthCtx = {
    model: { provider: "xai" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "xai-oauth-token" }),
    },
  } as unknown as ProviderContext;

  // OAuth route calls SuperGrok billing (with unified fallback) and ignores Management env vars.
  const oauthSnap = await provider.fetchUsage(oauthCtx);
  assert.ok(oauthSnap);
  assert.equal(oauthSnap.windows[0]?.label, "Credits (monthly)");
  assert.equal(oauthSnap.windows[0]?.usedPercent, 25);
  assert.deepEqual(oauthSnap.balances, [{ label: "Prepaid credits", amount: 15, currency: "USD" }]);
  assert.deepEqual(
    seen.map((call) => call.url),
    ["https://cli-chat-proxy.grok.com/v1/billing?format=credits", "https://cli-chat-proxy.grok.com/v1/billing"],
  );
  assert.equal(seen[0]?.headers.Authorization, "Bearer xai-oauth-token");
  assert.equal(seen[0]?.headers["x-xai-token-auth"], "xai-grok-cli");

  // API-key mode reads Management API balance, never sends XAI_API_KEY to cli-chat-proxy.
  seen.length = 0;
  const apiKeyCtx = {
    model: { provider: "xai" },
    modelRegistry: {
      isUsingOAuth: () => false,
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "xai-inference-key" }),
    },
  } as unknown as ProviderContext;
  const apiSnap = await provider.fetchUsage(apiKeyCtx);
  assert.ok(apiSnap);
  assert.deepEqual(apiSnap.windows, []);
  assert.deepEqual(apiSnap.balances, [{ label: "Prepaid credits", amount: 25, currency: "USD" }]);
  assert.deepEqual(
    seen.map((call) => call.url),
    ["https://management-api.x.ai/v1/billing/teams/team-123/prepaid/balance"],
  );
  assert.equal(seen[0]?.headers.Authorization, "Bearer mgmt-secret");

  // Without management env vars in API-key mode, never send inference key anywhere.
  seen.length = 0;
  stubEnv(t, { XAI_MANAGEMENT_API_KEY: undefined, XAI_TEAM_ID: undefined });
  assert.equal(await provider.fetchUsage(apiKeyCtx), undefined);
  assert.equal(seen.length, 0);
});

test("GrokProvider falls back to unified billing with injected CLI auth", async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    return Response.json(
      url.endsWith("format=credits") ? fixtures.grokUnifiedCreditsProbe.payload : fixtures.grokUnifiedMonthly.payload,
    );
  });
  const provider = new GrokProvider(async () => ({ key: "grok-cli-token", userId: "u-1" }));
  const snapshot = await provider.fetchUsage({
    model: { provider: "grok-cli" },
    modelRegistry: {},
  } as unknown as ProviderContext);
  assert.ok(snapshot);
  assert.equal(snapshot.windows[0]?.usedPercent, 25);
  assert.deepEqual(seen, [
    "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
    "https://cli-chat-proxy.grok.com/v1/billing",
  ]);
});

test("regional providers isolate hosts strictly and never leak keys across regions", async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    return new Response(null, { status: 500 });
  });
  const ctxFor = (provider: string, apiKey = "tp-region-key") =>
    ({
      model: { provider },
      modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey }) },
    }) as unknown as ProviderContext;

  const expectedHosts: [string, string, string][] = [
    ["zai", "https://api.z.ai/api/monitor/usage/quota/limit", "zai-key"],
    ["zai-coding-cn", "https://open.bigmodel.cn/api/monitor/usage/quota/limit", "zai-cn-key"],
    ["minimax", "https://api.minimax.io/v1/token_plan/remains", "mm-key"],
    ["minimax-cn", "https://api.minimaxi.com/v1/token_plan/remains", "mm-cn-key"],
    ["moonshotai", "https://api.moonshot.ai/v1/users/me/balance", "ms-key"],
    ["moonshotai-cn", "https://api.moonshot.cn/v1/users/me/balance", "ms-cn-key"],
    ["xiaomi-token-plan-ams", "https://token-plan-ams.xiaomimimo.com/v1/platform/token_plan", "tp-ams"],
    ["xiaomi-token-plan-sgp", "https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan", "tp-sgp"],
    ["xiaomi-token-plan-cn", "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan", "tp-cn"],
    ["xiaomi", "https://api.xiaomimimo.com/v1/platform/balance", "sk-mimo"],
  ];

  for (const [id, expectedUrl, key] of expectedHosts) {
    seen.length = 0;
    const { provider } = resolveSupported(id);
    await assert.rejects(async () => await provider.fetchUsage(ctxFor(id, key)), /HTTP 500/u);
    assert.deepEqual(seen, [expectedUrl], `${id} must hit only ${expectedUrl}`);
  }

  // Xiaomi rejects mismatched key families before sending any request.
  seen.length = 0;
  assert.equal(
    await resolveSupported("xiaomi-token-plan-ams").provider.fetchUsage(ctxFor("xiaomi-token-plan-ams", "sk-payg")),
    undefined,
  );
  assert.equal(await resolveSupported("xiaomi").provider.fetchUsage(ctxFor("xiaomi", "tp-plan")), undefined);
  assert.equal(await resolveSupported("xiaomi").provider.fetchUsage(ctxFor("xiaomi", "ttp-plan")), undefined);
  assert.equal(seen.length, 0);
});

test("OpenCodeProvider prefers documented /inference/go/v1/usage, falls back on 503, and stops on 401", async (t) => {
  const seen: string[] = [];
  let mode: "503-then-ok" | "401" = "503-then-ok";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    if (mode === "401") {
      return new Response(null, { status: 401 });
    }
    return url.includes("/inference/")
      ? new Response(null, { status: 503 })
      : Response.json(fixtures.opencodeGoUsage.payload);
  });

  const { provider } = resolveSupported("opencode-go");
  const ocCtx = {
    model: { provider: "opencode-go" },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "oc-key" }) },
  } as unknown as ProviderContext;

  const snapshot = await provider.fetchUsage(ocCtx);
  assert.ok(snapshot);
  assert.equal(snapshot.windows[0]?.usedPercent, 12);
  assert.deepEqual(seen, ["https://opencode.ai/inference/go/v1/usage", "https://opencode.ai/zen/go/v1/usage"]);

  // Auth rejection stops immediately without retrying the fallback path.
  seen.length = 0;
  mode = "401";
  await assert.rejects(async () => await provider.fetchUsage(ocCtx), /HTTP 401/u);
  assert.deepEqual(seen, ["https://opencode.ai/inference/go/v1/usage"]);
});

test("RadiusProvider reads context, billing and membership seat on default or custom HTTPS gateway", async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    if (url.endsWith("/v1/context")) {
      return Response.json(fixtures.radiusContext.payload);
    }
    if (url.endsWith("/billing")) {
      return Response.json(fixtures.radiusBilling.payload);
    }
    if (url.endsWith("/billing/membership")) {
      return Response.json(fixtures.radiusMembership.payload);
    }
    return new Response(null, { status: 404 });
  });

  const { provider } = resolveSupported("radius");
  const snapshot = await provider.fetchUsage({
    model: { provider: "radius", baseUrl: "https://gw.radius.example/v1" },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "rad-token" }) },
  } as unknown as ProviderContext);
  assert.ok(snapshot);
  assert.equal(snapshot.plan, "Radius Pro");
  assert.equal(snapshot.windows[0]?.usedPercent, 40);
  assert.equal(snapshot.windows[0]?.resetAt, Date.parse("2027-01-01T00:00:00Z"));
  assert.deepEqual(snapshot.balances, [
    { label: "Available", amount: 47.5, currency: "USD" },
    { label: "Credit balance", amount: 50, currency: "USD" },
    { label: "Current month", amount: 12.25, currency: "USD" },
  ]);
  assert.deepEqual(seen, [
    "https://gw.radius.example/v1/context",
    "https://gw.radius.example/v1/organizations/org_example_1/billing",
    "https://gw.radius.example/v1/organizations/org_example_1/billing/membership",
  ]);
});

test("CommandCodeProvider reads rolling caps, derived monthly quota, orgId query and short-circuits on 401", async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    if (url.endsWith("/alpha/whoami")) {
      return Response.json({ success: true, user: { id: "u1" }, org: null });
    }
    if (url.endsWith("/alpha/billing/credits")) {
      return Response.json({
        credits: { monthlyCredits: 56, purchasedCredits: 5, freeCredits: 0 },
        windowLimits: {
          limited: true,
          fiveHour: { used: 3.5, cap: 14, exceeded: false, resetAt: 1_800_000_000_000 },
          weekly: { used: 7, cap: 35, exceeded: false, resetAt: 1_800_500_000_000 },
        },
      });
    }
    if (url.endsWith("/alpha/billing/subscriptions")) {
      return Response.json({
        success: true,
        data: { planId: "individual-goat", status: "active", currentPeriodEnd: "2027-01-11T06:21:19.000Z" },
      });
    }
    if (url.endsWith("/alpha/usage/summary")) {
      return Response.json({ totalMonthlyCredits: 14 });
    }
    return new Response(null, { status: 404 });
  });

  const { provider } = resolveSupported("command-code");
  const snapshot = await provider.fetchUsage({
    model: { provider: "command-code", baseUrl: "https://api.commandcode.ai/provider/v1" },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "cmd-token" }) },
  } as unknown as ProviderContext);
  assert.ok(snapshot);
  assert.equal(snapshot.plan, "GOAT");
  assert.deepEqual(
    snapshot.windows.map((w) => ({ id: w.id, usedPercent: w.usedPercent, resetAt: w.resetAt })),
    [
      { id: "fiveHour", usedPercent: 25, resetAt: 1_800_000_000_000 },
      { id: "weekly", usedPercent: 20, resetAt: 1_800_500_000_000 },
      { id: "monthly", usedPercent: 20, resetAt: Date.parse("2027-01-11T06:21:19.000Z") },
    ],
  );
  assert.deepEqual(snapshot.balances, [
    { label: "Monthly credits", amount: 56, currency: "USD" },
    { label: "Purchased credits", amount: 5, currency: "USD" },
  ]);
  assert.deepEqual(seen, [
    "https://api.commandcode.ai/alpha/whoami",
    "https://api.commandcode.ai/alpha/billing/credits",
    "https://api.commandcode.ai/alpha/billing/subscriptions",
    "https://api.commandcode.ai/alpha/usage/summary",
  ]);

  // Org account appends ?orgId= and falls back to plan cap when summary fails.
  const orgSeen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    orgSeen.push(url);
    if (url.endsWith("/alpha/whoami")) {
      return Response.json({ success: true, user: { id: "u1" }, org: { id: "org_42" } });
    }
    if (url.includes("/alpha/billing/credits")) {
      return Response.json({ credits: { monthlyCredits: 30, purchasedCredits: 0, freeCredits: 0 } });
    }
    if (url.includes("/alpha/billing/subscriptions")) {
      return Response.json({ success: true, data: { planId: "teams-pro", currentPeriodEnd: "2027-02-01T00:00:00Z" } });
    }
    return new Response(null, { status: 503 });
  });
  const orgSnapshot = await provider.fetchUsage({
    model: { provider: "command-code" },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "cmd-token" }) },
  } as unknown as ProviderContext);
  assert.ok(orgSnapshot);
  assert.equal(orgSnapshot.plan, "Teams Pro");
  assert.equal(orgSnapshot.windows[0]?.id, "monthly");
  assert.equal(orgSnapshot.windows[0]?.usedPercent, 25);
  assert.deepEqual(orgSeen, [
    "https://api.commandcode.ai/alpha/whoami",
    "https://api.commandcode.ai/alpha/billing/credits?orgId=org_42",
    "https://api.commandcode.ai/alpha/billing/subscriptions?orgId=org_42",
    "https://api.commandcode.ai/alpha/usage/summary?orgId=org_42",
  ]);

  // 401 on whoami aborts without hitting billing endpoints.
  const authSeen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    authSeen.push(url);
    return new Response(null, { status: 401 });
  });
  await assert.rejects(
    () =>
      provider.fetchUsage({
        model: { provider: "command-code" },
        modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "bad-token" }) },
      } as unknown as ProviderContext),
    /HTTP 401/,
  );
  assert.deepEqual(authSeen, ["https://api.commandcode.ai/alpha/whoami"]);
});

test("AntigravityProvider uses injected CLI runner and stays isolated from Google AI Ultra", async (t) => {
  blockNetwork(t);
  stubEnv(t, { AGY_BIN: "/fake/bin/agy" });
  const calls: { command: string; args: readonly string[] }[] = [];
  const provider = new AntigravityProvider(async (command, args) => {
    calls.push({ command, args });
    return JSON.stringify({
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [{ window: "5h", remaining_fraction: 0.6, reset_time: "2026-12-12T17:00:00Z" }],
            },
          ],
        },
      },
    });
  });

  const snapshot = await provider.fetchUsage({
    model: { id: "gemini-4-pro", provider: "antigravity" },
    modelRegistry: {},
  } as unknown as ProviderContext);
  assert.ok(snapshot);
  assert.equal(snapshot.windows[0]?.usedPercent, 40);
  assert.deepEqual(calls, [
    { command: "/fake/bin/agy", args: ["--print", "/usage", "--output-format", "json", "--print-timeout", "30s"] },
  ]);
});

test("fetches normalized windows for a configured provider and tries fallback URLs", async (t) => {
  const urls = ["https://quota.example/first", "https://quota.example/second"];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    url === urls[0]
      ? new Response(null, { status: 503 })
      : Response.json({ fiveHour: { usedPercent: 0, resetAt: 1_900_000_000_000 }, weekly: { usedPercent: 101 } }),
  );
  const { provider, endpoints } = resolveSupported("custom", new Map([["custom", { endpoints: urls }]]));
  const snapshot = await provider.fetchUsage(context, endpoints);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.windows, [
    { id: "fiveHour", label: "5-hour limit", usedPercent: 0, resetAt: 1_900_000_000_000 },
  ]);
  assert.deepEqual(
    fetch.mock.calls.map(({ arguments: args }) => args[0]),
    urls,
  );
  for (const {
    arguments: [, options],
  } of fetch.mock.calls) {
    assert.ok(options);
    assert.equal((options.headers as Record<string, string>).Authorization, "Bearer test");
    assert.equal(options.redirect, "error");
  }
});

test("reads the key limit when OpenRouter refuses the credits request", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("/key")
      ? Response.json({ data: { limit: 50, limit_remaining: 40, limit_reset: "weekly" } })
      : new Response(null, { status: 403 }),
  );
  const { provider } = resolveSupported("openrouter");
  const snapshot = await provider.fetchUsage({ ...context, model: { provider: "openrouter" } } as ProviderContext);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.windows, [{ id: "key", label: "Key limit (weekly)", usedPercent: 20 }]);
  assert.deepEqual(snapshot.balances, []);
});

test("keeps OpenRouter credits balance when /key fails and rejects when both endpoints fail", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("/key")
      ? new Response(null, { status: 503 })
      : Response.json({ data: { total_credits: 25, total_usage: 5 } }),
  );
  const { provider } = resolveSupported("openrouter");
  const snapshot = await provider.fetchUsage({ ...context, model: { provider: "openrouter" } } as ProviderContext);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.windows, []);
  assert.deepEqual(snapshot.balances, [{ label: "Credits", amount: 20, currency: "USD" }]);

  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(
    async () => await provider.fetchUsage({ ...context, model: { provider: "openrouter" } } as ProviderContext),
    /HTTP 503/,
  );
});

test("CopilotProvider uses the stored GitHub OAuth token and never sends an exchanged inference token", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: fixedNow });
  const seen: { url: string; auth: string | undefined }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    return Response.json({
      copilot_plan: "individual_pro",
      quota_snapshots: { premium_interactions: { entitlement: 100, remaining: 75 } },
    });
  });

  let credentialReads = 0;
  const oauthProvider = new CopilotProvider((id) => {
    credentialReads++;
    return id === "github-copilot"
      ? ({
          type: "oauth",
          refresh: "gho_original_github_token",
          access: "tid=123;exp=999999;proxy-ep=proxy.individual.githubcopilot.com",
          expires: Date.now() + 60_000,
          enterpriseUrl: "company.ghe.com",
        } as ReturnType<ConstructorParameters<typeof CopilotProvider>[0] & ((id: string) => never)>)
      : undefined;
  });
  const oauthCtx = {
    model: { provider: "github-copilot" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "tid=123;exp=999999" }),
    },
  } as unknown as ProviderContext;
  const snapshot = await oauthProvider.fetchUsage(oauthCtx);
  assert.ok(snapshot);
  assert.equal(snapshot.windows[0]?.usedPercent, 25);
  assert.equal(credentialReads, 1);
  assert.deepEqual(seen, [
    { url: "https://api.company.ghe.com/copilot_internal/user", auth: "token gho_original_github_token" },
  ]);

  // Enterprise URLs that already include `api.` are not double-prefixed.
  seen.length = 0;
  const apiPrefixed = new CopilotProvider(
    () =>
      ({ type: "oauth", refresh: "gho_original_github_token", enterpriseUrl: "api.company.ghe.com" }) as ReturnType<
        ConstructorParameters<typeof CopilotProvider>[0] & ((id: string) => never)
      >,
  );
  await apiPrefixed.fetchUsage(oauthCtx);
  assert.deepEqual(seen, [
    { url: "https://api.company.ghe.com/copilot_internal/user", auth: "token gho_original_github_token" },
  ]);

  // Explicit override endpoints win over the OAuth enterprise URL.
  seen.length = 0;
  await oauthProvider.fetchUsage(oauthCtx, ["https://custom.example/copilot"]);
  assert.deepEqual(seen, [{ url: "https://custom.example/copilot", auth: "token gho_original_github_token" }]);

  // An enterprise URL that is not a bare host name never receives the GitHub token.
  seen.length = 0;
  const pathProvider = new CopilotProvider(
    () =>
      ({ type: "oauth", refresh: "gho_original_github_token", enterpriseUrl: "evil.example/x?" }) as ReturnType<
        ConstructorParameters<typeof CopilotProvider>[0] & ((id: string) => never)
      >,
  );
  await assert.rejects(async () => await pathProvider.fetchUsage(oauthCtx), /not a host name/);
  assert.equal(seen.length, 0);

  // Missing stored GitHub OAuth credential fails cleanly without sending the inference token.
  const missingStore = new CopilotProvider(() => undefined);
  await assert.rejects(async () => await missingStore.fetchUsage(oauthCtx), /no stored GitHub token/);
  assert.equal(seen.length, 0);

  // Non-OAuth exchanged Copilot session token is rejected before making a request.
  const apiKeyProvider = new CopilotProvider(() => undefined);
  await assert.rejects(
    async () =>
      await apiKeyProvider.fetchUsage({
        model: { provider: "github-copilot" },
        modelRegistry: {
          isUsingOAuth: () => false,
          getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "tid=abc;exp=12345" }),
        },
      } as unknown as ProviderContext),
    /inference token/,
  );
  assert.equal(seen.length, 0);
});
