/** The runtime registers its lazy chat-host installer so mail arriving before the first chat can reach it. */

let ensureInstalled: (() => Promise<void>) | null = null
const rerunAttempts = new Set<string>()

export function setStructuredMailHostEnsure(ensure: (() => Promise<void>) | null): void {
  ensureInstalled = ensure
}

/** No installer or a refused install proves nothing: callers keep parking the mail. */
export function ensureStructuredMailHost(): Promise<void> {
  return ensureInstalled?.() ?? Promise.resolve()
}

/** An unverifiable mailbox may only lack its host: install once, then rerun its lane once. */
export function ensureStructuredHostThen(handle: string, rerun: () => void): void {
  if (!ensureInstalled || rerunAttempts.has(handle)) {
    return
  }
  rerunAttempts.add(handle)
  void ensureInstalled()
    .catch(() => undefined)
    .then(() => {
      rerunAttempts.delete(handle)
      rerun()
    })
}
