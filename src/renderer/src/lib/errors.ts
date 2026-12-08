// Electron wraps every error thrown by a main-process handler in this prefix.
const REMOTE_PREFIX = /^Error invoking remote method '[^']+': (Error: )?/

export const errorMessage = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).replace(REMOTE_PREFIX, '')
