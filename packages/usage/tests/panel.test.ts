import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { createPanel, filterGroups, formatPlan, type PanelEntry, renderEntry, renderTabs } from "../src/panel.ts";
import type { Snapshot } from "../src/usage.ts";

const theme: Pick<Theme, "fg" | "bold" | "style"> = {
  fg: (color, text) => `<${color}>${text}`,
  bold: (text) => text,
  style: (text, { fg }) => `<${JSON.stringify(fg)}>${text}`,
};

test("names plans in title case", () => {
  const names = {
    plus: "Plus",
    max_5x: "Max 5x",
    INTERMEDIATE: "Intermediate",
    SuperGrok: "SuperGrok",
    "SuperGrok Heavy": "SuperGrok Heavy",
    individual_pro: "Individual Pro",
    "Pro subscription": "Pro",
  };
  for (const [plan, name] of Object.entries(names)) {
    assert.equal(formatPlan(plan), name);
  }
});

test("draws bars in the provider color and switches to the warning colors near the limit", () => {
  const display: NonNullable<PanelEntry["display"]> = {
    barColor: "accent",
    barWidth: 10,
    colors: { normal: "dim", warning: { at: 80, color: "warning" }, critical: { at: 90, color: "error" } },
  };
  const entry: PanelEntry = {
    name: "Claude",
    providerId: "claude-code",
    display,
    snapshot: {
      fetchedAt: 0,
      balances: [],
      windows: [
        { id: "fiveHour", label: "5-hour limit", usedPercent: 50 },
        { id: "weekly", label: "Weekly limit", usedPercent: 85 },
        { id: "fable", label: "Weekly limit (Fable)", usedPercent: 95 },
      ],
    },
  };
  const bars = renderEntry(entry, theme, 80).filter((line) => line.includes("% used"));
  assert.deepEqual(
    bars.map((line) => line.match(/^<(\w+)>/u)?.[1]),
    ["accent", "warning", "error"],
  );
  // Half of a bar of width 10 is five characters.
  assert.equal(bars[0]?.match(/█+/u)?.[0]?.length, 5);
  const plain = renderEntry({ ...entry, display: { ...display, colors: false } }, theme, 80);
  assert.ok(plain.filter((line) => line.includes("% used")).every((line) => line.startsWith("<accent>")));
});

test("keeps the quota groups that match a name fragment and windows without a group", () => {
  const snapshot: Snapshot = {
    fetchedAt: 0,
    balances: [],
    windows: [
      { label: "5-hour limit", usedPercent: 10, group: "Gemini Models" },
      { label: "5-hour limit", usedPercent: 20, group: "Claude and GPT models" },
      { label: "Credits", usedPercent: 30 },
    ],
  };
  const groups = (fragments: string[] | undefined) =>
    filterGroups(snapshot, fragments).windows.map((window) => window.group);
  assert.deepEqual(groups(["GEMINI"]), ["Gemini Models", undefined]);
  assert.deepEqual(groups(["gemini", "claude"]), ["Gemini Models", "Claude and GPT models", undefined]);
  assert.equal(filterGroups(snapshot, []), snapshot);
  assert.equal(filterGroups(snapshot, undefined), snapshot);
});

test("styles shortcuts like Pi's compact startup hints and splits them on narrow panels", () => {
  const entries = [
    { name: "Codex", providerId: "openai-codex" },
    { name: "Claude", providerId: "claude-code" },
  ];
  const panel = (count: number) =>
    createPanel(
      count,
      0,
      () => entries.slice(0, count),
      () => {},
      theme,
      { matches: () => false },
      () => {},
    );
  const hints = ["<dim>tab/←→<muted> switch provider", "<dim>r<muted> refresh", "<dim>escape<muted> close"];
  assert.equal(panel(1).render(72).at(-1), hints.slice(1).join("<muted> · "));
  assert.equal(panel(2).render(120).at(-1), hints.join("<muted> · "));
  assert.deepEqual(panel(2).render(40).slice(-3), hints);
});

test("renderTabs labels duplicate provider names with their providerId", () => {
  const entries: PanelEntry[] = [
    { name: "Codex", providerId: "openai-codex" },
    { name: "Codex", providerId: "openai-codex-2" },
    { name: "Claude", providerId: "claude-code" },
  ];
  const bar = renderTabs(entries, 1, theme, 120);
  assert.match(bar, /Codex \(openai-codex\)/);
  assert.match(bar, /\[Codex \(openai-codex-2\)\]/);
  assert.match(bar, / Claude /);
  assert.doesNotMatch(bar, /Claude \(claude-code\)/);
});

