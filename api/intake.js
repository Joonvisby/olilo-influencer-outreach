export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { name, email, phone, instagram_handle, tiktok_handle, shipping_address, affiliate_opt_in } = req.body;

  if (!name || !email || !instagram_handle || !shipping_address) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const AIRTABLE_TOKEN  = process.env.AIRTABLE_TOKEN;
  const AIRTABLE_BASE   = process.env.AIRTABLE_BASE_ID;
  const AIRTABLE_TABLE  = process.env.AIRTABLE_TABLE_ID;
  const RESEND_API_KEY  = process.env.RESEND_API_KEY;
  const NOTIFY_EMAIL    = process.env.NOTIFY_EMAIL || 'joon@adaptive.kitchen';

  const igHandle = `@${instagram_handle}`;
  const igBare   = instagram_handle.replace(/^@/, '');

  try {
    // Search by Instagram handle (with or without @) OR name
    const safeName = name.replace(/"/g, '\\"');
    const formula = encodeURIComponent(
      `OR(LOWER({Instagram Handle})=LOWER("${igHandle}"),LOWER({Instagram Handle})=LOWER("${igBare}"),LOWER({Name})=LOWER("${safeName}"))`
    );
    const searchRes = await fetch(
      `https://api.airtable.com/v0/${AIRTABLE_BASE}/${AIRTABLE_TABLE}?filterByFormula=${formula}&maxRecords=1`,
      { headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}` } }
    );
    const searchData = await searchRes.json();

    let isNew = false;
    let recordId;

    if (searchData.records && searchData.records.length > 0) {
      // Update existing creator record
      recordId = searchData.records[0].id;
      const updateFields = {
        Email: email,
        'Phone': phone || '',
        'Shipping Address': shipping_address,
        Status: 'Replied',
        'Affiliate Interest': Boolean(affiliate_opt_in),
      };
      if (tiktok_handle) updateFields['TikTok Handle'] = `@${tiktok_handle}`;
      await fetch(
        `https://api.airtable.com/v0/${AIRTABLE_BASE}/${AIRTABLE_TABLE}/${recordId}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: updateFields }),
        }
      );

      // Update the most recent Outreach Log entry for this creator, if one exists
      const OUTREACH_TABLE = 'tblwAnhjZ010eEIu6';
      const logFormula = encodeURIComponent(`FIND("${recordId}", ARRAYJOIN({Creator}))`);
      const logRes = await fetch(
        `https://api.airtable.com/v0/${AIRTABLE_BASE}/${OUTREACH_TABLE}?filterByFormula=${logFormula}&sort[0][field]=Date&sort[0][direction]=desc&maxRecords=1`,
        { headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}` } }
      );
      const logData = await logRes.json();
      if (logData.records && logData.records.length > 0) {
        const logId = logData.records[0].id;
        await fetch(
          `https://api.airtable.com/v0/${AIRTABLE_BASE}/${OUTREACH_TABLE}/${logId}`,
          {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fields: {
                'Response Status': 'Positive',
                'Response Text': `Filled intake form. Ship to: ${shipping_address}`,
              },
            }),
          }
        );
      }
    } else {
      // No match — still capture them. Create a new confirmed creator record as Active
      // so they flow through to the admin page and kit queue instead of being dropped.
      isNew = true;
      const createFields = {
        Name: name,
        Email: email,
        'Phone': phone || '',
        'Instagram Handle': igHandle,
        'Shipping Address': shipping_address,
        Status: 'Not Contacted',
        Source: 'Inbound',
        'Affiliate Interest': Boolean(affiliate_opt_in),
      };
      if (tiktok_handle) createFields['TikTok Handle'] = `@${tiktok_handle}`;
      const createRes = await fetch(
        `https://api.airtable.com/v0/${AIRTABLE_BASE}/${AIRTABLE_TABLE}`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ typecast: true, fields: createFields }),
        }
      );
      const createData = await createRes.json();
      recordId = createData.id;
    }

    // Create a Shipments record for the kit queue (both matched and newly-created creators)
    if (recordId) {
      const SHIPMENTS_TABLE = 'tblGdJUGUXxFwHkKX';
      const today = new Date().toISOString().split('T')[0];
      const shipRes = await fetch(
        `https://api.airtable.com/v0/${AIRTABLE_BASE}/${SHIPMENTS_TABLE}`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              Creator: [recordId],
              'Request Date': today,
              Product: 'OLILO Sweet Fiber Syrup',
              Quantity: 1,
              'Shipping Address': shipping_address,
              Email: email,
              Phone: phone || '',
              Status: 'Preparing',
              Notes: [
                `Name: ${name}`,
                `Email: ${email}`,
                `Phone: ${phone || '—'}`,
                `Instagram: ${igHandle}`,
                tiktok_handle ? `TikTok: @${tiktok_handle}` : null,
                `Ship to: ${shipping_address}`,
                `Affiliate Interest: ${affiliate_opt_in ? 'Yes' : 'No'}`,
              ].filter(Boolean).join('\n'),
            },
          }),
        }
      );
      const shipData = await shipRes.json();

      // Mirror the request onto the Fuel Kitchen shipping tracker sheet.
      // Non-fatal: Airtable is the source of truth and the daily sync backfills.
      try {
        await appendToShippingSheet({
          name, shipping_address, email, phone,
          requestDate: today,
          product: 'OLILO Sweet Fiber Syrup',
          quantity: 1,
          airtableId: shipData?.fields?.Id,
        });
      } catch (err) {
        console.error('shipping sheet error:', err);
      }
    }

    // Notify Joon via email
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'OLILO Seeding <noreply@olilosweet.com>',
        to: [NOTIFY_EMAIL, 'rich@adaptive.kitchen'],
        subject: `${isNew ? '⚠️ New creator' : '✅ Kit requested'} — ${igHandle}`,
        html: buildEmail({ name, igHandle, tiktok_handle, email, phone, shipping_address, affiliate_opt_in, isNew }),
      }),
    });

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('intake error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
}

