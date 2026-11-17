// PayPal REST calls made only from the server. The client secret and webhook id live in Netlify environment
// variables; nothing here is sent to the browser. A payment counts only when PayPal itself confirms it:
// a COMPLETED capture returned by the capture call, a capture fetched back from PayPal, or a webhook whose
// signature PayPal has verified.

export function toCents(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(value)) throw new Error('unexpected amount format from PayPal');
  const [whole, frac = ''] = value.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}
export function fromCents(cents) {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error('invalid amount');
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}
const ID = /^[A-Z0-9-]{8,40}$/;

// Normalise a capture object from any PayPal response into the fields the ledger needs.
export function readCapture(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    id: String(c.id || ''),
    status: String(c.status || ''),
    amount_cents: c.amount ? toCents(c.amount.value) : null,
    currency: c.amount ? String(c.amount.currency_code || '') : null,
    invoice_id: c.invoice_id ? String(c.invoice_id) : null,
  };
}

export function makePayPal({ clientId, secret, env = 'sandbox', webhookId, fetchImpl = globalThis.fetch }) {
  const base = env === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  let cached = null;

  async function token() {
    if (cached && cached.exp > Date.now() + 60000) return cached.token;
    const res = await fetchImpl(`${base}/v1/oauth2/token`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${clientId}:${secret}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw new Error(`PayPal authentication failed (${res.status})`);
    const j = await res.json();
    cached = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 300) * 1000 };
    return cached.token;
  }
  async function call(method, path, body, headers = {}) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let j = {}; try { j = text ? JSON.parse(text) : {}; } catch { j = {}; }
    if (!res.ok) { const e = new Error(`PayPal ${method} ${path.split('?')[0]} failed (${res.status}${j.name ? ' ' + j.name : ''})`); e.paypal = j; e.status = res.status; throw e; }
    return j;
  }

  return {
    configured: Boolean(clientId && secret),
    webhookConfigured: Boolean(clientId && secret && webhookId),
    clientId: clientId || null,
    env,

    // PayPal's documented verification call. The raw body is embedded unchanged so re-serialisation cannot break it.
    async verifyWebhook(headers, rawBody) {
      const h = (k) => JSON.stringify(String(headers[k] || ''));
      const payload = `{"auth_algo":${h('paypal-auth-algo')},"cert_url":${h('paypal-cert-url')},"transmission_id":${h('paypal-transmission-id')},` +
        `"transmission_sig":${h('paypal-transmission-sig')},"transmission_time":${h('paypal-transmission-time')},"webhook_id":${JSON.stringify(webhookId)},"webhook_event":${rawBody}}`;
      const j = await call('POST', '/v1/notifications/verify-webhook-signature', payload);
      return j.verification_status === 'SUCCESS';
    },

    async createOrder({ invoiceNumber, amountCents, currency, description }) {
      const j = await call('POST', '/v2/checkout/orders', {
        intent: 'CAPTURE',
        purchase_units: [{ invoice_id: invoiceNumber, custom_id: invoiceNumber, description: String(description || '').slice(0, 120),
          amount: { currency_code: currency, value: fromCents(amountCents) } }],
        payment_source: { paypal: { experience_context: { shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW' } } },
      }, { 'PayPal-Request-Id': `order-${invoiceNumber}-${Date.now()}` });
      return { id: j.id, status: j.status };
    },

    async captureOrder(orderId) {
      if (!ID.test(orderId)) throw Object.assign(new Error('invalid order id'), { expose: true, status: 400 });
      const j = await call('POST', `/v2/checkout/orders/${orderId}/capture`, {}, { 'PayPal-Request-Id': `capture-${orderId}` });
      const pu = (j.purchase_units || [])[0] || {};
      const cap = readCapture(((pu.payments || {}).captures || [])[0]);
      if (cap && !cap.invoice_id) cap.invoice_id = pu.invoice_id || null;
      return { order_status: j.status, capture: cap };
    },

    async getCapture(captureId) {
      if (!ID.test(captureId)) throw Object.assign(new Error('invalid capture id'), { expose: true, status: 400 });
      return readCapture(await call('GET', `/v2/payments/captures/${captureId}`));
    },
  };
}
