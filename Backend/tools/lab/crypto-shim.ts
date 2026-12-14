/* In a browser there is no node:crypto. The door only uses randomBytes(3).toString('hex') for an error reference. */
export function randomBytes(n: number) {
  const a = new Uint8Array(n); crypto.getRandomValues(a);
  return { toString: (_enc?: string) => Array.from(a, b => b.toString(16).padStart(2, '0')).join('') };
}
