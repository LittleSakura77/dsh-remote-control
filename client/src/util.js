/** Small shared helpers for the dsh-remote-lan host half. */

/** Compact one error for logs without leaking internals. */
export function errorText(err) {
  if (err === undefined || err === null) return 'unknown error'
  if (typeof err.message === 'string' && err.message.length > 0) return err.message
  return String(err)
}
