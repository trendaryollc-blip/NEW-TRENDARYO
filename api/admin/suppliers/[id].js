const { initFirebase } = require('../../_lib/firebase');
const { handleCors } = require('../../_lib/cors');
const { requireAdmin } = require('../../_lib/auth');
const { applyRateLimit } = require('../../_lib/security');
const { log: auditLog } = require('../../_lib/audit');
const suppliers = require('../../_lib/suppliers');
const cj = require('../../_lib/cj');

/**
 * Single supplier.
 *   GET    /api/admin/suppliers/:id  -> safe view (never the API key)
 *   PATCH  /api/admin/suppliers/:id  -> edit fields, routing, credentials, status
 *   DELETE /api/admin/suppliers/:id  -> delete when it has no supplier orders
 *   POST   /api/admin/suppliers/:id  -> { action: "test" } connection test
 */
module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 30)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;
    const { db } = initFirebase();
    const id = String(req.query.id || '').trim();
    if (!id) return res.status(400).json({ error: { message: 'Missing supplier id' } });

    const ref = db.collection(suppliers.COLLECTION).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: { message: 'Supplier not found' } });
    const existing = { id: snap.id, ...snap.data() };

    if (req.method === 'GET') {
      return res.status(200).json({ data: suppliers.publicView(existing) });
    }

    if (req.method === 'PATCH' || req.method === 'PUT') {
      const patch = suppliers.normalizeInput(req.body || {}, true);
      if (!Object.keys(patch).length) return res.status(400).json({ error: { message: 'Nothing to update' } });
      if (patch.credentials) {
        patch.credentials = Object.assign({}, existing.credentials || {}, patch.credentials);
      }
      patch.updatedAt = new Date().toISOString();
      await ref.set(patch, { merge: true });
      if (patch.isDefault) await suppliers.clearOtherDefaults(db, id);
      auditLog(db, {
        actorUid: adminUser.uid || null,
        actorEmail: adminUser.email || null,
        action: 'supplier.update',
        targetType: 'supplier',
        targetId: id,
        before: { name: existing.name, status: existing.status },
        after: { keys: Object.keys(patch).filter((k) => k !== 'credentials').concat(patch.credentials ? ['credentials'] : []) },
      });
      const fresh = await ref.get();
      return res.status(200).json({ data: suppliers.publicView({ id: fresh.id, ...fresh.data() }) });
    }

    if (req.method === 'DELETE') {
      const used = await db.collection('supplier_orders').where('supplierId', '==', id).limit(1).get();
      if (!used.empty) {
        return res.status(409).json({ error: { message: 'This supplier has supplier orders - disconnect it instead of deleting' } });
      }
      await ref.delete();
      auditLog(db, {
        actorUid: adminUser.uid || null,
        actorEmail: adminUser.email || null,
        action: 'supplier.delete',
        targetType: 'supplier',
        targetId: id,
        before: { name: existing.name },
      });
      return res.status(200).json({ data: { id, deleted: true } });
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      if (body.action !== 'test') return res.status(400).json({ error: { message: 'Unknown action' } });

      const now = new Date().toISOString();
      try {
        if (existing.type === 'cj') {
          const creds = existing.credentials || {};
          if (!creds.apiKey) throw new Error('Add a CJ API key first');
          /* Acquiring a token is the real test: it proves the key is valid. */
          await cj.getToken(db, existing);
        } else if (!String(existing.contactEmail || '').trim()) {
          throw new Error('Add a contact email for this supplier');
        }
        await ref.set({ lastTestAt: now, lastTestOk: true, lastTestError: '' }, { merge: true });
        return res.status(200).json({ data: { ok: true, message: existing.type === 'cj' ? 'CJ accepted the API key' : 'Contact email on file' } });
      } catch (error) {
        await ref.set({ lastTestAt: now, lastTestOk: false, lastTestError: String(error.message || error) }, { merge: true });
        return res.status(400).json({ error: { message: String(error.message || error) } });
      }
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Supplier detail error:', error);
    res.status(500).json({ error: { message: 'Internal server error' } });
  }
};
