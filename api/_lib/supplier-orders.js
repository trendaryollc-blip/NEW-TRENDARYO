'use strict';

/**
 * SUPPLIER ORDERS
 * ---------------------------------------------------------------------------
 * Routes an order's lines to suppliers and records one `supplier_orders` doc
 * per supplier/order pair (deterministic id, so nothing is ever submitted
 * twice). CJ suppliers are placed automatically through the CJ API; manual
 * suppliers get a pending record that the admin forwards by email from the
 * dashboard.
 *
 * Aggregate fields written back to the order: supplierIds, supplierOrderIds,
 * supplierRoutingAt, and (when CJ accepted) cjOrderId + fulfillment.
 */

const { FieldValue } = require('firebase-admin/firestore');
const routing = require('./supplier-routing');
const suppliersLib = require('./suppliers');
const cj = require('./cj');
const { canTransition } = require('./order-state');

const COLLECTION = 'supplier_orders';
const OPEN_STATUSES = ['pending', 'submitted'];
const DONE_STATUSES = ['submitted', 'shipped', 'delivered'];

function nowIso() { return new Date().toISOString(); }
function docId(supplierId, orderId) { return String(supplierId) + '__' + String(orderId); }

async function loadProducts(db, order) {
  const ids = [];
  (order.items || []).forEach((it) => {
    const id = String(it.productId || it.id || '');
    if (id && ids.indexOf(id) < 0) ids.push(id);
  });
  const out = {};
  for (let i = 0; i < ids.length; i++) {
    const snap = await db.collection('products').doc(ids[i]).get();
    if (snap.exists) out[ids[i]] = { id: snap.id, ...snap.data() };
  }
  return out;
}

/* Which supplier gets which line for this order. */
async function planOrder(db, order) {
  const [list, products] = await Promise.all([suppliersLib.listSuppliers(db), loadProducts(db, order)]);
  const views = list.map((s) => routing.supplierView(s));
  const plan = routing.routeOrder(order, products, views);
  plan.byId = {};
  list.forEach((s) => { plan.byId[s.id] = s; });
  plan.products = products;
  return plan;
}

async function hasAutoFulfillSuppliers(db) {
  const list = await suppliersLib.listSuppliers(db);
  return list.some((s) => s.status === 'active' && s.autoFulfill !== false);
}

/* Claim a supplier-order doc so two callers never submit the same order. */
async function claim(db, ref, seed) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const d = snap.data();
      if (DONE_STATUSES.indexOf(d.status) >= 0 || d.status === 'cancelled') return { state: 'done', data: d };
      if (d.submitting && Date.now() - new Date(d.submittingAt || 0).getTime() < 10 * 60000) return { state: 'busy', data: d };
    }
    const patch = Object.assign({}, seed, { submitting: true, submittingAt: nowIso(), updatedAt: nowIso() });
    if (!snap.exists) patch.createdAt = nowIso();
    tx.set(ref, patch, { merge: true });
    return { state: 'claimed' };
  });
}

async function submitGroup(db, order, group, products, supplierDoc, opts) {
  const id = docId(group.supplier.id, order.id);
  const ref = db.collection(COLLECTION).doc(id);
  const items = group.items.map((it) => {
    const pid = String(it.productId || it.id || '');
    const product = products[pid] || {};
    return {
      productId: pid,
      name: it.name || product.name || '',
      quantity: Number(it.quantity || it.qty) || 1,
      price: Number(it.price) || 0,
      vid: it.vid || it.variantId || product.supplierVid || null,
    };
  });

  const seed = {
    supplierId: group.supplier.id,
    supplierName: group.supplier.name,
    supplierType: group.supplier.type,
    orderId: order.id,
    orderNumber: order.orderNumber || order.id,
    customerEmail: ((order.shippingAddress || {}).email) || order.email || '',
    shippingAddress: order.shippingAddress || null,
    items,
    status: 'pending',
    externalOrderId: null,
  };

  const claimed = await claim(db, ref, seed);
  if (claimed.state !== 'claimed') {
    return { supplierId: group.supplier.id, supplierOrderId: id, skipped: true, status: claimed.data.status };
  }

  const release = (patch) => ref.set(Object.assign({ submitting: false, submittingAt: null, updatedAt: nowIso() }, patch || {}), { merge: true });

  /* Manual supplier: record it and let the admin forward it (email button). */
  if (group.supplier.type !== 'cj') {
    await release();
    return { supplierId: group.supplier.id, supplierOrderId: id, status: 'pending', manual: true };
  }
  if (opts.submit === false) {
    await release();
    return { supplierId: group.supplier.id, supplierOrderId: id, status: 'pending', deferred: true };
  }

  const lineItems = items.filter((it) => it.vid).map((it) => ({ vid: it.vid, quantity: it.quantity }));
  if (!lineItems.length) {
    const message = 'No supplier variant ids on this order - the products have no CJ vid';
    await release({ status: 'failed', error: message });
    throw new Error(message);
  }

  try {
    const result = await cj.createOrder(db, order, lineItems, supplierDoc);
    const externalOrderId = String((result && (result.orderId || result.id)) || '');
    await release({ status: 'submitted', externalOrderId, submittedAt: nowIso(), error: null });
    return { supplierId: group.supplier.id, supplierOrderId: id, status: 'submitted', externalOrderId };
  } catch (err) {
    await release({ status: 'failed', error: String(err.message || err) });
    throw err;
  }
}

