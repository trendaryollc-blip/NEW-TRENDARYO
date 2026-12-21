const { initFirebase } = require('../_lib/firebase');
const { handleCors } = require('../_lib/cors');
const { requireAdmin } = require('../_lib/auth');
const { applyRateLimit } = require('../_lib/security');
const { FieldValue } = require('firebase-admin/firestore');

const STATUSES = ['new', 'handled'];
const MAX_REPLY_LENGTH = 5000;

function escapeText(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (!applyRateLimit(req, res, 60)) return res.status(429).json({ error: { message: 'Too many requests' } });

  if (req.method !== 'PUT') {
    return res.status(405).json({ error: { message: 'Method not allowed' } });
  }

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const id = String(req.query.id || '').trim();
    if (!id || id.length > 128) {
      return res.status(400).json({ error: { message: 'Missing message id' } });
    }

    const body = req.body || {};
    const hasReply = body.reply != null;
    const reply = hasReply ? String(body.reply).trim() : '';
    const status = String(body.status || '').trim();

    if (hasReply && !reply) {
      return res.status(400).json({ error: { message: 'Reply cannot be empty' } });
    }
    if (reply.length > MAX_REPLY_LENGTH) {
      return res.status(400).json({ error: { message: 'Reply is too long' } });
    }
    if (!hasReply && !STATUSES.includes(status)) {
      return res.status(400).json({ error: { message: 'Status must be new or handled' } });
    }

    const { db } = initFirebase();
    const ref = db.collection('contact_messages').doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      return res.status(404).json({ error: { message: 'Message not found' } });
    }

    const now = new Date().toISOString();
    const by = adminUser.email || adminUser.uid;
    const update = { updatedAt: now };

    if (hasReply) {
      /* Replies are kept on the message so the inbox has a history and the
         customer's thread is never lost when the drawer closes. Text is
         stored escaped like the inbound message body. */
      update.replies = FieldValue.arrayUnion({
        text: escapeText(reply),
        by,
        at: now,
      });
      update.status = 'handled';
      update.handledBy = by;
    } else {
      update.status = status;
      update.handledBy = status === 'handled' ? by : null;
    }

    await ref.update(update);

    /* Actually deliver the reply when the customer left an email. Mail is
       best-effort like everywhere else: a failed send never undoes the
       recorded reply. */
    let email = null;
    if (hasReply && snap.data().email) {
      try {
        const { send } = require('../_lib/mail');
        email = await send({
          to: String(snap.data().email).trim(),
          subject: 'Re: your Trendaryo message (' + (snap.data().topic || 'support') + ')',
          text: reply + '\n\n--\nTrendaryo Support',
          html: '<p>' + escapeText(reply).replace(/\n/g, '<br>') + '</p><p>--<br>Trendaryo Support</p>',
        });
      } catch (mailError) {
        console.error('Contact reply email failed:', mailError.message);
        email = { ok: false };
      }
    }

    const fresh = await ref.get();
    return res.status(200).json({ data: { id, ...fresh.data() }, email });
  } catch (error) {
    console.error('Contact update error:', error);
    res.status(500).json({ error: { message: 'Internal server error' } });
  }
};
