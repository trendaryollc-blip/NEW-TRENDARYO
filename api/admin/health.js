const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { readAll, statusOf, checkFirestoreQuota } = require('../_lib/health');

/* Ops health detail for the admin System panel. Read-only. */
module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 30)) return res.status(429).json({ error: { message: 'Too many requests' } });
  if (req.method !== 'GET') return res.status(405).json({ error: { message: 'Method not allowed' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const { db } = initFirebase();
    /* Crons run once a day (vercel.json), so a 90-minute staleness window
       marked every probe stale for most of the day and the panel cried wolf. */
    const staleMinutes = 26 * 60;
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;

    const probes = (await readAll(db)).map((p) => ({
      key: p.key || p.id,
      lastRunAt: p.lastRunAt || null,
      lastStatus: p.lastStatus || null,
      detail: p.detail || null,
      durationMs: p.durationMs || null,
      okStreak: p.okStreak || 0,
      failStreak: p.failStreak || 0,
      state: statusOf(p, staleMinutes),
    }));

    let openAlerts = 0;
    let failedWebhooks = 0;
    let attentionOrders = 0;
    let api5xx = 0;
    let cjFailures = 0;
    let quota = { orders: 0, limit: 50000, usage: 0, status: 'unknown' };
    /* Each source settles on its own: one missing index used to reject the
       Promise.all and leave every count at zero (a false all-clear). */
    const readCount = async (fn) => {
      try { return await fn(); } catch (e) { console.error('[admin/health:count]', e.message); return null; }
    };
    const [a, w, o, ae, cj, q] = await Promise.all([
      readCount(() => db.collection('automation_alerts').where('resolved', '==', false).limit(100).get()),
      readCount(() => db.collection('stripe_events').where('status', '==', 'failed').limit(100).get()),
      readCount(() => db.collection('orders').where('needsAttention', '==', true).limit(100).get()),
      readCount(() => db.collection('api_errors').where('statusCode', '>=', 500).where('at', '>=', new Date(dayAgo).toISOString()).limit(100).get()),
      readCount(() => db.collection('cj_failures').where('at', '>=', new Date(dayAgo).toISOString()).limit(100).get()),
      readCount(() => checkFirestoreQuota(db)),
    ]);
    if (a) openAlerts = a.size;
    if (w) {
      failedWebhooks = w.docs.filter((d) => {
        const at = d.data().receivedAt ? new Date(d.data().receivedAt).getTime() : 0;
        return !at || at >= dayAgo;
      }).length;
    }
    if (o) attentionOrders = o.size;
    if (ae) api5xx = ae.size;
    if (cj) cjFailures = cj.size;
    if (q) quota = q;

    const overall = probes.some((p) => p.state === 'error' || p.state === 'missing')
      ? 'error'
      : probes.some((p) => p.state === 'stale') || openAlerts || attentionOrders
        ? 'degraded'
        : 'ok';

    return res.status(200).json({
      data: {
        overall,
        staleMinutes,
        probes,
        counts: { openAlerts, failedWebhooks, attentionOrders, api5xx, cjFailures },
        quota,
        checkedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error('Admin health error:', error);
    return res.status(500).json({ error: { message: error.message } });
  }
};
