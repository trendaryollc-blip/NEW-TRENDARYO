'use strict';
const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  /* requireAdmin already sends 401/403 - a second json() here double-sent
     the response. */
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  if (req.method !== 'GET') return res.status(405).json({ error: { message: 'Method not allowed' } });

  try {
    const { db } = initFirebase();
    const { limit, action, actor, cursor } = req.query;
    const lim = Math.max(1, Math.min(parseInt(limit || '50', 10) || 50, 200));
    let q = db.collection('adminLogs').orderBy('createdAt', 'desc');
    if (action) q = q.where('action', '==', action);
    if (actor) q = q.where('actorUid', '==', actor);
    /* Keyset pagination: the cursor is the last document of the previous
       page. It used to be parsed and then ignored, so older entries were
       unreachable from the admin. */
    if (cursor) {
      const anchor = await db.collection('adminLogs').doc(String(cursor)).get();
      if (anchor.exists) q = q.startAfter(anchor);
    }
    const snap = await q.limit(lim).get();
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.size === lim ? snap.docs[snap.size - 1].id : null;
    return res.status(200).json({ data: items, pagination: { limit: lim, nextCursor } });
  } catch (e) {
    return res.status(500).json({ error: { message: e.message } });
  }
};
