/* FBA inventory age: fetching and unpacking the report DOCUMENT (the file Amazon's report API points to).
 *
 * The file is on Amazon's file store, not behind a rate-limited API, so it is a plain download (lib/reports.ts does the same); the three
 * API calls around it (getReport, getReportDocument, createReport) go through the gateway. Differences from InventoryAge.gs, all on purpose:
 *   - only an https address is fetched; the download has a time limit (60 s) and a size limit (40 MB as sent), counted while it streams;
 *   - a file declared GZIP that really is gzip is unpacked up to 100 MB; one that fails to unpack is REFUSED. The .gs swallowed that
 *     failure and parsed the compressed bytes as text. A file declared GZIP that is NOT gzip (no magic bytes) is plain text, as the .gs
 *     assumed ("may already be plain");
 *   - the text is refused over 30 million characters, and when it is empty: a document with no header line at all is a download that
 *     failed, not an empty warehouse (a header with no data lines is still a valid, empty answer). */

import { gunzipSync } from 'node:zlib';

export const MAX_DOWNLOAD_BYTES = 40_000_000;
export const MAX_UNZIPPED_BYTES = 100_000_000;
export const MAX_REPORT_CHARS = 30_000_000;
export const DOWNLOAD_TIMEOUT_MS = 60_000;

/** The bytes of the file at an address. Throws when it cannot be had. */
export type Download = (url: string) => Promise<Uint8Array>;

export function makeDownloader(o: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {}): Download {
  const timeoutMs = o.timeoutMs ?? DOWNLOAD_TIMEOUT_MS, maxBytes = o.maxBytes ?? MAX_DOWNLOAD_BYTES;
  return async (url: string) => {
    let u: URL;
    try { u = new URL(url); } catch { throw new Error('the report address is not a web address'); }
    if (u.protocol !== 'https:') throw new Error('the report address is not https; refusing to fetch it');
    const f = o.fetch || globalThis.fetch;
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeoutMs);
    try {
      const res = await f(u, { signal: stop.signal });
      if (!res.ok) { await res.body?.cancel().catch(() => undefined); throw new Error(`downloading the report: HTTP ${res.status}`); }
      const len = Number(res.headers.get('content-length'));
      if (len > maxBytes) { await res.body?.cancel().catch(() => undefined); throw new Error(`the report file is ${len} bytes, over the limit of ${maxBytes}`); }
      if (!res.body) {
        const b = new Uint8Array(await res.arrayBuffer());
        if (b.byteLength > maxBytes) throw new Error(`the report file is over the limit of ${maxBytes} bytes`);
        return b;
      }
      const reader = res.body.getReader(), parts: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new Error(`the report file is over the limit of ${maxBytes} bytes`); }
        parts.push(value);
      }
      return Buffer.concat(parts);
    } catch (e) {
      // the address is a signed link: never repeat it in an error. A time-out says so in words.
      if (stop.signal.aborted) throw new Error(`downloading the report took longer than ${Math.round(timeoutMs / 1000)} s`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface DocLimits { maxDownloadBytes?: number; maxUnzippedBytes?: number; maxChars?: number }

/** The file's bytes -> the report text, or a refusal in words. */
export function reportText(bytes: Uint8Array, compression: unknown, lim: DocLimits = {}): string {
  const maxDown = lim.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES, maxUnz = lim.maxUnzippedBytes ?? MAX_UNZIPPED_BYTES, maxChars = lim.maxChars ?? MAX_REPORT_CHARS;
  if (!(bytes instanceof Uint8Array)) throw new Error('the report file was not bytes');
  if (bytes.byteLength > maxDown) throw new Error(`the report file is ${bytes.byteLength} bytes, over the limit of ${maxDown}`);
  let buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (compression === 'GZIP' && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try { buf = gunzipSync(buf, { maxOutputLength: maxUnz }); }
    catch (e) { throw new Error('the report file could not be unpacked: ' + String((e as Error)?.message || e).slice(0, 150)); }
  }
  const text = buf.toString('utf8');
  if (text.length > maxChars) throw new Error(`the report text is over ${maxChars} characters`);
  if (!text.trim()) throw new Error('the report document was empty');
  return text;
}
