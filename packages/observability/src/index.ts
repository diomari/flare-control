export type LogLevel = "debug" | "info" | "warn" | "error";

export function log(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  console[level === "debug" ? "log" : level](JSON.stringify({
    level,
    message,
    time: new Date().toISOString(),
    ...fields
  }));
}

export async function measure<T>(name: string, fields: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    const result = await fn();
    log("info", `${name}.ok`, { ...fields, latencyMs: Date.now() - start });
    return result;
  } catch (error) {
    log("error", `${name}.error`, {
      ...fields,
      latencyMs: Date.now() - start,
      error: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
}