/**
 * Route + submit an order. opts.submit=false records the routing only
 * (used for unpaid orders); the automation sweep submits later.
 */
async function routeAndSubmit(db, orderId, actor, opts) {
  opts = opts || {};
  const ref = db.collection('orders').doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Order not found');
  const order = { id: snap.id, ...snap.data() };

  if (order.riskLevel === 'review' || order.riskLevel === 'disputed') {
    return { skipped: true, reason: 'order held for review: ' + order.riskLevel };
  }
  if (order.autoFulfillOptOut === true) {
    return { skipped: true, reason: order.attentionReason || 'fulfilment held' };
  }

  const plan = await planOrder(db, order);
  if (!plan.groups.length) {
    throw new Error('No supplier matched ' + plan.unrouted.length + ' item(s) - assign a supplier to the products or set a default supplier');
  }

  const results = [];
  for (let i = 0; i < plan.groups.length; i++) {
    const group = plan.groups[i];
    const supplierDoc = plan.byId[group.supplier.id];
    try {
      results.push(await submitGroup(db, order, group, plan.products, supplierDoc, {
        submit: opts.submit !== false && group.supplier.autoFulfill !== false,
      }));
    } catch (err) {
      results.push({ supplierId: group.supplier.id, error: String(err.message || err) });
    }
  }

  const submitted = results.filter((r) => r.status === 'submitted');
  const pending = results.filter((r) => r.status === 'pending');
  const failed = results.filter((r) => r.error || r.status === 'failed');

  /* Nothing went through at all: surface the first real error instead of
     marking the order "routed" and never trying again. The failed
     supplier_orders records stay for a manual retry. */
  if (failed.length && !submitted.length && !pending.length) {
    throw new Error(failed[0].error || 'Supplier submission failed');
  }

  const patch = {
    supplierIds: plan.groups.map((g) => g.supplier.id),
    supplierOrderIds: results.map((r) => r.supplierOrderId).filter(Boolean),
    supplierRoutingAt: nowIso(),
    updatedAt: nowIso(),
  };
  if (plan.unrouted.length) {
    patch.unroutedSupplierItems = plan.unrouted.length;
    patch.needsAttention = true;
    patch.attentionReason = plan.unrouted.length + ' item(s) have no supplier';
  }
  if (submitted.length) {
    patch.fulfillment = 'cj';
    patch.cjOrderId = submitted[0].externalOrderId || '';
    if (canTransition(order.status || 'pending', 'processing', 'system')) patch.status = 'processing';
  }
  await ref.set(patch, { merge: true });

  return {
    skipped: false,
    supplierIds: patch.supplierIds,
    cjOrderId: submitted.length ? submitted[0].externalOrderId : null,
    results,
    submitted: submitted.length,
    pending: pending.length,
    failed: failed.length,
    unrouted: plan.unrouted.length,
  };
}

/* Pull CJ tracking for submitted supplier orders and mirror it to the
   parent order. CJ allows 1 request/second, so calls are spaced. */
