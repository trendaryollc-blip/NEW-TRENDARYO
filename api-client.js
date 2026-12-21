/**
 * API CLIENT
 * Centralized API communication layer for all frontend requests
 * Uses Firebase Auth ID tokens for server-side verification
 */

class APIClient {
  constructor(baseURL) {
    this.baseURL = baseURL || (window.TrendaryoConfig ? window.TrendaryoConfig.api.baseURL : '/api');
  }

  /**
   * Firebase restores the session asynchronously, so `currentUser` is null for
   * the first few milliseconds after page load. Waiting for the first auth
   * callback means requests carry a token instead of being rejected with 401.
   */
  waitForAuth(timeout = 6000) {
    if (this._authReady) return this._authReady;
    if (typeof firebase === 'undefined' || !firebase.auth) {
      return Promise.resolve();
    }

    let auth;
    try {
      auth = firebase.auth();
    } catch (e) {
      // App not initialised yet - retry on the next request instead of
      // caching a "no session" answer that would never be refreshed.
      return Promise.resolve();
    }
    if (auth.currentUser) {
      this._authReady = Promise.resolve();
      return this._authReady;
    }

    this._authReady = new Promise((resolve) => {
      let settled = false;
      let unsubscribe = null;
      let timer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (typeof unsubscribe === 'function') {
          try { unsubscribe(); } catch (e) { /* ignore */ }
        }
        resolve();
      };
      try {
        unsubscribe = auth.onAuthStateChanged(done, done);
      } catch (e) {
        done();
        return;
      }
      timer = setTimeout(done, timeout);
    });
    return this._authReady;
  }

  async getIdToken(forceRefresh = false) {
    await this.waitForAuth();
    if (typeof firebase !== 'undefined' && firebase.auth) {
      let user = null;
      try {
        user = firebase.auth().currentUser;
      } catch (e) {
        return null;
      }
      if (user) {
        try {
          return await user.getIdToken(forceRefresh);
        } catch (e) {
          return null;
        }
      }
    }
    return null;
  }

  async request(endpoint, options = {}) {
    const url = `${this.baseURL}${endpoint}`;
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    const token = await this.getIdToken(options._retry === true);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const fetchOptions = {
        method: options.method || 'GET',
        headers,
      };

      if (options.body && options.method !== 'GET') {
        fetchOptions.body = JSON.stringify(options.body);
      }

      const response = await fetch(url, fetchOptions);

      if (!response.ok) {
        if (response.status === 401) {
          // A missing or stale token must not log the shopper out: retry once
          // with a freshly minted token before treating this as a dead session.
          if (!options._retry) {
            const freshToken = await this.getIdToken(true);
            if (freshToken && freshToken !== token) {
              return this.request(endpoint, { ...options, _retry: true });
            }
          }

          let stillSignedIn = false;
          try {
            stillSignedIn = !!(typeof firebase !== 'undefined' && firebase.auth &&
              firebase.auth().currentUser);
          } catch (e) {
            stillSignedIn = false;
          }
          if (!stillSignedIn) {
            localStorage.removeItem('user_id');
            localStorage.removeItem('user');
            localStorage.removeItem('auth_token');
            setTimeout(() => {
              /* Admin pages belong to the admin sign-in, never the shopper
                 login: sending an admin there is how the old redirect loop
                 started. Auth pages stay put so their form can be used. */
              const isAdminPage = /\/(admin|admin-login)\.html$/.test(window.location.pathname);
              if (isAdminPage) {
                ['adminToken', 'userRole', 'adminEmail', 'adminLoginTime'].forEach(k => localStorage.removeItem(k));
                if (!/\/admin-login\.html$/.test(window.location.pathname)) window.location.href = '/admin-login.html';
                return;
              }
              var onAuthPage = /\/(login|register|forgot-password|reset-password|email-verify)\.html$/.test(window.location.pathname);
              if (onAuthPage) return;
              var back = window.location.pathname + window.location.search;
              window.location.href = '/login.html?redirect=' + encodeURIComponent(back);
            }, 1500);
          }
        }

        let errorData;
        try {
          errorData = await response.json();
        } catch (e) {
          errorData = { error: { message: `HTTP ${response.status}` } };
        }

        const error = new Error(errorData.error?.message || 'API Error');
        error.response = { status: response.status, data: errorData };
        throw error;
      }

      return await response.json();
    } catch (error) {
      if (error.name === 'TypeError' && error.message.includes('fetch')) {
        console.warn('API unreachable:', endpoint);
      }
      throw error;
    }
  }

  async register(email, password, firstName, lastName) {
    return this.request('/auth/register', {
      method: 'POST',
      body: { email, password, firstName, lastName },
    });
  }

  async logout() {
    return this.request('/auth/logout', { method: 'POST' });
  }

  async forgotPassword(email) {
    return this.request('/auth/forgot-password', {
      method: 'POST',
      body: { email },
    });
  }

  async getProducts(page = 1, limit = 20, params = {}) {
    const query = new URLSearchParams({ page, limit, ...params }).toString();
    return this.request(`/products?${query}`);
  }

  async getProductById(id) {
    return this.request(`/products/${id}`);
  }

  async createProduct(productData) {
    return this.request('/products', { method: 'POST', body: productData });
  }

  async updateProduct(id, productData) {
    return this.request(`/products/${id}`, { method: 'PUT', body: productData });
  }

  async deleteProduct(id) {
    return this.request(`/products/${id}`, { method: 'DELETE' });
  }

  async getCart() {
    return this.request('/cart');
  }

  async addToCart(productId, quantity = 1, productInfo = {}) {
    return this.request('/cart', {
      method: 'POST',
      body: { productId, quantity, ...productInfo },
    });
  }

  async updateCartItem(productId, quantity, productInfo = {}) {
    return this.request('/cart', {
      method: 'PUT',
      body: { productId, quantity, ...productInfo },
    });
  }

  async removeFromCart(productId) {
    return this.request(`/cart?productId=${productId}`, { method: 'DELETE' });
  }

  async clearCart() {
    return this.request('/cart', { method: 'DELETE' });
  }

  async createOrder(orderData) {
    return this.request('/orders', { method: 'POST', body: orderData });
  }

  async getCheckoutQuote(items, couponCode, shippingAddress) {
    return this.request('/checkout/quote', {
      method: 'POST',
      body: { items, couponCode: couponCode || null, shippingAddress: shippingAddress || null },
    });
  }

  async getOrders(limit = 20, cursor = null) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    return this.request(`/orders?${query.toString()}`);
  }

  async getOrderById(id) {
    return this.request(`/orders/${id}`);
  }

  async updateOrder(id, data) {
    return this.request(`/orders/${id}`, { method: 'PUT', body: data });
  }

  /**
   * Create a Stripe PaymentIntent. The server prices the cart from Firestore,
   * so only item quantities are sent - never a client-computed amount.
   * @param {Array<{productId:string, quantity:number}>} items
   * @param {string} [couponCode]
   */
  async createPaymentIntent(items, couponCode, checkoutRequestId, shippingAddress) {
    return this.request('/payments/create-intent', {
      method: 'POST',
      body: { items, couponCode: couponCode || null, checkoutRequestId, shippingAddress: shippingAddress || null },
    });
  }

  /**
   * Void a PaymentIntent that no longer has a matching checkout (price change,
   * card failure, or abandoned order). Server-verified to be the caller's own.
   */
  async cancelPaymentIntent(paymentIntentId) {
    return this.request('/payments/cancel-intent', {
      method: 'POST',
      body: { paymentIntentId },
    });
  }

  /**
   * Migrate a guest's orders / payments / cart / wishlist (recorded against the
   * anonymous UID this browser used during guest checkout) onto the signed-in
   * account. Requires a non-anonymous session.
   */
  async claimGuest(guestUid) {
    return this.request('/users/claim-guest', {
      method: 'POST',
      body: { guestUid },
    });
  }

  async validateCoupon(code, items) {
    return this.request('/coupons/validate', {
      method: 'POST',
      body: { code, items },
    });
  }

  async getSettings() {
    return this.request('/settings');
  }

  async subscribeNewsletter(email) {
    return this.request('/newsletter', { method: 'POST', body: { email } });
  }

  async cancelOrder(id, reason) {
    return this.request(`/orders/${id}`, { method: 'PUT', body: { status: 'cancelled', note: reason || 'Cancelled by customer' } });
  }

  async updateOrderStatus(id, payload) {
    return this.request(`/orders/${id}`, { method: 'PUT', body: payload });
  }

  async getAdminUser(id) {
    return this.request(`/admin/users/${id}`);
  }

  async updateAdminUser(id, payload) {
    return this.request(`/admin/users/${id}`, { method: 'PUT', body: payload });
  }

  async deleteAdminUser(id) {
    return this.request(`/admin/users/${id}`, { method: 'DELETE' });
  }

  async refundPayment(paymentId, amount, reason) {
    return this.request('/payments/refund', {
      method: 'POST',
      body: { paymentId, amount, reason },
    });
  }

  async getProfile() {
    return this.request('/users/profile');
  }

  async updateProfile(profileData) {
    return this.request('/users/profile', { method: 'PUT', body: profileData });
  }

  async getWishlist() {
    return this.request('/wishlist');
  }

  async addToWishlist(productId) {
    return this.request('/wishlist', { method: 'POST', body: { productId } });
  }

  async removeFromWishlist(productId) {
    return this.request(`/wishlist?productId=${productId}`, { method: 'DELETE' });
  }

  async getProductReviews(productId) {
    return this.request(`/reviews?productId=${productId}`);
  }

  async createReview(productId, rating, title, comment) {
    return this.request('/reviews', {
      method: 'POST',
      body: { productId, rating, title, comment },
    });
  }

  async getAdminStats() {
    return this.request('/admin/stats');
  }

  async getAdminUsers(page = 1, limit = 50, params = {}) {
    const query = new URLSearchParams({ page, limit, ...params }).toString();
    return this.request(`/admin/users?${query}`);
  }

  async getAdminOrders(page = 1, limit = 50, params = {}) {
    const query = new URLSearchParams({ page, limit, ...params }).toString();
    return this.request(`/admin/orders?${query}`);
  }

  async getAdminProducts(page = 1, limit = 50, params = {}) {
    const query = new URLSearchParams({ page, limit, ...params }).toString();
    return this.request(`/admin/products?${query}`);
  }

  async uploadFile(file, folder, type) {
    return this.request('/upload', {
      method: 'POST',
      body: { file, folder, type },
    });
  }

  /**
   * BLOG
   * Public reads return published posts only; writes are requireAdmin.
   * The document id IS the slug, so URLs survive title renames.
   * @param {object} [params] page, limit, category, search, sort, status, featured
   */
  async getPosts(params = {}) {
    const query = new URLSearchParams(
      Object.keys(params)
        .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
        .reduce((acc, k) => ({ ...acc, [k]: String(params[k]) }), {})
    ).toString();
    return this.request(`/blog${query ? `?${query}` : ''}`);
  }

  async getPostBySlug(slug) {
    return this.request(`/blog/${encodeURIComponent(slug)}`);
  }

  async createPost(postData) {
    return this.request('/blog', { method: 'POST', body: postData });
  }

  async updatePost(id, postData) {
    return this.request(`/blog/${encodeURIComponent(id)}`, { method: 'PUT', body: postData });
  }

  async deletePost(id) {
    return this.request(`/blog/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async duplicatePost(id) {
    return this.request(`/blog/${encodeURIComponent(id)}`, { method: 'POST', body: { action: 'duplicate' } });
  }

  /** Fire-and-forget view ping from the storefront (public, IP-hashed). */
  async countPostView(id) {
    return this.request(`/blog/${encodeURIComponent(id)}`, { method: 'POST', body: { action: 'view' } });
  }
}

const API = new APIClient();
window.API = API;
