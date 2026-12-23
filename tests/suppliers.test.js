'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const suppliers = require('../api/_lib/suppliers');

test('publicView: never leaks credentials, apiKey or token', () => {
  const view = suppliers.publicView({
    id: 's1', name: 'CJ Main', type: 'cj', status: 'active',
    credentials: { apiKey: 'secret-key', accessToken: 'secret-token', email: 'a@b.c' },
    categories: ['Audio'], priority: 10,
  });
  const text = JSON.stringify(view);
  assert.ok(!('credentials' in view));
  assert.ok(text.indexOf('secret-key') < 0);
  assert.ok(text.indexOf('secret-token') < 0);
  assert.strictEqual(view.configured, true);
  assert.strictEqual(view.name, 'CJ Main');
  assert.deepStrictEqual(view.categories, ['Audio']);
});

test('publicView: defaults for an empty supplier', () => {
  const view = suppliers.publicView({ id: 'x' });
  assert.strictEqual(view.type, 'manual');
  assert.strictEqual(view.status, 'active');
  assert.strictEqual(view.markup, 2);
  assert.strictEqual(view.priority, 100);
  assert.strictEqual(view.autoFulfill, true);
  assert.strictEqual(view.configured, false);
});

test('normalizeInput: validates and clamps fields', () => {
  const out = suppliers.normalizeInput({
    name: '  Supplier  ', type: 'CJ', status: 'nonsense', priority: '5000',
    markup: '0.2', categories: [' Audio ', 'audio', 'Cam'], countries: ['us', 'US', 'ca'],
    minOrderValue: 'abc', maxOrderValue: '100', autoFulfill: 'false', isDefault: 1,
  }, false);
  assert.strictEqual(out.name, 'Supplier');
  assert.strictEqual(out.type, 'cj');
  assert.strictEqual(out.status, 'active');
  assert.strictEqual(out.priority, 999);
  assert.strictEqual(out.markup, 1);
  assert.deepStrictEqual(out.categories, ['audio', 'cam']);
  assert.deepStrictEqual(out.countries, ['US', 'CA']);
  assert.strictEqual(out.minOrderValue, null);
  assert.strictEqual(out.maxOrderValue, 100);
  assert.strictEqual(out.autoFulfill, false);
  assert.strictEqual(out.isDefault, true);
});

test('normalizeInput: a new API key clears the cached token', () => {
  const out = suppliers.normalizeInput({ apiKey: 'k1', email: 'a@b.c' }, true);
  assert.strictEqual(out.credentials.apiKey, 'k1');
  assert.strictEqual(out.credentials.accessToken, null);
  assert.strictEqual(out.credentials.tokenExpiry, null);
  assert.strictEqual(out.credentials.email, 'a@b.c');
});

test('normalizeInput: partial patches never reset untouched fields', () => {
  const out = suppliers.normalizeInput({ status: 'paused' }, true);
  assert.deepStrictEqual(Object.keys(out), ['status']);
  const masked = suppliers.normalizeInput({ apiKey: '********' }, true);
  assert.strictEqual(masked.credentials, undefined);
});