function buildEmail({ name, igHandle, tiktok_handle, email, phone, shipping_address, affiliate_opt_in, isNew }) {
  const flag = isNew
    ? '🆕 New creator — not on your outreach list. Created as Active + added to kit queue.'
    : '✅ Matched to existing record. Status → Replied.';
  const tdKey = 'padding:8px 0;border-bottom:1px solid #eee;font-weight:600;width:140px;vertical-align:top;';
  const tdVal = 'padding:8px 0;border-bottom:1px solid #eee;';
  const ttRow = tiktok_handle
    ? `<tr><td style="${tdKey}">TikTok</td><td style="${tdVal}">@${tiktok_handle}</td></tr>`
    : '';

  return `
<div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#331B0A;padding:24px;">
  <h2 style="color:#FB4408;margin:0 0 4px;font-size:22px;">${igHandle}</h2>
  <p style="margin:0 0 8px;font-size:13px;color:#888;">${flag}</p>
  ${isNew ? `<p style="margin:0 0 20px;font-size:13px;color:#1e7d34;background:#f0fdf4;padding:10px 12px;border-radius:6px;line-height:1.5;">This person wasn't on your outreach list. They've been <strong>added to your Creators list as Active</strong> and queued for a kit. No action needed unless you want to remove them.</p>` : '<div style="margin-bottom:20px;"></div>'}
  <table style="width:100%;border-collapse:collapse;font-size:15px;">
    <tr><td style="${tdKey}">Name</td><td style="${tdVal}">${name}</td></tr>
    <tr><td style="${tdKey}">Email</td><td style="${tdVal}">${email}</td></tr>
    <tr><td style="${tdKey}">Phone</td><td style="${tdVal}">${phone || '—'}</td></tr>
    <tr><td style="${tdKey}">Instagram</td><td style="${tdVal}">${igHandle}</td></tr>
    ${ttRow}
    <tr><td style="${tdKey}">Ship to</td><td style="${tdVal}">${shipping_address}</td></tr>
    <tr><td style="padding:8px 0;font-weight:600;">Affiliate?</td><td style="padding:8px 0;">${affiliate_opt_in ? '✅ Yes — follow up after kit lands' : 'No'}</td></tr>
  </table>
  <p style="margin:28px 0 0;font-size:11px;color:#aaa;text-transform:uppercase;letter-spacing:0.08em;">OLILO Seeding Platform · Kit queue</p>
</div>`;
}

