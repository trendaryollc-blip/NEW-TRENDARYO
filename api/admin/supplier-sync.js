const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { canTransition } = require('../_lib/order-state');
const { beat } = require('../_lib/health');
const { FieldValue } = require('firebase-admin/firestore');
const supplierOrders = require('../_lib/supplier-orders');
const cj = require('../_lib/cj');

/* Pull tracking for supplier orders, plus any single-account CJ order that
   predates the supplier_orders records. CJ allows 1 request/second. */
async function syncTracking(db) {
  const modern = await supplierOrders.syncSupplierOrders(db);

  const snap = await db.collection('orders').where('fulfillment', '==', 'cj').get();
  let updated = modern.updated;
  let checked = modern.checked;
  const results = modern.results.slice();
  let lastCall = 0;

  for (const doc of snap.docs) {
    const o = { id: doc.id, ...doc.data() };
    if (!o.cjOrderId || o.supplierOrderIds) continue; // handled above
    if (o.status === 'delivered' || o.status === 'cancelled') continue;
    const wait = 1100 - (Date.now() - lastCall);
    if (lastCall && wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();
    checked++;
    try {
      const detail = await cj.getOrderDetail(db, o.cjOrderId);
      const trackNumber = detail && (detail.trackNumber || (detail.tracking && detail.tracking.trackNumber));
      const logisticName = detail && (detail.logisticName || (detail.tracking && detail.tracking.logisticName));
      const patch = { fulfillmentStatus: (detail && detail.orderStatus) || o.fulfillmentStatus, updatedAt: new Date().toISOString() };
      let changed = false;
      if (trackNumber && trackNumber !== o.trackingNumber) {
        changed = true;
        patch.trackingNumber = trackNumber;
        patch.trackingCarrier = logisticName || o.trackingCarrier || '';
        if (canTransition(o.status || 'pending', 'shipped', 'system')) {
          patch.status = 'shipped';
          patch.statusHistory = FieldValue.arrayUnion({
            status: 'shipped',
            timestamp: new Date().toISOString(),
            note: 'Supplier sync: tracking received',
            actor: 'system',
          });
          patch.supplierShippedAt = new Date().toISOString();
        }
      }
      await doc.ref.set(patch, { merge: true });
      if (changed) updated++;
      results.push({ orderId: o.id, trackNumber: trackNumber || null, status: patch.fulfillmentStatus, changed });
    } catch (e) {
      results.push({ orderId: o.id, error: e.message });
    }
  }

  return { updated, checked, results };
}

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 10)) return res.status(429).json({ error: { message: 'Too many requests' } });
  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;
    if (req.method !== 'POST') return res.status(405).json({ error: { message: 'Method not allowed' } });
    const { db } = initFirebase();
    res.status(200).json({ data: await syncTracking(db) });
  } catch (error) {
    console.error('Sync error:', error);
    res.status(500).json({ error: { message: error.message } });
  }
};

module.exports.syncTracking = syncTracking;
