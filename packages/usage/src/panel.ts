import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Key, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Display } from "./config/config.ts";
import { applyColor, formatReset, selectColor } from "./status.ts";
import { clampPercent, type Snapshot, type UsageWindow } from "./usage.ts";

/** What `/usage` shows for one provider. */
export interface PanelEntry {
  name: string;
  /** The Pi provider ID that the entry reads. */
  providerId: string;
  snapshot?: Snapshot;
  /** True while the usage is being fetched. */
  loading?: boolean;
  /** Why the last refresh failed. Shown with the last good snapshot, if there is one. */
  error?: string;
  /** The provider's bar color and width, and the thresholds and colors from which bars warn. */
  display?: Pick<Display, "barColor" | "barWidth" | "colors">;
}

type PanelTheme = Pick<Theme, "fg" | "bold" | "style"> & Partial<Pick<Theme, "bg">>;

/**
 * Keeps the windows of the selected quota groups.
 * @param snapshot The usage of one provider.
 * @param groups Name fragments, matched case-insensitively. Undefined or empty keeps every group.
 * @returns The snapshot without the windows of other groups. Windows without a group stay.
 */
export function filterGroups(snapshot: Snapshot, groups: readonly string[] | undefined): Snapshot {
  if (!groups?.length) {
    return snapshot;
  }
  const fragments = groups.map((group) => group.toLowerCase());
  const windows = snapshot.windows.filter(
    (window) => !window.group || fragments.some((fragment) => window.group?.toLowerCase().includes(fragment)),
  );
  return { ...snapshot, windows };
}

/**
 * Creates the interactive `/usage` panel with one tab per provider.
 * @param count Number of providers.
 * @param start Index of the first selected tab.
 * @param readEntries Reads the current entries of all providers, in tab order.
 * @param load Fetches the usage of one provider. The panel calls it when a tab opens for the first time and on `r`.
 * @param theme Pi's color formatter.
 * @param keybindings Pi's keybindings, for the close key.
 * @param close Closes the panel.
 * @returns The panel component. It redraws through `load`, which the caller ends with a render request.
 */
export function createPanel(
  count: number,
  start: number,
  readEntries: () => PanelEntry[],
  load: (index: number) => void,
  theme: PanelTheme,
  keybindings: Pick<KeybindingsManager, "matches">,
  close: () => void,
): Component {
  let active = start;
  const requested = new Set<number>();
  const open = (index: number, force = false) => {
    if (force || !requested.has(index)) {
      requested.add(index);
      load(index);
    }
  };
  open(active);
  return {
    render(width) {
      const entries = readEntries();
      const tabs = count > 1 ? [renderTabs(entries, active, theme, width), ""] : [];
      const shortcut = (keys: string, action: string) => theme.fg("dim", keys) + theme.fg("muted", ` ${action}`);
      const hints = [shortcut("r", "refresh"), shortcut("escape", "close")];
      if (count > 1) {
        hints.unshift(shortcut("tab/←→", "switch provider"));
      }
      const hint = hints.join(theme.fg("muted", " · "));
      const lines = visibleWidth(hint) <= width ? [hint] : hints;
      return [
        ...tabs,
        ...renderEntry(entries[active] as PanelEntry, theme, width),
        "",
        ...lines.map((line) => truncateToWidth(line, width, "")),
      ];
    },
    handleInput(data) {
      if (keybindings.matches(data, "tui.select.cancel") || data === "q") {
        close();
        return;
      }
      if (data === "r") {
        open(active, true);
        return;
      }
      const step =
        matchesKey(data, Key.tab) || matchesKey(data, Key.right)
          ? 1
          : matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left)
            ? -1
            : 0;
      if (step && count > 1) {
        active = (active + step + count) % count;
        open(active);
      }
    },
    invalidate() {},
  };
}

/**
 * Renders a tab bar with one tab for each provider.
 * @param entries The providers, in tab order.
 * @param active Index of the selected tab.
 * @param theme Pi's color formatter.
 * @param width Number of terminal columns.
 * @returns One line, clipped to `width`.
 */
export function renderTabs(entries: readonly PanelEntry[], active: number, theme: PanelTheme, width: number): string {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  }
  const pieces = entries.map((entry, index) => {
    const label = (counts.get(entry.name) ?? 0) > 1 ? `${entry.name} (${entry.providerId})` : entry.name;
    const text = ` ${label} `;
    if (index === active) {
      return theme.bg ? theme.bg("selectedBg", theme.fg("text", text)) : `[${label}]`;
    }
    return theme.fg(entry.snapshot ? "muted" : "dim", text);
  });
  return truncateToWidth(` ← ${pieces.join(" ")} →`, width, "");
}

/**
 * Renders the usage of one provider.
 * @param entry The provider and its last snapshot.
 * @param theme Pi's color formatter.
 * @param width Number of terminal columns.
 * @returns Lines, each at most `width` columns wide.
 */
