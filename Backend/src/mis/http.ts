/* The outside world, through the backend's ONE http client (lib/http.ts): retries on rate limits (429) and server
 * hiccups (5xx, network), honours Retry-After, names the service in the error, and gives up a stuck call after
 * CALL_TIMEOUT_MS. The MIS code had its own copy of this file while it lived in Sellora-Backend; this points at the
 * backend's instead, so no MIS call site had to change when it moved.
 *
 * downloadSignal is the one difference a MIS job needs. A finished Amazon report (ads.ts, spapi.ts) is a pre-signed
 * download that can run to tens of megabytes, and the 20-second call timeout would cut it off part-read — which looks
 * like a network error, so the run would retry it and pull the whole thing again. Those two call sites pass this
 * longer limit instead. Everything else keeps the ordinary one. */

export { HttpError, call, callJson, CALL_TIMEOUT_MS } from '../lib/http.ts';

/** How long a report download may take. Generous: it is a straight read from S3, not a call that holds Amazon up. */
export const DOWNLOAD_TIMEOUT_MS = 120_000;

/** A fresh timeout for one download. Call it per request: an AbortSignal cannot be used twice. */
export const downloadSignal = (): AbortSignal => AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
