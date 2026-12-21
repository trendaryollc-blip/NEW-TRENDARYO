/**
 * TRENDARYO Configuration
 * API routes are served as Vercel serverless functions at /api/*
 *
 * The Stripe publishable key is fetched from the server (/api/config/public),
 * which reads STRIPE_PUBLISHABLE_KEY from the Vercel environment. The key
 * below is only a local/dev fallback - it is NOT used once the env key is set.
 *
 * Publishable keys are public by design and safe to expose to browsers;
 * the SECRET key (sk_...) must never leave the server.
 */

window.TrendaryoConfig = {
  api: {
    baseURL: '/api',
  },
  stripe: {
    publishableKey: window.__STRIPE_KEY__ || '',
    mode: window.__STRIPE_KEY__ ? 'live' : 'pending',
  },
  _ready: false,
};

(function () {
  function apply(data) {
    try {
      if (data && data.stripePublishableKey) {
        window.TrendaryoConfig.stripe.publishableKey = data.stripePublishableKey;
        window.TrendaryoConfig.stripe.mode = data.stripeMode || 'live';
      }
      if (data && data.currency) window.TrendaryoConfig.currency = data.currency;
      if (data && typeof data.announcement === 'string') window.TrendaryoConfig.announcement = data.announcement;
      window.TrendaryoConfig._ready = true;
      window.dispatchEvent(new CustomEvent('trendaryo:config', { detail: window.TrendaryoConfig }));
    } catch (e) { /* keep sync fallback */ window.TrendaryoConfig._ready = true; }
  }

  if (window.__STRIPE_KEY__) { apply({ stripePublishableKey: window.__STRIPE_KEY__ }); return; }

  fetch('/api/config/public')
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (body) { apply(body && body.data); })
    .catch(function (error) {
      console.warn('[config] /api/config/public failed. Stripe key will be unavailable:', error && error.message);
      window.TrendaryoConfig._ready = true;
    });
})();