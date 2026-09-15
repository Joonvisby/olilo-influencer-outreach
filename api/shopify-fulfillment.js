// Step 6: Shopify "fulfillments/create" + "fulfillments/update" webhook → write Ship Date, Carrier,
// Tracking #, Tracking Link, Shipping Cost and Status=Shipped onto the recipient's tracker row.
// The row is found via the order's tracker_row attribute (set in step 3), falling back to email match.
// Register with: node scripts/register-shopify-webhooks.mjs
// Uses Vercel's Web-standard handler signature so the raw body is available for the HMAC check.
import { googleAccessToken, headerMap, findRowByEmail, sheetGet, writeTrackingToRow } from '../lib/sheets.js';
import { getOrderForTracking, verifyWebhookHmac } from '../lib/shopify.js';

export function shipDateLA(iso) {
  const d = iso ? new Date(iso) : new Date();
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric', year: 'numeric' }).formatToParts(d);
  const get = (t) => p.find(x => x.type === t).value;
  return `${get('month')}/${get('day')}/${get('year')}`;
}

export async function POST(request) {
  const raw = await request.text();
  if (!verifyWebhookHmac(raw, request.headers.get('x-shopify-hmac-sha256'))) return new Response('unauthorized', { status: 401 });

  const f = JSON.parse(raw || '{}');
  const tracking = f.tracking_number || (f.tracking_numbers || [])[0] || '';
  const trackingUrl = f.tracking_url || (f.tracking_urls || [])[0] || '';
  const carrier = f.tracking_company || '';
  if (!f.order_id || !tracking) return Response.json({ ok: false, reason: 'no tracking yet' });

  try {
    const gid = `gid://shopify/Order/${f.order_id}`;
    let order = await getOrderForTracking(gid);
    if (!order) return Response.json({ ok: false, reason: 'order not found' });
    if (!order.labelCost) { // the "purchased a shipping label" event lands ~1s after the fulfillment
      await new Promise(r => setTimeout(r, 1500));
      order = await getOrderForTracking(gid);
    }

    const token = await googleAccessToken();
    const cols = await headerMap(token);
    const norm = (s) => String(s || '').trim().toLowerCase();
    let row = null;
    if (order.trackerRow) {
      const [vals = []] = await sheetGet(token, `A${order.trackerRow}:Z${order.trackerRow}`);
      const rowEmail = vals[(cols['Email'] || 'L').charCodeAt(0) - 65];
      const rowName = vals[(cols['Recipient Name'] || 'A').charCodeAt(0) - 65];
      if ((order.email && norm(rowEmail) === norm(order.email)) || norm(rowName) === norm(order.recipient)) row = order.trackerRow;
    }
    if (!row && order.email) row = (await findRowByEmail(token, cols, order.email))?.row || null;
    if (!row) {
      console.error('shopify-fulfillment: no tracker row for', order.name);
      return Response.json({ ok: false, reason: 'row not found', order: order.name });
    }

    const written = await writeTrackingToRow(token, cols, row, {
      shipDate: shipDateLA(f.created_at), carrier, tracking, trackingUrl, cost: order.labelCost,
    });
    return Response.json({ ok: true, order: order.name, row, written });
  } catch (err) {
    console.error('shopify-fulfillment error:', err);
    return Response.json({ ok: false, error: String(err.message || err) }); // 200 so Shopify doesn't retry a bad row lookup for 48h
  }
}
