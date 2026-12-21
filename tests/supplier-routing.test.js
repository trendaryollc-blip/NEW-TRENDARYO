'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const R = require('../api/_lib/supplier-routing');

function sup(over) {
  return R.supplierView(Object.assign({
    id: 's1', name: 'Supplier One', type: 'manual', status: 'active',
    priority: 50, categories: [], productIds: [], countries: [],
    autoFulfill: true,
  }, over));
}

const product = (over) => Object.assign({ id: 'p1', category: 'audio', price: 50 }, over);

test('supplierView: normalises types, lists and numbers', () => {
  const v = R.supplierView({
    id: 'a', name: ' A ', type: 'CJ', status: 'ACTIVE', priority: '7',
    categories: ['Audio', ' audio ', 'Cameras'], productIds: [1, '2'],
    countries: ['US'], markup: '2.5', minOrderValue: '', maxOrderValue: '100',
  });
  assert.strictEqual(v.id, 'a');
  assert.strictEqual(v.type, 'cj');
  assert.strictEqual(v.status, 'active');
  assert.strictEqual(v.priority, 7);
  assert.deepStrictEqual(v.categories, ['audio', 'cameras']);
  assert.deepStrictEqual(v.productIds, ['1', '2']);
  assert.strictEqual(v.markup, 2.5);
  assert.strictEqual(v.minOrderValue, null);
  assert.strictEqual(v.maxOrderValue, 100);
  assert.strictEqual(R.supplierView(null), null);
});

test('chooseSupplier: paused or disconnected suppliers are never picked', () => {
  const paused = sup({ id: 'paused', status: 'paused', productIds: ['p1'] });
  const off = sup({ id: 'off', status: 'disconnected', productIds: ['p1'] });
  const active = sup({ id: 'ok', priority: 99, isDefault: true });
  assert.strictEqual(R.chooseSupplier(product(), [paused, off, active], {}).id, 'ok');
  assert.strictEqual(R.chooseSupplier(product(), [paused, off], {}), null);
});

test('chooseSupplier: explicit product assignment beats category and default', () => {
  const byCategory = sup({ id: 'cat', categories: ['audio'], priority: 1 });
  const byProduct = sup({ id: 'prod', productIds: ['p1'], priority: 90 });
  const def = sup({ id: 'def', isDefault: true, priority: 1 });
  assert.strictEqual(R.chooseSupplier(product(), [byCategory, byProduct, def], {}).id, 'prod');
});

test('chooseSupplier: product.supplierId beats category', () => {
  const assigned = sup({ id: 'assigned', priority: 90 });
  const category = sup({ id: 'cat', categories: ['audio'], priority: 1 });
  assert.strictEqual(R.chooseSupplier(product({ supplierId: 'assigned' }), [category, assigned], {}).id, 'assigned');
});

test('chooseSupplier: lower priority number breaks a category tie', () => {
  const slow = sup({ id: 'slow', categories: ['audio'], priority: 80 });
  const fast = sup({ id: 'fast', categories: ['audio'], priority: 10 });
  assert.strictEqual(R.chooseSupplier(product(), [slow, fast], {}).id, 'fast');
});

test('chooseSupplier: default supplier is the fallback', () => {
  const def = sup({ id: 'def', isDefault: true });
  const other = sup({ id: 'other' });
  assert.strictEqual(R.chooseSupplier(product({ category: 'unknown' }), [other, def], {}).id, 'def');
});

test('chooseSupplier: country restrictions are honoured', () => {
  const usOnly = sup({ id: 'us', countries: ['US'], categories: ['audio'], priority: 1 });
  const everywhere = sup({ id: 'ww', categories: ['audio'], priority: 90 });
  assert.strictEqual(R.chooseSupplier(product(), [usOnly, everywhere], { shippingAddress: { country: 'US' } }).id, 'us');
  assert.strictEqual(R.chooseSupplier(product(), [usOnly, everywhere], { shippingAddress: { country: 'DE' } }).id, 'ww');
  assert.strictEqual(R.chooseSupplier(product(), [usOnly], { shippingAddress: { country: 'DE' } }), null);
});

test('chooseSupplier: order value limits exclude a supplier', () => {
  const small = sup({ id: 'small', maxOrderValue: 100, isDefault: true });
  const big = sup({ id: 'big', minOrderValue: 100, categories: ['audio'] });
  assert.strictEqual(R.chooseSupplier(product(), [small, big], { total: 250 }).id, 'big');
  assert.strictEqual(R.chooseSupplier(product(), [small, big], { total: 20 }).id, 'small');
});

test('routeOrder: splits an order across suppliers and reports unrouted lines', () => {
  const suppliers = [
    sup({ id: 'audio', categories: ['audio'], priority: 10 }),
    sup({ id: 'cam', categories: ['cameras'], priority: 20 }),
  ];
  const products = {
    p1: product({ id: 'p1', category: 'audio' }),
    p2: product({ id: 'p2', category: 'cameras' }),
    p3: product({ id: 'p3', category: 'unknown' }),
  };
  const out = R.routeOrder({
    items: [
      { productId: 'p1', quantity: 1 },
      { productId: 'p2', quantity: 2 },
      { productId: 'p3', quantity: 1 },
    ],
    total: 300,
    shippingAddress: { country: 'US' },
  }, products, suppliers);

  assert.strictEqual(out.groups.length, 2);
  assert.strictEqual(out.groups[0].supplier.id, 'audio');
  assert.strictEqual(out.groups[0].items.length, 1);
  assert.strictEqual(out.groups[1].supplier.id, 'cam');
  assert.strictEqual(out.groups[1].items[0].quantity, 2);
  assert.strictEqual(out.unrouted.length, 1);
});

test('routeOrder: empty order routes to nothing', () => {
  const out = R.routeOrder({}, {}, [sup()]);
  assert.deepStrictEqual(out.groups, []);
  assert.deepStrictEqual(out.unrouted, []);
});
