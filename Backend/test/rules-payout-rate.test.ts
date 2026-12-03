import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateFor, matchRate, hrN, rateValue, payoutAmount } from '../src/erp/rules-biz/payout-rate.ts';

const LIST: unknown[][] = [
  ['Curtain', 'Plain Curtain', '52X104', 'Company Contractor', 32, 'NA'],
  ['Home and Kitchen', 'Apron', 'Free', 'External Contractor', 45, 11],
  ['', 'Napkin', 'Free', 'Company Contractor', 12, 'NA'],
];

test('golden 1: exact match', () => {
  assert.equal(rateFor(LIST, 'Curtain', 'Plain Curtain', '52X104', 'Company Contractor'), 32);
  assert.equal(matchRate(LIST, 'Curtain', 'Plain Curtain', '52X104', 'Company Contractor').step, 1);
});

test('golden 2: article type ignored', () => {
  const m = matchRate(LIST, 'Nonsense', 'Plain Curtain', '52X104', 'Company Contractor');
  assert.equal(m.rate, 32);
  assert.equal(m.step, 2);
});

test('golden 3: article and size ignored', () => {
  const m = matchRate(LIST, 'X', 'Napkin', 'AnySize', 'Company Contractor');
  assert.equal(m.rate, 12);
  assert.equal(m.step, 3);
});

test('golden 4: employment type is never dropped', () => {
  assert.equal(rateFor(LIST, 'Curtain', 'Plain Curtain', '52X104', 'External Contractor'), 0);
});

test('golden 5: nothing found gives 0', () => {
  const m = matchRate(LIST, 'X', 'Y', 'Z', 'Company Contractor');
  assert.deepEqual(m, { rate: 0, step: 0, index: -1 });
});

test('golden 6: case and spaces ignored', () => {
  assert.equal(rateFor(LIST, ' home and kitchen ', 'APRON', 'free', 'external contractor'), 45);
});

test('golden 7: payout line amounts', () => {
  const r = rateFor(LIST, 'Curtain', 'Plain Curtain', '52X104', 'Company Contractor');
  assert.equal(payoutAmount(150, r), 4800);
  assert.equal(payoutAmount(150 + 37, r), 5984);
});

test('rate values: text numbers, non-numbers, no rounding', () => {
  const L: unknown[][] = [
    ['A', 'S1', 'M', 'CC', '32.5'],
    ['A', 'S2', 'M', 'CC', 'NA'],
    ['A', 'S3', 'M', 'CC', ''],
    ['A', 'S4', 'M', 'CC', 'abc'],
    ['A', 'S5', 'M', 'CC', 0.333],
    ['A', 'S6', 'M', 'CC'],
  ];
  assert.equal(rateFor(L, 'A', 'S1', 'M', 'CC'), 32.5);
  assert.equal(rateFor(L, 'A', 'S2', 'M', 'CC'), 0);
  assert.equal(rateFor(L, 'A', 'S3', 'M', 'CC'), 0);
  assert.equal(rateFor(L, 'A', 'S4', 'M', 'CC'), 0);
  assert.equal(rateFor(L, 'A', 'S5', 'M', 'CC'), 0.333);
  assert.equal(rateFor(L, 'A', 'S6', 'M', 'CC'), 0);
  assert.equal(rateValue('12abc'), 12); // same as parseFloat
});

test('earlier row wins at the same step', () => {
  const L: unknown[][] = [
    ['A', 'S', 'M', 'CC', 10],
    ['A', 'S', 'M', 'CC', 20],
  ];
  assert.deepEqual(matchRate(L, 'A', 'S', 'M', 'CC'), { rate: 10, step: 1, index: 0 });
});

test('step 1 beats an earlier step-2 row', () => {
  const L: unknown[][] = [
    ['B', 'S', 'M', 'CC', 10],
    ['A', 'S', 'M', 'CC', 20],
  ];
  assert.equal(rateFor(L, 'A', 'S', 'M', 'CC'), 20);
});

test('step 3 takes the first row for subtype + employment, whatever its size', () => {
  const L: unknown[][] = [
    ['A', 'S', 'L', 'CC', 7],
    ['A', 'S', 'XL', 'CC', 9],
  ];
  assert.deepEqual(matchRate(L, 'A', 'S', 'M', 'CC'), { rate: 7, step: 3, index: 0 });
});

test('null / undefined inputs normalise to empty', () => {
  assert.equal(hrN(null), '');
  assert.equal(hrN(undefined), '');
  assert.equal(hrN('  Ab '), 'ab');
  const L: unknown[][] = [[null, 'S', undefined, 'CC', 5]];
  assert.equal(rateFor(L, '', 'S', '', 'CC'), 5);
  assert.equal(rateFor(L, undefined, 's', null, ' cc '), 5);
});

test('bad input handled safely', () => {
  assert.equal(rateFor(null, 'A', 'S', 'M', 'CC'), 0);
  assert.equal(rateFor(undefined, 'A', 'S', 'M', 'CC'), 0);
  assert.equal(rateFor('nope', 'A', 'S', 'M', 'CC'), 0);
  assert.equal(rateFor({}, 'A', 'S', 'M', 'CC'), 0);
  assert.equal(rateFor([null, 5, 'x', { a: 1 }, ['A', 'S', 'M', 'CC', 3]], 'A', 'S', 'M', 'CC'), 3);
  // rows with no subtype were dropped on load, so a blank subtype job never matches them
  assert.equal(rateFor([['A', '', 'M', 'CC', 9], []], 'A', '', 'M', 'CC'), 0);
  assert.equal(payoutAmount('x', 32), 0);
  assert.equal(payoutAmount(10, null), 0);
});
