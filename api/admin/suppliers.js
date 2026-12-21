const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { log: auditLog } = require('../_lib/audit');
const suppliers = require('../_lib/suppliers');

/**
 * Supplier registry.
 *   GET  /api/admin/suppliers -> list with product/order counts
 *   POST /api/admin/suppliers -> create a supplier (credentials optional)
 */
module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 30)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;
    const { db } = initFirebase();

    if (req.method === 'GET') {
      await suppliers.ensureLegacySupplier(db);
      const list = await suppliers.listSuppliers(db);

      /* Counts make the registry useful: how many products each supplier
         owns and how much order traffic is waiting on them. */
      const [productsSnap, ordersSnap] = await Promise.all([
        db.collection('products').limit(2000).get(),
        db.collection('supplier_orders').limit(2000).get(),
      ]);
      const productCount = {};
      productsSnap.docs.forEach((doc) => {
        const p = doc.data();
        const key = String(p.supplierId || p.supplier || '').trim();
        if (key) productCount[key] = (productCount[key] || 0) + 1;
      });
      const orderCount = {};
      const pendingCount = {};
      ordersSnap.docs.forEach((doc) => {
        const o = doc.data();
        const key = String(o.supplierId || '').trim();
        if (!key) return;
        orderCount[key] = (orderCount[key] || 0) + 1;
        if (['pending', 'submitted'].indexOf(o.status) >= 0) pendingCount[key] = (pendingCount[key] || 0) + 1;
      });

      const data = list.map((s) => Object.assign(suppliers.publicView(s), {
        stats: {
          products: productCount[s.id] || 0,
          orders: orderCount[s.id] || 0,
          pending: pendingCount[s.id] || 0,
        },
      }));
      data.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
      return res.status(200).json({ data, meta: { total: data.length, active: data.filter((s) => s.status === 'active').length } });
    }

    if (req.method === 'POST') {
      const input = suppliers.normalizeInput(req.body || {}, false);
      if (!input.name) return res.status(400).json({ error: { message: 'Supplier name is required' } });
      input.createdAt = new Date().toISOString();
      input.updatedAt = input.createdAt;
      input.createdBy = adminUser.email || adminUser.uid || null;
      const ref = await db.collection(suppliers.COLLECTION).add(input);
      if (input.isDefault) await suppliers.clearOtherDefaults(db, ref.id);
      auditLog(db, {
        actorUid: adminUser.uid || null,
        actorEmail: adminUser.email || null,
        action: 'supplier.create',
        targetType: 'supplier',
        targetId: ref.id,
        after: { name: input.name, type: input.type, status: input.status },
      });
      const doc = await ref.get();
      return res.status(201).json({ data: suppliers.publicView({ id: ref.id, ...doc.data() }) });
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Suppliers error:', error);
    res.status(500).json({ error: { message: 'Internal server error' } });
  }
};
