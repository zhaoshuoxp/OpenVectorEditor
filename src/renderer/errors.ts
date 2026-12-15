/**
 * The message of a failed desktop call as the user should read it. Electron prefixes errors
 * from the main process with "Error invoking remote method '<channel>': Error: ".
 */
export function describeError(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || !error.message) return fallback;
  return error.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "") || fallback;
}
