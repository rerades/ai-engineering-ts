/** Una línea JSON por evento en stdout, el equivalente a structlog con JSONRenderer de la versión Python. */
export function log(level: "info" | "warning" | "error", event: string, fields: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...fields })}\n`);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