test("renders detail rows, unlimited-only snapshots without bars, and stale refresh errors", () => {
  const ultraLines = renderEntry(
    {
      name: "Google AI Ultra",
      providerId: "google-ai-ultra",
      snapshot: {
        fetchedAt: Date.UTC(2026, 11, 12, 12, 0, 0),
        windows: [{ id: "monthly", label: "Monthly quota", usedPercent: 14.5 }],
        balances: [],
        details: [
          { label: "Usage share (gemini-4-hydrogen)", value: "62.5%" },
          { label: "Usage share (gemini-4-neon)", value: "37.5%" },
        ],
      },
      error: "Rate-limited (HTTP 429)",
    },
    theme,
    80,
  );
  assert.ok(ultraLines.some((line) => line.includes("15% used")));
  assert.ok(ultraLines.includes("Usage share (gemini-4-hydrogen): 62.5%"));
  assert.ok(ultraLines.includes("Usage share (gemini-4-neon): 37.5%"));
  assert.ok(ultraLines.some((line) => line.includes("<warning>Refresh failed: Rate-limited (HTTP 429)")));

  // While a refresh is actively running, show refreshing instead of the old error line.
  const refreshingLines = renderEntry(
    {
      name: "Google AI Ultra",
      providerId: "google-ai-ultra",
      loading: true,
      error: "Rate-limited (HTTP 429)",
      snapshot: {
        fetchedAt: Date.UTC(2026, 11, 12, 12, 0, 0),
        windows: [{ id: "monthly", label: "Monthly quota", usedPercent: 14.5 }],
        balances: [],
      },
    },
    theme,
    80,
  );
  assert.ok(refreshingLines.some((line) => line.includes("refreshing…")));
  assert.ok(!refreshingLines.some((line) => line.includes("Refresh failed:")));

  // Unlimited Copilot plans render their detail line with no progress bar or 0% fallback.
  const unlimitedLines = renderEntry(
    {
      name: "GitHub Copilot",
      providerId: "github-copilot",
      snapshot: {
        fetchedAt: Date.UTC(2026, 11, 12, 12, 0, 0),
        plan: "enterprise",
        windows: [],
        balances: [],
        details: [{ label: "Quota", value: "Unlimited" }],
      },
    },
    theme,
    80,
  );
  assert.ok(unlimitedLines.includes("Quota: Unlimited"));
  assert.ok(!unlimitedLines.some((line) => line.includes("% used")));
});

test("draws a time-pacing tick on bars with a known window duration and resetAt", (t) => {
  const now = Date.UTC(2026, 11, 20, 12, 0, 0);
  t.mock.method(Date, "now", () => now);
  const hour = 3_600_000;
  const display: NonNullable<PanelEntry["display"]> = { barColor: "accent", barWidth: 10, colors: false };
  const entry: PanelEntry = {
    name: "Command Code",
    providerId: "command-code",
    display,
    snapshot: {
      fetchedAt: now,
      balances: [],
      windows: [
        // 50% elapsed (2.5h left of 5h), 20% used -> tick inside unfilled region
        { id: "fiveHour", label: "5-hour limit", usedPercent: 20, resetAt: now + 2.5 * hour },
        // 25% elapsed (25% of custom 40h duration), 80% used -> tick inside filled region
        { id: "monthly", label: "Monthly limit", usedPercent: 80, resetAt: now + 30 * hour, durationMs: 40 * hour },
        // Already expired -> no tick
        { id: "weekly", label: "Weekly limit", usedPercent: 50, resetAt: now - 1_000 },
      ],
    },
  };
  const bars = renderEntry(entry, theme, 80).filter((line) => line.includes("% used"));
  const stripTags = (s: string) => s.replace(/<[^>]+>/gu, "");
  assert.equal(stripTags(bars[0] ?? ""), "██░░░┃░░░░  20% used");
  assert.equal(stripTags(bars[1] ?? ""), "██┃█████░░  80% used");
  assert.equal(stripTags(bars[2] ?? ""), "█████░░░░░  50% used");
  assert.ok(bars[0]?.includes("<text>┃"));
});
