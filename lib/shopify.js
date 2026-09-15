// Shopify Admin API helpers for the "OLILO Ops" store (order/label backend, not a storefront). Env:
//   SHOPIFY_STORE_DOMAIN   e.g. a1y1rb-1t.myshopify.com
//   SHOPIFY_ADMIN_TOKEN    custom-app Admin API access token (write_orders, read_orders)
//   SHOPIFY_API_SECRET     custom-app API secret key — signs webhooks
//   SHOPIFY_KIT_VARIANT_ID gid of the kit line item (OLILO-500)
import crypto from 'node:crypto';

const API_VERSION = '2026-07';

export async function shopifyGraphQL(query, variables = {}) {
  const { SHOPIFY_STORE_DOMAIN, SHOPIFY_ADMIN_TOKEN } = process.env;
  if (!SHOPIFY_STORE_DOMAIN || !SHOPIFY_ADMIN_TOKEN) throw new Error('shopify env not configured');
  const res = await fetch(`https://${SHOPIFY_STORE_DOMAIN}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`shopify ${res.status}: ${JSON.stringify(json.errors || json).slice(0, 500)}`);
  return json.data;
}

// Step 3: one kit order for a tracker row. Mirrors Joon's manual orders (OLILO-500 ×1, tags kit/torrance/box-9x6x4).
// The order carries the tracker row + email as custom attributes so the fulfillment webhook can find the row.
export async function createKitOrder({ name, company, address1, apt, city, state, zip, phone, email, note, trackerRow, source }) {
  const variantId = process.env.SHOPIFY_KIT_VARIANT_ID;
  if (!variantId) throw new Error('SHOPIFY_KIT_VARIANT_ID not set');
  const [firstName, ...rest] = String(name || '').trim().split(/\s+/);
  const lastName = rest.join(' ') || '-';
  const input = {
    lineItems: [{ variantId, quantity: 1, priceSet: { shopMoney: { amount: '0.00', currencyCode: 'USD' } } }],
    shippingAddress: {
      firstName, lastName, company: company || null, address1, address2: apt || null,
      city, provinceCode: state, zip, countryCode: 'US', phone: phone || null,
    },
    financialStatus: 'PAID',
    tags: ['kit', 'torrance', 'box-9x6x4', 'auto'],
    sourceName: source || 'shipping-form',
    note: [`Seeding kit request via ${source || 'form'}`, email ? `Email: ${email}` : null, note ? `Note: ${note}` : null].filter(Boolean).join('\n'),
    customAttributes: [
      { key: 'tracker_row', value: String(trackerRow || '') },
      { key: 'tracker_email', value: String(email || '') },
    ],
  };
  const data = await shopifyGraphQL(`
    mutation CreateKitOrder($order: OrderCreateOrderInput!) {
      orderCreate(order: $order) {
        order { id name }
        userErrors { field message }
      }
    }`, { order: input });
  const { order, userErrors } = data.orderCreate;
  if (userErrors?.length) throw new Error(`orderCreate: ${userErrors.map(e => e.message).join('; ')}`);
  return order; // { id: 'gid://shopify/Order/…', name: '#1012' }
}

// Step 6 support: order details the webhook needs — tracker attributes, ship-to, and the label cost,
// which Shopify only exposes in the order timeline ("You purchased a shipping label for $5.68.").
export async function getOrderForTracking(orderGid) {
  const data = await shopifyGraphQL(`
    query OrderForTracking($id: ID!) {
      order(id: $id) {
        id name email
        customAttributes { key value }
        shippingAddress { name }
        events(first: 40, sortKey: CREATED_AT, reverse: true) { edges { node { message createdAt } } }
      }
    }`, { id: orderGid });
  const o = data.order;
  if (!o) return null;
  const attrs = Object.fromEntries((o.customAttributes || []).map(a => [a.key, a.value]));
  return {
    id: o.id, name: o.name, email: o.email || attrs.tracker_email || '',
    recipient: o.shippingAddress?.name || '',
    trackerRow: attrs.tracker_row ? Number(attrs.tracker_row) : null,
    labelCost: labelCostFromEvents((o.events?.edges || []).map(e => e.node.message)),
  };
}

export function labelCostFromEvents(messages) {
  for (const m of messages) {
    const hit = /shipping label for \$(\d+(?:\.\d{2})?)/i.exec(String(m || ''));
    if (hit) return `$${hit[1]}`;
  }
  return '';
}

export function verifyWebhookHmac(rawBody, hmacHeader) {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret || !hmacHeader) return false;
  const digest = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('base64');
  const a = Buffer.from(digest), b = Buffer.from(String(hmacHeader));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
