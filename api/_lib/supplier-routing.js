'use strict';

/**
 * MULTI-SUPPLIER ROUTING
 * ---------------------------------------------------------------------------
 * Decides which supplier should receive each line of an order and how an
 * order splits when its items belong to different suppliers.
 *
 * Pure functions only - no Firestore, no fetch - so the decision table is
 * covered by node:test and the same code runs in the admin preview.
 *
 * Precedence per line (highest first):
 *   1. the product is explicitly assigned to the supplier (productIds)
 *   2. product.supplierId points at the supplier
 *   3. the supplier lists the product's category
 *   4. the supplier is flagged as the store default
 * Ties are broken by `priority` (lower number wins), then by score.
 * A supplier that is paused/disconnected, over its order-value limits or
 * outside the destination country is never chosen.
 */

function str(v) { return String(v == null ? '' : v).trim(); }
function lower(v) { return str(v).toLowerCase(); }
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* Normalise a Firestore supplier doc (or a partial object) for routing. */
function supplierView(doc) {
  if (!doc) return null;
  const type = lower(doc.type) === 'cj' ? 'cj' : 'manual';
  return {
    id: str(doc.id),
    name: str(doc.name) || str(doc.id),
    type,
    status: lower(doc.status || 'active'),
    priority: Number.isFinite(Number(doc.priority)) ? Number(doc.priority) : 100,
    categories: Array.from(new Set(Array.isArray(doc.categories) ? doc.categories.map(lower).filter(Boolean) : [])),
    productIds: Array.from(new Set(Array.isArray(doc.productIds) ? doc.productIds.map(str).filter(Boolean) : [])),
    countries: Array.from(new Set(Array.isArray(doc.countries) ? doc.countries.map(lower).filter(Boolean) : [])),
    minOrderValue: numOrNull(doc.minOrderValue),
    maxOrderValue: numOrNull(doc.maxOrderValue),
    leadTimeDays: numOrNull(doc.leadTimeDays),
    markup: numOrNull(doc.markup) != null ? numOrNull(doc.markup) : 2,
    autoFulfill: doc.autoFulfill !== false,
    isDefault: !!doc.isDefault,
    contactEmail: str(doc.contactEmail),
  };
}

/* Empty country list = ships everywhere. Orders store the ISO code from
   checkout, so compare codes exactly (and tolerate a prefix, e.g. "usa"). */
function servesCountry(supplier, country) {
  if (!supplier || !Array.isArray(supplier.countries) || !supplier.countries.length) return true;
  const c = lower(country);
  if (!c) return false;
  for (let i = 0; i < supplier.countries.length; i++) {
    const entry = supplier.countries[i];
    if (entry === c || c.indexOf(entry) === 0 || entry.indexOf(c) === 0) return true;
  }
  return false;
}

/* Score one supplier for one product. -1 = not eligible. */
function scoreSupplier(supplier, product, order) {
  const p = product || {};
  const o = order || {};
  if (!supplier || supplier.status !== 'active') return -1;
  if (!servesCountry(supplier, (o.shippingAddress || {}).country || o.country)) return -1;

  const total = Number(o.total) || 0;
  if (supplier.maxOrderValue != null && total > supplier.maxOrderValue) return -1;
  if (supplier.minOrderValue != null && total < supplier.minOrderValue) return -1;

  let score = 0;
  let matched = false;
  if (supplier.productIds.indexOf(str(p.id)) >= 0) { score += 1000; matched = true; }
  if (p.supplierId && str(p.supplierId) === supplier.id) { score += 500; matched = true; }
  if (supplier.categories.indexOf(lower(p.category)) >= 0) { score += 200; matched = true; }
  if (supplier.isDefault) { score += 50; matched = true; }
  /* A supplier with no product, category or default match is not a
     candidate - otherwise the priority bonus would route everything to
     whoever happens to be first. */
  if (!matched) return -1;
  /* Lower priority number = more preferred, used to break ties. */
  score += Math.max(0, 100 - Math.min(100, supplier.priority));
  return score;
}

/* Best supplier for a single product, or null. */
function chooseSupplier(product, suppliers, order) {
  let best = null;
  let bestScore = -1;
  const list = suppliers || [];
  for (let i = 0; i < list.length; i++) {
    const score = scoreSupplier(list[i], product, order);
    if (score < 0) continue;
    if (score > bestScore || (score === bestScore && best && list[i].priority < best.priority)) {
      best = list[i];
      bestScore = score;
    }
  }
  return best;
}

/**
 * Split an order across suppliers.
 * @param {object} order   { items, total, shippingAddress }
 * @param {object} productsById  { [productId]: product }
 * @param {Array} suppliers normalized supplier views
 * @returns {{ groups: Array<{supplier, items}>, unrouted: Array }}
 */
function routeOrder(order, productsById, suppliers) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  const bySupplier = new Map();
  const unrouted = [];
  const products = productsById || {};

  for (let i = 0; i < items.length; i++) {
    const item = items[i] || {};
    const pid = str(item.productId || item.id);
    const product = products[pid] || { id: pid, category: item.category, supplierId: item.supplierId };
    const supplier = chooseSupplier(product, suppliers, order);
    if (!supplier) {
      unrouted.push(item);
      continue;
    }
    if (!bySupplier.has(supplier.id)) bySupplier.set(supplier.id, { supplier, items: [] });
    bySupplier.get(supplier.id).items.push(item);
  }

  const groups = Array.from(bySupplier.values());
  groups.sort((a, b) => a.supplier.priority - b.supplier.priority || a.supplier.name.localeCompare(b.supplier.name));
  return { groups, unrouted };
}

module.exports = {
  supplierView,
  servesCountry,
  scoreSupplier,
  chooseSupplier,
  routeOrder,
};
