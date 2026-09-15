// Step 3: create the Shopify kit order for a shipping-tracker row.
// Called by the sheet's Apps Script when Joon ticks the "Approve" checkbox on a row
// (Address to ship/Code.gs → handleApprove). Auth: header x-olilo-key must equal KIT_API_KEY.
import { googleAccessToken, headerMap, findRowByEmail, sheetGet, sheetWriteCells } from '../lib/sheets.js';
import { createKitOrder } from '../lib/shopify.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  if (!process.env.KIT_API_KEY || req.headers['x-olilo-key'] !== process.env.KIT_API_KEY) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const clean = (v) => (v == null ? '' : String(v).trim());
  const data = {
    name: clean(b.name), company: clean(b.company), address1: clean(b.address1), apt: clean(b.apt),
    city: clean(b.city), state: clean(b.state), zip: clean(b.zip), phone: clean(b.phone),
    email: clean(b.email), note: clean(b.note), source: clean(b.source) || 'shipping-form',
    trackerRow: b.trackerRow ? Number(b.trackerRow) : null,
  };
  if (!data.name || !data.address1 || !data.city || !data.state || !data.zip) {
    return res.status(400).json({ ok: false, error: 'Missing address fields' });
  }

  try {
    const result = await createOrderForRow(data);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error('shopify-order error:', err);
    return res.status(502).json({ ok: false, error: String(err.message || err) });
  }
}

// Locates the tracker row when not given, refuses to double-order a row that already has a
// "Shopify #…" stamp in Notes, creates the order, then stamps the order number into Notes.
export async function createOrderForRow(data) {
  let token = null, cols = null, row = data.trackerRow || null;
  try {
    token = await googleAccessToken();
    cols = await headerMap(token);
    if (!row && data.email) row = (await findRowByEmail(token, cols, data.email, data.name))?.row || null;
    if (row && cols['Notes']) {
      const [[existing] = []] = await sheetGet(token, `${cols['Notes']}${row}`);
      const m = /Shopify (#\d+)/.exec(String(existing || ''));
      if (m) return { order: { name: m[1], existing: true }, trackerRow: row };
    }
  } catch (err) {
    console.error('shopify-order: sheet lookup failed (continuing without row):', err.message);
  }

  const order = await createKitOrder({ ...data, trackerRow: row });

  if (token && cols && row && cols['Notes']) {
    try {
      const [[existing] = []] = await sheetGet(token, `${cols['Notes']}${row}`);
      const tag = `Shopify ${order.name}`;
      const note = existing ? `${existing} · ${tag}` : tag;
      await sheetWriteCells(token, [{ a1: `${cols['Notes']}${row}`, value: note }]);
    } catch (err) {
      console.error('shopify-order: note write failed:', err.message);
    }
  }
  return { order, trackerRow: row };
}
