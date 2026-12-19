import type { UsageConfig } from "../config/config.ts";
import { AntigravityProvider } from "./antigravity.ts";
import { AnthropicProvider, ClaudeCodeProvider } from "./claude.ts";
import { CodexProvider } from "./codex.ts";
import { CommandCodeProvider } from "./command-code.ts";
import { CopilotProvider } from "./copilot.ts";
import { CustomProvider } from "./custom.ts";
import { DeepSeekProvider } from "./deepseek.ts";
import { GoogleAiUltraProvider } from "./google-ai-ultra.ts";
import { GrokProvider } from "./grok.ts";
import { KimiProvider } from "./kimi.ts";
import { MiniMaxProvider } from "./minimax.ts";
import { MoonshotProvider } from "./moonshot.ts";
import { OpenCodeProvider } from "./opencode.ts";
import { OpenRouterProvider } from "./openrouter.ts";
import type { UsageProvider } from "./provider.ts";
import { RadiusProvider } from "./radius.ts";
import { VercelAiGatewayProvider } from "./vercel.ts";
import { XaiProvider } from "./xai.ts";
import { XiaomiProvider, XiaomiTokenPlanProvider } from "./xiaomi.ts";
import { ZaiProvider } from "./zai.ts";

export type { ProviderContext } from "./provider.ts";
export { UsageProvider } from "./provider.ts";

/** Built-in providers. The first one that matches a Pi provider ID reads its usage. */
export const builtinProviders: readonly UsageProvider[] = [
  new GoogleAiUltraProvider(),
  new CodexProvider(),
  new CommandCodeProvider(),
  new ClaudeCodeProvider(),
  new AnthropicProvider(),
  new OpenCodeProvider(),
  new ZaiProvider(),
  new KimiProvider(),
  new CopilotProvider(),
  new AntigravityProvider(),
  new GrokProvider(),
  new XaiProvider(),
  new XiaomiTokenPlanProvider(),
  new XiaomiProvider(),
  new RadiusProvider(),
  new VercelAiGatewayProvider(),
  new DeepSeekProvider(),
  new OpenRouterProvider(),
  new MoonshotProvider(),
  new MiniMaxProvider(),
];

/** A provider selected for a Pi provider ID, with the endpoints that the configuration sets. */
export interface ResolvedProvider {
  provider: UsageProvider;
  /** The exact Pi provider ID, so distinct accounts of one family keep separate caches and tabs. */
  cacheKey: string;
  endpoints?: readonly string[];
}

/**
 * Selects a built-in provider or a configured custom provider.
 * @param id Active Pi provider ID, if any.
 * @param settings Provider settings keyed by provider ID.
 * @returns The provider with exact endpoint overrides preferred over family overrides, or undefined when unsupported.
 */
export function resolveProvider(
  id: string | undefined,
  settings: UsageConfig["providers"],
): ResolvedProvider | undefined {
  if (!id) {
    return undefined;
  }
  const exact = settings.get(id)?.endpoints;
  const builtin = builtinProviders.find((provider) => provider.matches(id));
  if (builtin) {
    return {
      provider: builtin,
      cacheKey: id,
      endpoints: exact ?? settings.get(builtin.id)?.endpoints,
    };
  }
  if (exact) {
    return { provider: new CustomProvider(id, exact), cacheKey: id };
  }
  return undefined;
}
