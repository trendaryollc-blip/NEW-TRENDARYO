const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const supplierOrders = require('../_lib/supplier-orders');

/**
 * Forward an order to its supplier(s).
 *   POST /api/admin/supplier-fulfill { orderId }
 *
 * The routing/splitting/claiming lives in api/_lib/supplier-orders.js so the
 * automation sweep and this endpoint share one implementation.
 */
async function fulfillOrder(db, orderId, actor, opts) {
  return supplierOrders.routeAndSubmit(db, orderId, actor, opts);
}

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 20)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;
    if (req.method !== 'POST') return res.status(405).json({ error: { message: 'Method not allowed' } });

    const { db } = initFirebase();
    const { orderId } = req.body || {};
    if (!orderId) return res.status(400).json({ error: { message: 'orderId required' } });

    const out = await fulfillOrder(db, orderId, adminUser);
    res.status(200).json({ data: out });
  } catch (error) {
    console.error('Fulfill error:', error);
    res.status(400).json({ error: { message: error.message } });
  }
};

module.exports.fulfillOrder = fulfillOrder;
