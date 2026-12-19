import {
  type Balance,
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  parseDate,
  readEpoch,
  readNumber,
  readRecord,
  readString,
  showInStatus,
  type UsageWindow,
  type WindowSpec,
} from "../usage.ts";
import {
  fetchJson,
  HttpStatusError,
  type ProviderContext,
  readModelAuth,
  resolveModelAccountKey,
  UsageProvider,
} from "./provider.ts";

const defaultOrigin = "https://api.commandcode.ai";

const PLAN_LABELS: Readonly<Record<string, string>> = {
  "individual-go": "Go",
  "individual-goat": "GOAT",
  "individual-pro": "Pro",
  "individual-pro-v1": "Pro",
  "individual-provider": "Provider",
  "individual-max": "Max",
  "individual-ultra": "Max 20x",
  "teams-pro": "Teams Pro",
};

const PLAN_MONTHLY_CREDITS: Readonly<Record<string, number>> = {
  "individual-go": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-provider": 15,
  "individual-max": 150,
  "individual-ultra": 300,
  "teams-pro": 40,
};

/** Command Code rolling 5-hour / weekly spend caps, monthly credits and balances. */
export class CommandCodeProvider extends UsageProvider {
  readonly id = "command-code";
  readonly name = "Command Code";
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly, commonWindows.monthly];

  matches(providerId: string): boolean {
    return providerId === "command-code" || providerId.startsWith("command-code-");
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    return await resolveModelAccountKey(ctx);
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]) {
    const auth = await readModelAuth(ctx);
    if (!auth) {
      return undefined;
    }
    const origin = _resolveOrigin(endpoints?.[0] ?? auth.baseUrl);
    const headers = { Authorization: `Bearer ${auth.token}` };

    let orgId: string | undefined;
    try {
      const whoami = readRecord(await fetchJson(`${origin}/alpha/whoami`, headers));
      orgId = readString(readRecord(whoami?.org)?.id);
    } catch (error) {
      if (error instanceof HttpStatusError && (error.status === 401 || error.status === 403)) {
        throw error;
      }
    }

    const query = orgId ? `?orgId=${encodeURIComponent(orgId)}` : "";
    const [creditsResult, subscriptionsResult, summaryResult] = await Promise.allSettled([
      fetchJson(`${origin}/alpha/billing/credits${query}`, headers),
      fetchJson(`${origin}/alpha/billing/subscriptions${query}`, headers),
      fetchJson(`${origin}/alpha/usage/summary${query}`, headers),
    ]);

    if (
      creditsResult.status === "rejected" &&
      subscriptionsResult.status === "rejected" &&
      summaryResult.status === "rejected"
    ) {
      throw creditsResult.reason;
    }

    const credits = creditsResult.status === "fulfilled" ? creditsResult.value : undefined;
    const subscriptions = subscriptionsResult.status === "fulfilled" ? subscriptionsResult.value : undefined;
    const summary = summaryResult.status === "fulfilled" ? summaryResult.value : undefined;
    const snapshot = parseCommandCodeUsage(credits, subscriptions, summary);
    if (snapshot) {
      return snapshot;
    }

    if (creditsResult.status === "rejected") {
      throw creditsResult.reason;
    }
    if (subscriptionsResult.status === "rejected") {
      throw subscriptionsResult.reason;
    }
    if (summaryResult.status === "rejected") {
      throw summaryResult.reason;
    }
    return undefined;
  }
}

/**
 * Normalizes Command Code `/alpha/billing/credits`, `/alpha/billing/subscriptions`, and `/alpha/usage/summary`.
 * @param credits Parsed body of `/alpha/billing/credits`, if available.
 * @param subscriptions Parsed body of `/alpha/billing/subscriptions`, if available.
 * @param summary Parsed body of `/alpha/usage/summary`, if available.
 * @returns Rolling 5-hour / weekly windows, derived monthly window, and remaining credit balances.
 */
