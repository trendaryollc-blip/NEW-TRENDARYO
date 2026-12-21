const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { log } = require('../_lib/audit');

/**
 * Admin coupon management. The storefront checkout resolves codes from the
 * `coupons` collection (see api/_lib/pricing.js resolveCoupon), so until now
 * the advertised WELCOME10 code could only be created in the Firebase console.
 *
 *   GET    /api/admin/coupons            list
 *   POST   /api/admin/coupons            create  { code, type, value, ... }
 *   PATCH  /api/admin/coupons            update  { code, ...fields }
 *   DELETE /api/admin/coupons?code=...   remove
 */

const CODE_RE = /^[A-Z0-9_-]{3,32}$/;

function cleanCode(value) {
  return String(value || '').trim().toUpperCase();
}

function cleanFields(body) {
  const b = body || {};
  const out = {};
  if (b.type !== undefined) out.type = b.type === 'fixed' ? 'fixed' : 'percent';
  if (b.value !== undefined) out.value = Math.max(0, Number(b.value) || 0);
  if (b.active !== undefined) out.active = b.active !== false;
  if (b.minSubtotal !== undefined) out.minSubtotal = Math.max(0, Number(b.minSubtotal) || 0);
  if (b.usageLimit !== undefined) {
    const n = parseInt(b.usageLimit, 10);
    out.usageLimit = n > 0 ? n : null;
  }
  if (b.expiresAt !== undefined) out.expiresAt = b.expiresAt ? new Date(b.expiresAt).toISOString() : null;
  if (b.description !== undefined) out.description = String(b.description).slice(0, 200);
  return out;
}

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 60)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const { db } = initFirebase();
    const col = db.collection('coupons');
    const now = new Date().toISOString();

    if (req.method === 'GET') {
      const snap = await col.limit(200).get();
      const data = snap.docs
        .map((d) => ({ code: d.id, ...d.data() }))
        .sort((a, b) => String(a.code).localeCompare(String(b.code)));
      return res.status(200).json({ data });
    }

    const body = req.body || {};
    const code = cleanCode(body.code || req.query.code);

    if (req.method === 'POST') {
      if (!CODE_RE.test(code)) {
        return res.status(400).json({ error: { message: 'Code must be 3-32 letters, numbers, dashes or underscores' } });
      }
      const ref = col.doc(code);
      if ((await ref.get()).exists) {
        return res.status(409).json({ error: { message: 'That promo code already exists' } });
      }
      const fields = cleanFields(body);
      if (!fields.value || fields.value <= 0) {
        return res.status(400).json({ error: { message: 'Discount value must be greater than 0' } });
      }
      const doc = {
        code,
        type: 'percent',
        active: true,
        usedCount: 0,
        ...fields,
        createdAt: now,
        updatedAt: now,
        createdBy: adminUser.email || adminUser.uid || 'admin',
      };
      await ref.set(doc);
      await log(db, {
        actorUid: adminUser.uid,
        actorEmail: adminUser.email || null,
        action: 'coupon.created',
        targetType: 'coupon',
        targetId: code,
        after: { type: doc.type, value: doc.value, active: doc.active },
      });
      return res.status(201).json({ data: doc });
    }

    if (req.method === 'PATCH' || req.method === 'PUT') {
      if (!code) return res.status(400).json({ error: { message: 'code is required' } });
      const ref = col.doc(code);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: { message: 'Coupon not found' } });
      const patch = cleanFields(body);
      patch.updatedAt = now;
      await ref.set(patch, { merge: true });
      await log(db, {
        actorUid: adminUser.uid,
        actorEmail: adminUser.email || null,
        action: 'coupon.updated',
        targetType: 'coupon',
        targetId: code,
        after: patch,
      });
      return res.status(200).json({ data: { code, ...snap.data(), ...patch } });
    }

    if (req.method === 'DELETE') {
      if (!code) return res.status(400).json({ error: { message: 'code is required' } });
      const ref = col.doc(code);
      if (!(await ref.get()).exists) return res.status(404).json({ error: { message: 'Coupon not found' } });
      await ref.delete();
      await log(db, {
        actorUid: adminUser.uid,
        actorEmail: adminUser.email || null,
        action: 'coupon.deleted',
        targetType: 'coupon',
        targetId: code,
      });
      return res.status(200).json({ data: { code, deleted: true } });
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Admin coupons error:', error);
    return res.status(500).json({ error: { message: 'Internal server error' } });
  }
};