const STATES = { alabama:'AL',alaska:'AK',arizona:'AZ',arkansas:'AR',california:'CA',colorado:'CO',connecticut:'CT',delaware:'DE',florida:'FL',georgia:'GA',hawaii:'HI',idaho:'ID',illinois:'IL',indiana:'IN',iowa:'IA',kansas:'KS',kentucky:'KY',louisiana:'LA',maine:'ME',maryland:'MD',massachusetts:'MA',michigan:'MI',minnesota:'MN',mississippi:'MS',missouri:'MO',montana:'MT',nebraska:'NE',nevada:'NV','new hampshire':'NH','new jersey':'NJ','new mexico':'NM','new york':'NY','north carolina':'NC','north dakota':'ND',ohio:'OH',oklahoma:'OK',oregon:'OR',pennsylvania:'PA','rhode island':'RI','south carolina':'SC','south dakota':'SD',tennessee:'TN',texas:'TX',utah:'UT',vermont:'VT',virginia:'VA',washington:'WA','west virginia':'WV',wisconsin:'WI',wyoming:'WY' };
const ABBR = new Set(Object.values(STATES));
function normState(s) {
  s = s.trim().replace(/\.$/, '');
  if (s.length === 2 && ABBR.has(s.toUpperCase())) return s.toUpperCase();
  return STATES[s.toLowerCase()] || '';
}
// Splits the combined "street, city, ST zip, USA[, apt]" blob into sheet columns.
// Same parser as olilo-kit/scripts/sync-shipments.mjs, plus: anything after the ZIP
// part is the apt (the form appends the apt/suite field to the end of the address).
function parseAddr(raw) {
  if (!raw) return null;
  let parts = raw.replace(/\n/g, ', ').split(',').map(p => p.trim()).filter(Boolean);
  parts = parts.filter(p => !['USA','US','U.S.','U.S.A.'].includes(p.toUpperCase()));
  let apt = '';
  for (let i = 0; i < parts.length; i++) {
    if (/^(apt\.?|apartment|unit|suite|ste\.?|#|floor|bldg)\b/i.test(parts[i]) || /^#?\d+[A-Za-z]?$/.test(parts[i])) {
      apt = parts[i]; parts.splice(i, 1); break;
    }
  }
  let zidx = -1;
  for (let i = parts.length - 1; i >= 0; i--) if (/\b\d{5}(?:-\d{4})?\b/.test(parts[i])) { zidx = i; break; }
  if (zidx < 0) return null;
  if (!apt && zidx < parts.length - 1) apt = parts.slice(zidx + 1).join(', ');
  const m = parts[zidx].match(/\b(\d{5})(?:-\d{4})?\b/);
  const zip = m[1];
  const rem = (parts[zidx].slice(0, m.index) + parts[zidx].slice(m.index + m[0].length)).replace(/,/g, ' ').trim();
  let state = '', city = '', lineEnd;
  if (rem === '' || normState(rem)) {
    state = normState(rem); city = zidx > 0 ? parts[zidx - 1] : ''; lineEnd = zidx - 1;
  } else {
    const toks = rem.split(/\s+/);
    if (toks.length >= 2 && normState(toks.slice(-2).join(' '))) { state = normState(toks.slice(-2).join(' ')); city = toks.slice(0, -2).join(' '); }
    else if (normState(toks[toks.length - 1])) { state = normState(toks[toks.length - 1]); city = toks.slice(0, -1).join(' '); }
    else { state = ''; city = rem; }
    lineEnd = zidx;
    if (!city && zidx > 0) { city = parts[zidx - 1]; lineEnd = zidx - 1; }
  }
  const line1 = parts.slice(0, lineEnd).join(', ');
  if (!(state && zip && line1)) return null;
  return { line1, apt, city, state, zip };
}

// Adds one "Requested" row to the "OLILO × Fuel Kitchen — Shipping Tracker" sheet.
// Writes A:W only (X/Y are Fuel Kitchen's email checkboxes) plus the Airtable
// Shipments Id in Z, which is the dedupe key the daily sync script uses.
async function appendToShippingSheet({ name, shipping_address, email, phone, requestDate, product, quantity, airtableId }) {
  const { GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN, SHIPPING_SHEET_ID } = process.env;
  const TAB = process.env.SHIPPING_SHEET_TAB || 'Tracker';
  if (!SHIPPING_SHEET_ID || !GOOGLE_OAUTH_REFRESH_TOKEN) throw new Error('sheet env not configured');

  const a = parseAddr(shipping_address);
  const addr = a || { line1: shipping_address, apt: '', city: '', state: '', zip: '' };

  const tokRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: GOOGLE_OAUTH_CLIENT_ID, client_secret: GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: GOOGLE_OAUTH_REFRESH_TOKEN, grant_type: 'refresh_token',
    }),
  });
  if (!tokRes.ok) throw new Error(`google token ${tokRes.status}: ${await tokRes.text()}`);
  const token = (await tokRes.json()).access_token;

  const base = `https://sheets.googleapis.com/v4/spreadsheets/${SHIPPING_SHEET_ID}/values/`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const row = [
    name, 'Requested', '', requestDate, '',
    addr.line1, addr.apt, addr.city, addr.state, addr.zip,
    phone || '', email || '', product, quantity, '',
    '', a ? '' : 'CHECK ADDRESS — could not split into columns', '', '', '', '', '', '',
  ];
  // Append scoped to A:W so the table end is the last real recipient row,
  // not the bottom of the pre-filled checkbox column (X).
  const appRes = await fetch(`${base}${encodeURIComponent(`${TAB}!A1:W`)}:append?valueInputOption=RAW&insertDataOption=OVERWRITE`, {
    method: 'POST', headers, body: JSON.stringify({ values: [row] }),
  });
  if (!appRes.ok) throw new Error(`sheets append ${appRes.status}: ${await appRes.text()}`);
  const updated = (await appRes.json()).updates?.updatedRange || '';
  const rowNum = updated.match(/!A(\d+)/)?.[1];
  if (rowNum && airtableId != null) {
    const zRes = await fetch(`${base}${encodeURIComponent(`${TAB}!Z${rowNum}`)}?valueInputOption=RAW`, {
      method: 'PUT', headers, body: JSON.stringify({ values: [[String(airtableId)]] }),
    });
    if (!zRes.ok) throw new Error(`sheets Z write ${zRes.status}: ${await zRes.text()}`);
  }
  return rowNum;
}
