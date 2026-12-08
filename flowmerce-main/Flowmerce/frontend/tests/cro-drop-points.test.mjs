// Run with: node --test tests/cro-drop-points.test.mjs   (from the frontend folder; no packages needed)
// CRO Drop points (8 Dec 2026): the demo answer has the server's shape (modules/cro/drop_funnel.py), and the screen's
// wording helpers say "fewer" and "more" the right way round.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoRequest, resetDemo } from '../src/demo/index.js';
import { DROP_STATE, DROP_STEPS, SEEN_SOURCES, lostText, ordersVsUsual } from '../src/lib/cro.js';
import { NAV, tabLabel } from '../src/lib/routes.mjs';

const get = (p) => demoRequest('GET', p);
const STEPS = ['viewed_product', 'added_to_cart', 'reached_checkout', 'completed_checkout'];

test('the store funnel has a card per step, each judged against our usual', async () => {
    resetDemo();
    const r = await get('/cro/drop-points?brand=ridhi');
    assert.deepEqual(r.store.steps.map((s) => s.key), STEPS);
    for (const s of r.store.steps) assert.ok(s.state in DROP_STATE, s.state);
    assert.ok(r.periods.usual.to < r.window.from && r.periods.last_year.to < r.periods.usual.from);
    assert.ok(r.store.seen.ads && r.store.seen.search);
});

test('pages come worst first: most orders lost against their usual, pages without a usual last', async () => {
    resetDemo();
    const last = (await get('/cro/drop-points?brand=ridhi')).window.to;
    const r = await get(`/cro/drop-points?brand=ridhi&from=${last.slice(0, 8)}01&to=${last}`);
    const lost = r.pages.map((p) => p.orders_lost).filter((v) => v !== null);
    assert.deepEqual(lost, [...lost].sort((a, b) => b - a));
    const quilts = r.pages[0];
    assert.equal(quilts.path, '/collections/quilts');   // the demo's made-up drop
    assert.equal(quilts.worst, 'added_to_cart');
    assert.ok(quilts.steps.find((s) => s.key === 'added_to_cart').lost > 0);
    assert.ok(r.pages.every((p) => p.visits.count >= r.min_visits));
});

test('one device has no Seen step: impressions are not split by device', async () => {
    resetDemo();
    const r = await get('/cro/drop-points?brand=ridhi&device=mobile');
    assert.equal(r.store.seen, undefined);
    assert.ok(r.pages.every((p) => p.seen === undefined));
    await assert.rejects(get('/cro/drop-points?brand=ridhi&device=phone'));
});

test('Next and Previous move by the page size the server gives', async () => {
    resetDemo();
    const r = await get('/cro/drop-points?brand=ridhi&offset=15');
    assert.equal(r.page_size, 15);
    assert.deepEqual([r.offset, r.pages.length], [15, 0]);
});

test('a source that could not be read is listed for the Updates drawer', async () => {
    resetDemo();
    const r = await get('/cro/drop-points?brand=cpc');
    assert.ok(r.missing.search);
    assert.equal(r.store.seen.search, null);
});

test('the Seen card says Google search covers blog pages only', () => {
    const search = SEEN_SOURCES.find((s) => s.key === 'search');
    assert.match(search.label, /blog pages/i);
    assert.deepEqual(SEEN_SOURCES.map((s) => s.key).sort(), ['ads', 'search']);
});

test('lost visits read the right way round', () => {
    assert.equal(lostText(348, DROP_STEPS.added_to_cart.unit), '348 fewer carts than usual');
    assert.equal(lostText(-1295, 'product views'), '1,295 more product views than usual');
    assert.equal(lostText(0, 'orders'), null);
    assert.equal(lostText(null, 'orders'), null);
    assert.equal(ordersVsUsual(8), '8 fewer');
    assert.equal(ordersVsUsual(-4), '4 more');
    assert.equal(ordersVsUsual(0), 'as usual');
    assert.equal(ordersVsUsual(null), '—');
});

test('Drop points has its own sidebar entry under CRO', () => {
    const cro = NAV.find((e) => e.id === 'cro');
    assert.ok(cro.items.some((i) => i.tab === 'drop-points'));
    assert.equal(tabLabel('/cro', 'drop-points'), 'Drop points');
});
