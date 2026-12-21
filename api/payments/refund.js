const { getStripe } = require('../_lib/stripe');
const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit, sanitizeError } = require('../_lib/security');

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 10)) return res.status(429).json({ error: { message: 'Too many requests' } });

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    if (req.method === 'POST') {
      const { amount, reason } = req.body;
      let { paymentId } = req.body;
      const { orderId } = req.body;

      const { db } = initFirebase();

      /* The orders board only knows the order - resolve its payment here so
         the refund button can actually return the money instead of just
         relabelling the ledger. */
      if (!paymentId && orderId) {
        const ps = await db.collection('payments')
          .where('orderId', '==', String(orderId))
          .where('status', '==', 'succeeded')
          .limit(1)
          .get();
        if (!ps.empty) paymentId = ps.docs[0].id;
      }

      if (!paymentId) {
        return res.status(400).json({ error: { message: 'Payment ID is required' } });
      }

      const paymentDoc = await db.collection('payments').doc(paymentId).get();
      if (!paymentDoc.exists) {
        return res.status(404).json({ error: { message: 'Payment not found' } });
      }

      const paymentData = paymentDoc.data();

      if (paymentData.status !== 'succeeded') {
        return res.status(400).json({ error: { message: 'Payment cannot be refunded' } });
      }

      if (paymentData.orderId) {
        const orderDoc = await db.collection('orders').doc(paymentData.orderId).get();
        if (orderDoc.exists && orderDoc.data().riskLevel === 'disputed') {
          return res.status(400).json({ error: { message: 'Order is under dispute - refunds are blocked' } });
        }
      }

      const stripe = getStripe();
      const refund = await stripe.refunds.create({
        payment_intent: paymentData.paymentIntentId,
        amount: amount ? Math.round(amount * 100) : undefined,
        reason: reason || 'requested_by_customer',
      });

      await db.collection('payments').doc(paymentId).update({
        status: 'refunded',
        refundId: refund.id,
        refundAmount: amount || paymentData.amount,
        refundReason: reason || 'requested_by_customer',
        updatedAt: new Date().toISOString(),
      });

      if (paymentData.orderId) {
        const oRef = db.collection('orders').doc(paymentData.orderId);
        const oSnap = await oRef.get();
        const beforeStatus = oSnap.exists ? (oSnap.data().status || 'pending') : 'pending';
        const { assertTransition } = require('../_lib/order-state');
        let refundStatus = 'refunded';
        try {
          assertTransition(beforeStatus, 'refunded', 'admin');
        } catch (e) {
          refundStatus = beforeStatus;
        }
        await oRef.update({
          paymentStatus: 'refunded',
          status: refundStatus,
          refundAmount: amount || paymentData.amount,
          updatedAt: new Date().toISOString(),
        });
        if (refundStatus === 'refunded' && beforeStatus !== 'refunded' && beforeStatus !== 'cancelled' && oSnap.exists) {
          try {
            const { restockForOrder } = require('../_lib/stock');
            await restockForOrder(db, { id: oSnap.id, ...oSnap.data() }, 'refund', adminUser.uid);
          } catch (restockError) {
            console.error('[refund] restock failed:', restockError.message);
          }
        }
      }

      try {
        const { log } = require('../_lib/audit');
        await log(db, {
          actorUid: adminUser.uid,
          actorEmail: adminUser.email || null,
          action: 'payment.refunded',
          targetType: 'payment',
          targetId: paymentId,
          before: { status: paymentData.status, amount: paymentData.amount },
          after: { status: 'refunded', refundId: refund.id, amount: amount || paymentData.amount, reason: reason || 'requested_by_customer' },
          ip: req.headers['x-forwarded-for'] || null,
          userAgent: req.headers['user-agent'] || null,
        });
      } catch (auditError) {
        console.error('[refund] audit failed:', auditError.message);
      }

      return res.status(200).json({
        data: {
          refundId: refund.id,
          status: refund.status,
          amount: refund.amount / 100,
        },
      });
    }

    return res.status(405).json({ error: { message: 'Method not allowed' } });
  } catch (error) {
    console.error('Refund error:', error);
    res.status(500).json({ error: { message: error.message || 'Refund failed' } });
  }
};
