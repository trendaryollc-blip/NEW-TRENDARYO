const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const supplierOrders = require('../_lib/supplier-orders');

/**
 * Supplier order records.
 *   GET   /api/admin/supplier-orders?supplierId=&status=&orderId=&limit=
 *   PATCH /api/admin/supplier-orders
 *         { id, action: "forward" | "mark-shipped" | "cancel" | "retry",
 *           trackingNumber?, carrier? }
 */
module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 30)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;
    const { db } = initFirebase();

    if (req.method === 'GET') {
      let q = db.collection(supplierOrders.COLLECTION).orderBy('createdAt', 'desc');
      if (req.query.supplierId) q = q.where('supplierId', '==', String(req.query.supplierId));
      if (req.query.orderId) q = q.where('orderId', '==', String(req.query.orderId));
      if (req.query.status) q = q.where('status', '==', String(req.query.status));
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
      const snap = await q.limit(limit).get();
      const data = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      return res.status(200).json({ data });
    }

    if (req.method === 'PATCH') {
      const body = req.body || {};
      const id = String(body.id || '').trim();
      if (!id) return res.status(400).json({ error: { message: 'Missing supplier order id' } });
      const action = String(body.action || '').trim();
      let out;
      if (action === 'forward') out = await supplierOrders.forwardManualOrder(db, id, adminUser);
      else if (action === 'mark-shipped') out = await supplierOrders.markShipped(db, id, body, adminUser);
      else if (action === 'cancel') out = await supplierOrders.cancelSupplierOrder(db, id, adminUser);
      else if (action === 'retry') {
        const snap = await db.collection(supplierOrders.COLLECTION).doc(id).get();
        if (!snap.exists) return res.status(404).json({ error: { message: 'Supplier order not found' } });
        out = await supplierOrders.routeAndSubmit(db, snap.data().orderId, adminUser);
      } else {
        return res.status(400).json({ error: { message: 'Unknown action' } });
      }
      return res.status(200).json({ data: out });
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Supplier orders error:', error);
    res.status(400).json({ error: { message: error.message || 'Request failed' } });
  }
};