export function renderEntry(entry: PanelEntry, theme: PanelTheme, width: number): string[] {
  const plan = entry.snapshot?.plan ? theme.fg("dim", ` · ${formatPlan(entry.snapshot.plan)}`) : "";
  const lines = [`${theme.bold(entry.name)}${theme.fg("dim", ` (${entry.providerId})`)}${plan}`, ""];
  if (!entry.snapshot) {
    const status = entry.loading ? theme.fg("dim", "Loading usage…") : theme.fg("error", entry.error ?? "");
    lines.push(status);
    return lines.map((line) => truncateToWidth(line, width, "…"));
  }
  let group: string | undefined;
  for (const window of entry.snapshot.windows) {
    if (window.group && window.group !== group) {
      lines.push(theme.fg("accent", window.group), "");
    }
    group = window.group;
    lines.push(..._renderWindow(window, theme, entry.display), "");
  }
  for (const balance of entry.snapshot.balances) {
    lines.push(`${balance.label}: ${theme.bold(_formatAmount(balance.amount, balance.currency))}`);
  }
  if (entry.snapshot.balances.length) {
    lines.push("");
  }
  for (const detail of entry.snapshot.details ?? []) {
    lines.push(`${detail.label}: ${theme.bold(detail.value)}`);
  }
  if (entry.snapshot.details?.length) {
    lines.push("");
  }
  const updated = `Updated ${new Date(entry.snapshot.fetchedAt).toLocaleTimeString()}`;
  lines.push(theme.fg("dim", entry.loading ? `${updated} · refreshing…` : updated));
  if (entry.error && !entry.loading) {
    lines.push(theme.fg("warning", `Refresh failed: ${entry.error}`));
  }
  return lines.map((line) => truncateToWidth(line, width, "…"));
}

/**
 * Names a subscription for display.
 * @param plan The plan as the provider reports it, for example `plus`, `max_5x`, `LEVEL_INTERMEDIATE` or `SuperGrok`.
 * @returns The plan in title case, for example "Max 5x".
 */
export function formatPlan(plan: string): string {
  const words = plan
    .replace(/[_-]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter((word) => word.toLowerCase() !== "subscription");
  const title = words.map((word) => {
    if (/^\d+x$/iu.test(word)) {
      return word.toLowerCase();
    }
    // Brand names such as `SuperGrok` already use mixed case and keep it.
    if (/[a-z]/u.test(word) && /[A-Z]/u.test(word.slice(1))) {
      return word;
    }
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });
  return title.join(" ");
}

/**
 * Renders every provider one after another, for modes without an interactive panel.
 * @param entries The providers, in order.
 * @param width Number of columns.
 * @returns Plain text lines.
 */
export function renderPlain(entries: readonly PanelEntry[], width: number): string[] {
  const theme: PanelTheme = { fg: (_color, text) => text, bold: (text) => text, style: (text) => text };
  return entries.flatMap((entry, index) => [...(index ? ["", ""] : []), ...renderEntry(entry, theme, width)]);
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function _inferWindowDurationMs(window: UsageWindow): number | undefined {
  switch (window.id) {
    case "fiveHour":
      return 5 * HOUR_MS;
    case "daily":
      return DAY_MS;
    case "weekly":
    case "fable":
    case "opus":
    case "sonnet":
      return 7 * DAY_MS;
    case "monthly":
      return 30 * DAY_MS;
    default: {
      const lower = window.label.toLowerCase();
      if (lower.includes("5-hour") || lower.includes("5 hour")) {
        return 5 * HOUR_MS;
      }
      if (lower.includes("daily")) {
        return DAY_MS;
      }
      if (lower.includes("weekly")) {
        return 7 * DAY_MS;
      }
      if (lower.includes("monthly")) {
        return 30 * DAY_MS;
      }
      return undefined;
    }
  }
}

function _timeElapsedPercent(window: UsageWindow, now: number): number | undefined {
  if (!window.resetAt) {
    return undefined;
  }
  const durationMs = window.durationMs ?? _inferWindowDurationMs(window);
  if (!durationMs || durationMs <= 0) {
    return undefined;
  }
  const remainingMs = window.resetAt - now;
  if (remainingMs <= 0 || remainingMs >= durationMs) {
    return undefined;
  }
  return ((durationMs - remainingMs) / durationMs) * 100;
}

function _renderBar(
  usedPercent: number,
  elapsedPercent: number | undefined,
  theme: PanelTheme,
  display: NonNullable<PanelEntry["display"]>,
): string {
  const width = display.barWidth;
  const filled = Math.round((clampPercent(usedPercent) / 100) * width);
  // A bar takes the warning colors of the status entry so that a near-full quota stands out in every provider color.
  const color = selectColor(display.colors, usedPercent, [display.barColor, "success"]);
  if (elapsedPercent === undefined || width < 3) {
    return applyColor(theme, "█".repeat(filled), ...color) + theme.fg("dim", "░".repeat(width - filled));
  }
  const tick = Math.max(0, Math.min(width - 1, Math.round((elapsedPercent / 100) * (width - 1))));
  const renderRange = (start: number, end: number): string => {
    if (start >= end) {
      return "";
    }
    const fillEnd = Math.max(start, Math.min(end, filled));
    const left = fillEnd > start ? applyColor(theme, "█".repeat(fillEnd - start), ...color) : "";
    const right = end > fillEnd ? theme.fg("dim", "░".repeat(end - fillEnd)) : "";
    return left + right;
  };
  return renderRange(0, tick) + theme.fg("text", "┃") + renderRange(tick + 1, width);
}

function _renderWindow(
  window: UsageWindow,
  theme: PanelTheme,
  display: PanelEntry["display"] = { barColor: "success", barWidth: 30, colors: false },
): string[] {
  const used = Math.round(window.usedPercent);
  const elapsed = _timeElapsedPercent(window, Date.now());
  const bar = _renderBar(window.usedPercent, elapsed, theme, display);
  const lines = [window.label, `${bar}  ${used}% used`];
  const reset = formatReset(window, "compact");
  if (window.resetAt && reset) {
    const at = new Date(window.resetAt).toLocaleString(undefined, {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    lines.push(theme.fg("dim", `Resets in ${reset} (${at})`));
  }
  return lines;
}

function _formatAmount(amount: number, currency: string): string {
  if (/^[A-Z]{3}$/u.test(currency)) {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
  }
  return `${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}`;
}
