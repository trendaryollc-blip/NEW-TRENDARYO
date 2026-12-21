const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');

const ACTIONS = ['acknowledge', 'resolve', 'reopen'];

/**
 * Automation alerts.
 *   GET   /api/automations/alerts            -> open alerts
 *   GET   /api/automations/alerts?resolved=1 -> open + resolved history
 *   PATCH /api/automations/alerts            -> { id, action: acknowledge|resolve|reopen }
 */
module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 30)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const { db } = initFirebase();

    if (req.method === 'GET') {
      const snap = await db.collection('automation_alerts').orderBy('lastAlertedAt', 'desc').limit(200).get();
      let rows = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      if (String(req.query.resolved || '') !== '1') rows = rows.filter((a) => !a.resolved);
      return res.status(200).json({ data: rows });
    }

    if (req.method === 'PATCH') {
      const body = req.body || {};
      const id = String(body.id || '').trim();
      const action = String(body.action || 'resolve').trim();
      if (!id || id.length > 200) return res.status(400).json({ error: { message: 'Missing alert id' } });
      if (!ACTIONS.includes(action)) return res.status(400).json({ error: { message: 'Unknown action' } });

      const ref = db.collection('automation_alerts').doc(id);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: { message: 'Alert not found' } });

      const now = new Date().toISOString();
      const by = adminUser.email || adminUser.uid || 'admin';
      const patch = { updatedAt: now };
      if (action === 'acknowledge') {
        patch.acknowledged = true;
        patch.acknowledgedAt = now;
        patch.acknowledgedBy = by;
      } else if (action === 'resolve') {
        patch.resolved = true;
        patch.resolvedAt = now;
        patch.resolvedBy = by;
      } else {
        patch.resolved = false;
        patch.acknowledged = false;
        patch.resolvedAt = null;
        patch.resolvedBy = null;
      }
      await ref.set(patch, { merge: true });
      const fresh = await ref.get();
      return res.status(200).json({ data: { id, ...fresh.data() } });
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Automation alerts error:', error);
    res.status(500).json({ error: { message: 'Internal server error' } });
  }
};