export function parseCommandCodeUsage(credits: unknown, subscriptions?: unknown, summary?: unknown) {
  const windows: UsageWindow[] = [];
  const balances: Balance[] = [];

  const creditsRecord = readRecord(credits);
  const creditsInner = readRecord(creditsRecord?.credits);
  const windowLimits = readRecord(creditsRecord?.windowLimits) ?? readRecord(creditsInner?.windowLimits);

  const fiveHour = _parseLimitWindow(windowLimits?.fiveHour, commonWindows.fiveHour);
  if (fiveHour) {
    windows.push(fiveHour);
  }
  const weekly = _parseLimitWindow(windowLimits?.weekly, commonWindows.weekly);
  if (weekly) {
    windows.push(weekly);
  }

  const subRecord = readRecord(subscriptions);
  const subData = readRecord(subRecord?.data) ?? subRecord;
  const planId = readString(subData?.planId);
  const plan = planId ? (PLAN_LABELS[planId] ?? planId.replace(/^individual-/, "")) : undefined;
  const monthlyStartAt = parseDate(subData?.currentPeriodStart) ?? readEpoch(subData?.currentPeriodStart);
  const monthlyResetAt = parseDate(subData?.currentPeriodEnd) ?? readEpoch(subData?.currentPeriodEnd);
  const monthlyDurationMs =
    monthlyStartAt !== undefined && monthlyResetAt !== undefined && monthlyResetAt > monthlyStartAt
      ? monthlyResetAt - monthlyStartAt
      : undefined;

  const monthlyRemaining = readNumber(creditsInner?.monthlyCredits);
  const monthlyGranted = readNumber(creditsInner?.monthlyCreditsGranted);
  const summaryRecord = readRecord(summary);
  const monthlyUsedFromSummary = readNumber(summaryRecord?.totalMonthlyCredits);

  const monthlyTotal =
    monthlyGranted !== undefined && monthlyGranted > 0
      ? monthlyGranted
      : monthlyRemaining !== undefined && monthlyUsedFromSummary !== undefined
        ? monthlyRemaining + monthlyUsedFromSummary
        : planId
          ? PLAN_MONTHLY_CREDITS[planId]
          : undefined;

  if (monthlyTotal !== undefined && monthlyTotal > 0) {
    const monthlyUsed =
      monthlyUsedFromSummary ??
      (monthlyRemaining !== undefined ? Math.max(0, monthlyTotal - monthlyRemaining) : undefined);
    if (monthlyUsed !== undefined) {
      windows.push(
        createWindow(commonWindows.monthly, clampPercent((monthlyUsed / monthlyTotal) * 100), monthlyResetAt, {
          durationMs: monthlyDurationMs,
        }),
      );
    }
  }

  if (monthlyRemaining !== undefined) {
    balances.push({ label: "Monthly credits", amount: monthlyRemaining, currency: "USD" });
  }
  const purchasedCredits = readNumber(creditsInner?.purchasedCredits);
  if (purchasedCredits !== undefined && purchasedCredits > 0) {
    balances.push({ label: "Purchased credits", amount: purchasedCredits, currency: "USD" });
  }
  const freeCredits = readNumber(creditsInner?.freeCredits);
  if (freeCredits !== undefined && freeCredits > 0) {
    balances.push({ label: "Free credits", amount: freeCredits, currency: "USD" });
  }

  return createSnapshot(windows, balances, plan);
}

function _parseLimitWindow(raw: unknown, spec: WindowSpec): UsageWindow | undefined {
  const record = readRecord(raw);
  const used = readNumber(record?.used);
  const cap = readNumber(record?.cap);
  if (used === undefined || cap === undefined || cap <= 0) {
    return undefined;
  }
  const resetAt = readEpoch(record?.resetAt) ?? parseDate(record?.resetAt);
  return createWindow(spec, clampPercent((used / cap) * 100), resetAt);
}

function _resolveOrigin(candidate: string | undefined): string {
  if (!candidate) {
    return defaultOrigin;
  }
  const url = URL.parse(candidate);
  return url?.protocol === "https:" && !url.username && !url.password ? url.origin : defaultOrigin;
}
