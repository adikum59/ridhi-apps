/* Wait for an outside call, but never for ever. The call itself cannot be cancelled from here (the caller's own
 * AbortSignal does that, where it has one); what this guarantees is that the JOB stops waiting and says which call it was. */

export function withTimeout<T>(work: () => Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([Promise.resolve().then(work), limit]).finally(() => clearTimeout(timer));
}