async function syncSupplierOrders(db) {
  const snap = await db.collection(COLLECTION).where('status', '==', 'submitted').limit(50).get();
  let checked = 0;
  let updated = 0;
  let lastCall = 0;
  const results = [];

  for (const doc of snap.docs) {
    const so = { id: doc.id, ...doc.data() };
    const supplier = await suppliersLib.getSupplier(db, so.supplierId);
    if (!supplier || supplier.type !== 'cj' || !so.externalOrderId) continue;

    const wait = 1100 - (Date.now() - lastCall);
    if (lastCall && wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    checked++;

    try {
      const detail = await cj.getOrderDetail(db, so.externalOrderId, supplier);
      const trackNumber = detail && (detail.trackNumber || (detail.tracking && detail.tracking.trackNumber));
      const logisticName = detail && (detail.logisticName || (detail.tracking && detail.tracking.logisticName));
      const patch = { lastSyncedAt: nowIso(), updatedAt: nowIso() };
      if (trackNumber && trackNumber !== so.trackingNumber) {
        patch.trackingNumber = trackNumber;
        patch.trackingCarrier = logisticName || '';
        patch.status = 'shipped';
        updated++;

        const orderRef = db.collection('orders').doc(so.orderId);
        const orderSnap = await orderRef.get();
        if (orderSnap.exists) {
          const order = orderSnap.data();
          const op = { trackingNumber: trackNumber, trackingCarrier: patch.trackingCarrier, updatedAt: nowIso() };
          if (canTransition(order.status || 'pending', 'shipped', 'system')) {
            op.status = 'shipped';
            op.statusHistory = FieldValue.arrayUnion({
              status: 'shipped',
              timestamp: nowIso(),
              note: 'Supplier sync: tracking received',
              actor: 'system',
            });
            op.supplierShippedAt = nowIso();
          }
          await orderRef.set(op, { merge: true });
        }
      }
      await doc.ref.set(patch, { merge: true });
      results.push({ id: so.id, orderId: so.orderId, trackNumber: trackNumber || null });
    } catch (err) {
      results.push({ id: so.id, orderId: so.orderId, error: String(err.message || err) });
    }
  }
  return { checked, updated, results };
}

/* Admin actions from the supplier-orders screen. */
async function forwardManualOrder(db, id, actor) {
  const ref = db.collection(COLLECTION).doc(String(id));
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Supplier order not found');
  const so = snap.data();
  if (so.status !== 'pending') throw new Error('Only pending supplier orders can be forwarded');
  const supplier = await suppliersLib.getSupplier(db, so.supplierId);
  if (!supplier) throw new Error('Supplier not found');
  const to = String(supplier.contactEmail || '').trim();
  if (!to) throw new Error('Add a contact email to the supplier first');

  const lines = (so.items || []).map((it) => '- ' + it.name + ' x' + it.quantity + (it.vid ? ' (vid ' + it.vid + ')' : '')).join('\n');
  const { send } = require('./mail');
  const sent = await send({
    to,
    subject: 'New order ' + (so.orderNumber || so.orderId) + ' from Trendaryo',
    text: 'Hello ' + (supplier.name || '') + ',\n\nPlease fulfil this order:\n\n' + lines +
      '\n\nShip to:\n' + JSON.stringify(so.shippingAddress || {}, null, 2) +
      '\n\nReply with the tracking number when it ships.\n\nTrendaryo',
  });
  /* send() is best-effort and returns ok:false when no provider is set -
     never mark the order forwarded if nothing left the building. */
  if (!sent || sent.ok === false) throw new Error('The email could not be sent - check the mail provider settings');
  await ref.set({ status: 'submitted', forwardedAt: nowIso(), forwardedBy: (actor && (actor.email || actor.uid)) || 'admin', updatedAt: nowIso() }, { merge: true });
  return { id, status: 'submitted' };
}

async function markShipped(db, id, body, actor) {
  const ref = db.collection(COLLECTION).doc(String(id));
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Supplier order not found');
  const trackingNumber = String((body && body.trackingNumber) || '').trim();
  if (!trackingNumber) throw new Error('Tracking number is required');
  const patch = {
    trackingNumber,
    trackingCarrier: String((body && body.carrier) || '').trim(),
    status: 'shipped',
    shippedAt: nowIso(),
    shippedBy: (actor && (actor.email || actor.uid)) || 'admin',
    updatedAt: nowIso(),
  };
  await ref.set(patch, { merge: true });

  const so = snap.data();
  const orderRef = db.collection('orders').doc(so.orderId);
  const orderSnap = await orderRef.get();
  if (orderSnap.exists) {
    const order = orderSnap.data();
    const op = { trackingNumber, trackingCarrier: patch.trackingCarrier, updatedAt: nowIso() };
    if (canTransition(order.status || 'pending', 'shipped', 'system')) {
      op.status = 'shipped';
      op.statusHistory = FieldValue.arrayUnion({ status: 'shipped', timestamp: nowIso(), note: 'Supplier tracking entered by admin', actor: 'admin' });
    }
    await orderRef.set(op, { merge: true });
  }
  return { id, status: 'shipped', trackingNumber };
}

async function cancelSupplierOrder(db, id, actor) {
  const ref = db.collection(COLLECTION).doc(String(id));
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Supplier order not found');
  const so = snap.data();
  if (so.status === 'shipped' || so.status === 'delivered') throw new Error('Already shipped - cancel it with the supplier directly');
  await ref.set({ status: 'cancelled', cancelledAt: nowIso(), cancelledBy: (actor && (actor.email || actor.uid)) || 'admin', updatedAt: nowIso() }, { merge: true });
  return { id, status: 'cancelled' };
}

module.exports = {
  COLLECTION,
  OPEN_STATUSES,
  docId,
  planOrder,
  hasAutoFulfillSuppliers,
  routeAndSubmit,
  syncSupplierOrders,
  forwardManualOrder,
  markShipped,
  cancelSupplierOrder,
};
