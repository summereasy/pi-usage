/** A window that a provider can report and the status entry can select by `id`. */
export interface WindowSpec {
  /** Stable ID for the `windows` setting, for example `fiveHour` or `fable`. */
  id: string;
  /** Text shown in `/usage`, for example "Weekly limit (Fable)". */
  label: string;
  /** Text for the `{label}` placeholder of the status entry, for example "5h". */
  short: string;
  /** Whether the status entry shows the window when the configuration selects no windows. */
  status?: boolean;
}

/** Windows that several providers share. */
export const commonWindows = {
  fiveHour: { id: "fiveHour", label: "5-hour limit", short: "5h" },
  daily: { id: "daily", label: "Daily limit", short: "D" },
  weekly: { id: "weekly", label: "Weekly limit", short: "W" },
  monthly: { id: "monthly", label: "Monthly limit", short: "M" },
} as const satisfies Record<string, WindowSpec>;

/**
 * Marks a profile entry as shown in the status entry by default.
 * @param spec The profile entry.
 * @returns A copy with `status` set.
 */
export function showInStatus(spec: WindowSpec): WindowSpec {
  return { ...spec, status: true };
}

/** The used share of one quota window, normalized from a provider response. */
export interface UsageWindow {
  /** The profile entry of the window. Windows without an ID appear only in `/usage`. */
  id?: string;
  /** Text shown in `/usage`. */
  label: string;
  usedPercent: number;
  /** Unix timestamp in milliseconds. */
  resetAt?: number;
  /** Length of the quota window in milliseconds, when known (e.g. billing period length). */
  durationMs?: number;
  /** Heading that `/usage` puts above windows that share a quota pool, for example a model group. */
  group?: string;
}

/** An account balance or spending amount. */
export interface Balance {
  label: string;
  amount: number;
  /** ISO 4217 code such as "USD", or a unit such as "credits". */
  currency: string;
}

/** A read-only status or breakdown line shown only in `/usage`. */
export interface Detail {
  label: string;
  value: string;
}

/** The usage of one provider at one time. */
export interface Snapshot {
  fetchedAt: number;
  windows: UsageWindow[];
  balances: Balance[];
  /** Extra read-only lines shown only in `/usage`, such as unlimited status or model usage shares. */
  details?: Detail[];
  /** Subscription or plan name, if the provider reports it. */
  plan?: string;
}

/**
 * Creates a window for a profile entry.
 * @param spec The profile entry, which supplies the ID and label.
 * @param usedPercent Used share of the window.
 * @param resetAt Reset time in Unix milliseconds, if known.
 * @param options A group heading, and whether the window can appear in the status entry (default true). Windows that
 *   cannot appear in the status entry, such as the quota of a model group other than the active one, have no ID.
 * @returns The window.
 */
export function createWindow(
  spec: WindowSpec,
  usedPercent: number,
  resetAt?: number,
  options: { group?: string; status?: boolean; durationMs?: number } = {},
): UsageWindow {
  return {
    ...(options.status === false ? {} : { id: spec.id }),
    label: spec.label,
    usedPercent,
    ...(resetAt === undefined ? {} : { resetAt }),
    ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs }),
    ...(options.group === undefined ? {} : { group: options.group }),
  };
}

/**
 * Creates a snapshot from the windows, balances and details that a provider reported.
 * @param windows Parsed quota windows.
 * @param balances Parsed account balances.
 * @param plan Subscription name, if known.
 * @param details Extra read-only lines shown only in `/usage`.
 * @returns The snapshot, or undefined when it holds no windows, balances or details.
 */
export function createSnapshot(
  windows: UsageWindow[],
  balances: Balance[] = [],
  plan?: string,
  details?: Detail[],
): Snapshot | undefined {
  const hasDetails = Boolean(details?.length);
  if (!windows.length && !balances.length && !hasDetails) {
    return undefined;
  }
  return {
    fetchedAt: Date.now(),
    windows,
    balances,
    ...(hasDetails ? { details } : {}),
    plan,
  };
}

/**
 * Reads an object from untrusted JSON.
 *
 * @param value The parsed value to inspect.
 * @returns The object, or undefined for arrays, null and primitives.
 */
export function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * Reads a finite number from an untrusted field.
 *
 * @param value The value to inspect.
 * @returns The number if finite, otherwise undefined.
 */
export function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Reads a finite number from an untrusted field that can also hold a numeric string.
 * @param value The value to inspect.
 * @returns The number if finite, otherwise undefined.
 */
export function readCount(value: unknown): number | undefined {
  return readNumber(typeof value === "string" && value.trim() !== "" ? Number(value) : value);
}

/**
 * Reads a non-empty string from an untrusted field.
 * @param value The value to inspect.
 * @returns The string, or undefined if it is empty or not a string.
 */
export function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Parses an ISO 8601 timestamp.
 * @param value The value to inspect.
 * @returns Unix milliseconds, or undefined for missing, invalid or zero (Unix epoch) dates.
 */
export function parseDate(value: unknown): number | undefined {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) && time > 0 ? time : undefined;
}

/**
 * Reads a Unix time that may be in seconds or milliseconds.
 * @param value A number of seconds or milliseconds since 1970.
 * @returns The time in milliseconds, or undefined if the value is not a positive number.
 */
export function readEpoch(value: unknown): number | undefined {
  const time = readNumber(value);
  if (!time || time < 0) {
    return undefined;
  }
  // Times below 1e11 are seconds: in milliseconds they would lie in 1973.
  return time < 1e11 ? time * 1000 : time;
}

/**
 * Limits a percentage to the range 0 to 100.
 * @param value The percentage.
 * @returns The clamped percentage.
 */
export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/**
 * Selects the common window for a window length.
 * @param seconds Length of the quota window.
 * @returns The matching common window, or undefined for other lengths.
 */
export function findWindow(seconds: number): WindowSpec | undefined {
  if (Math.abs(seconds - 5 * 3_600) <= 600) {
    return commonWindows.fiveHour;
  }
  if (Math.abs(seconds - 86_400) <= 3_600) {
    return commonWindows.daily;
  }
  if (Math.abs(seconds - 7 * 86_400) <= 3_600) {
    return commonWindows.weekly;
  }
  if (seconds >= 28 * 86_400 && seconds <= 31 * 86_400) {
    return commonWindows.monthly;
  }
  return undefined;
}
