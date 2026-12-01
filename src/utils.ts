export function removeUndefined(value: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const key in value) {
    const val = value[key];
    if (val !== undefined && val !== null) {
      result[key] = val;
    }
  }

  return result;
}

/** One short line describing an error, for logs: no stack, no attached objects. */
export function errorText(error: unknown, maxLength = 200): string {
  let text: string;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const message = error.message.split("\n")[0];
    text = typeof code === "string" && !message.includes(code) ? `${code} ${message}` : message;
    text = text || error.name;
  } else {
    text = String(error);
  }

  return text.length > maxLength ? text.slice(0, maxLength) + "..." : text;
}

/** A positive integer setting from the environment, or `defaultValue` when it is unset or invalid. */
export function positiveIntSetting(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`${name} must be a positive integer; using ${defaultValue}`);
    return defaultValue;
  }

  return value;
}
