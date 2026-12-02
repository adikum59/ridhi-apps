/* WHY DO SERVER AND STORED LIST DIFFER? READ ONLY. Works the list out twice (lineHold off, then on) and groups every changed
 * line by which fields differ, with who wrote the stored line (w: 'h' save hook, 'c' 15-minute check, 'r' rebuild).
 *   node --env-file=.env tools/alerts-why.ts */
import { pgFromEnv } from '../src/lib/pg.ts';
import { loadPage } from '../src/erp/page-code.ts';
import { SOURCES, buildEntries, diffEntries } from '../src/erp/order-alerts.ts';
import { RegistersCache } from '../src/erp/registers-cache.ts';

const FIELDS = ['no', 'sku', 'ch', 'what', 'qty', 'pr', 'fs', 'due', 'dh', 'st', 'tab', 'id'];
const db = pgFromEnv(k => process.env[k] || '');
if (!db) { console.log('DATABASE_URL is not set'); process.exit(1); }
const page = process.env.ERP_PAGE || new URL('../../Replenish-App/public/index.html', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
console.log('page code from', page);
const cache = new RegistersCache(db, [...SOURCES.map(s => s.path), 'pt_baseDone', 'pt_orderAlerts']);
const failed = await cache.refresh();
if (failed.length) { console.log('lists not read:', failed); process.exit(1); }
const stored = ((cache.data.pt_orderAlerts || {}) as any).l || {};

for (const lineHold of ['0', '1']) {
  const next = buildEntries(loadPage(page, { storage: lineHold === '1' ? { lineHold: '1' } : {} }), { ...cache.data });
  const d = diffEntries(next, stored);
  const groups: Record<string, { n: number; writers: Record<string, number>; ex: unknown[] }> = {};
  for (const k of d.change) {
    const s = stored[k], e: any = next.get(k);
    const f = FIELDS.filter(x => s[x] !== e[x]).join('+');
    const g = groups[f] || (groups[f] = { n: 0, writers: {}, ex: [] });
    g.n++; g.writers[s.w || '?'] = (g.writers[s.w || '?'] || 0) + 1;
    if (g.ex.length < 2) g.ex.push({ k, server: Object.fromEntries(FIELDS.filter(x => s[x] !== e[x]).map(x => [x, e[x]])),
      stored: Object.fromEntries(FIELDS.filter(x => s[x] !== e[x]).map(x => [x, s[x]])), storedAt: new Date(s.at).toISOString() });
  }
  console.log(JSON.stringify({ lineHold, add: d.add.length, change: d.change.length, remove: d.remove.length, byFields: groups }, null, 1));
}
await db.close();
