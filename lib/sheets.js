// Google Sheets helpers for the "OLILO × Fuel Kitchen — Shipping Tracker" sheet (Tracker tab).
// Auth: Joon's Drive OAuth refresh token (same client as the google-drive MCP). Env:
//   GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN,
//   SHIPPING_SHEET_ID, SHIPPING_SHEET_TAB (default "Tracker")
// Columns are resolved by header name, so the sheet's column order can change.
// Never write "Send Email" (checkbox) or "Email Sent (auto)" — those belong to the Apps Script.

const TAB = () => process.env.SHIPPING_SHEET_TAB || 'Tracker';

export async function googleAccessToken() {
  const { GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN } = process.env;
  if (!GOOGLE_OAUTH_REFRESH_TOKEN || !process.env.SHIPPING_SHEET_ID) throw new Error('sheet env not configured');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: GOOGLE_OAUTH_CLIENT_ID, client_secret: GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: GOOGLE_OAUTH_REFRESH_TOKEN, grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new Error(`google token ${res.status}: ${await res.text()}`);
  return (await res.json()).access_token;
}

const base = () => `https://sheets.googleapis.com/v4/spreadsheets/${process.env.SHIPPING_SHEET_ID}/values`;
const rangeOf = (a1) => encodeURIComponent(`${TAB()}!${a1}`);

export async function sheetGet(token, a1) {
  const res = await fetch(`${base()}/${rangeOf(a1)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`sheets get ${res.status}: ${await res.text()}`);
  return (await res.json()).values || [];
}

// Writes several cells at once: cells = [{ a1: 'R46', value: '9/15/2026' }, ...]
export async function sheetWriteCells(token, cells, valueInputOption = 'RAW') {
  const res = await fetch(`${base()}:batchUpdate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      valueInputOption,
      data: cells.map(c => ({ range: `${TAB()}!${c.a1}`, values: [[c.value]] })),
    }),
  });
  if (!res.ok) throw new Error(`sheets batchUpdate ${res.status}: ${await res.text()}`);
}

export const colLetter = (i) => (i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + (i % 26)); // 0 → A, 26 → AA

// { 'Recipient Name': 'A', 'Status': 'B', ... } keyed by header text (trimmed, single-spaced)
export async function headerMap(token) {
  const [row] = await sheetGet(token, 'A1:AZ1');
  const map = {};
  (row || []).forEach((h, i) => { const k = String(h || '').replace(/\s+/g, ' ').trim(); if (k) map[k] = colLetter(i); });
  return map;
}

// Last row (1-based) whose "Recipient Name" or "Airtable Id (sync)" is filled. Mirrors the Apps Script's
// appendSubmission: appending to A:Z would land at the bottom of the pre-filled checkbox column.
export async function lastDataRow(token, cols) {
  const nameCol = cols['Recipient Name'] || 'A';
  const idCol = cols['Airtable Id (sync)'] || 'Z';
  const [names, ids] = await Promise.all([sheetGet(token, `${nameCol}1:${nameCol}`), sheetGet(token, `${idCol}1:${idCol}`)]);
  let last = 1;
  names.forEach((r, i) => { if (String(r[0] || '').trim()) last = i + 1; });
  ids.forEach((r, i) => { if (String(r[0] || '').trim()) last = Math.max(last, i + 1); });
  return last;
}

// Finds the most recent row matching email (and name, when given). Returns { row, values } or null.
export async function findRowByEmail(token, cols, email, name) {
  const rows = await sheetGet(token, 'A2:Z');
  const eCol = (cols['Email'] || 'L').charCodeAt(0) - 65;
  const nCol = (cols['Recipient Name'] || 'A').charCodeAt(0) - 65;
  const norm = (s) => String(s || '').trim().toLowerCase();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (norm(r[eCol]) === norm(email) && (!name || norm(r[nCol]) === norm(name))) return { row: i + 2, values: r };
  }
  return null;
}

const STATES = { alabama:'AL',alaska:'AK',arizona:'AZ',arkansas:'AR',california:'CA',colorado:'CO',connecticut:'CT',delaware:'DE',florida:'FL',georgia:'GA',hawaii:'HI',idaho:'ID',illinois:'IL',indiana:'IN',iowa:'IA',kansas:'KS',kentucky:'KY',louisiana:'LA',maine:'ME',maryland:'MD',massachusetts:'MA',michigan:'MI',minnesota:'MN',mississippi:'MS',missouri:'MO',montana:'MT',nebraska:'NE',nevada:'NV','new hampshire':'NH','new jersey':'NJ','new mexico':'NM','new york':'NY','north carolina':'NC','north dakota':'ND',ohio:'OH',oklahoma:'OK',oregon:'OR',pennsylvania:'PA','rhode island':'RI','south carolina':'SC','south dakota':'SD',tennessee:'TN',texas:'TX',utah:'UT',vermont:'VT',virginia:'VA',washington:'WA','west virginia':'WV',wisconsin:'WI',wyoming:'WY' };
const ABBR = new Set(Object.values(STATES));
function normState(s) {
  s = s.trim().replace(/\.$/, '');
  if (s.length === 2 && ABBR.has(s.toUpperCase())) return s.toUpperCase();
  return STATES[s.toLowerCase()] || '';
}
// Splits "street, city, ST zip, USA[, apt]" (Google-formatted, apt appended by the kit form) into columns.
// Same parser as olilo-kit/scripts/sync-shipments.mjs.
export function parseAddr(raw) {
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

// Adds one "Requested" row (A:W + Z). Returns the row number.
export async function appendShippingRow({ name, shipping_address, email, phone, requestDate, product, quantity, airtableId }) {
  const token = await googleAccessToken();
  const cols = await headerMap(token);
  const a = parseAddr(shipping_address);
  const addr = a || { line1: shipping_address, apt: '', city: '', state: '', zip: '' };
  const row = (await lastDataRow(token, cols)) + 1;
  const put = (header, value) => (cols[header] ? { a1: `${cols[header]}${row}`, value } : null);
  const cells = [
    put('Recipient Name', name), put('Status', 'Requested'), put('Date Requested', requestDate),
    put('Address Line 1', addr.line1), put('Apt / Suite', addr.apt), put('City', addr.city), put('State', addr.state), put('ZIP', addr.zip),
    put('Phone', phone || ''), put('Email', email || ''), put('Product / SKU', product), put('Qty', quantity),
    put('Notes', a ? '' : 'CHECK ADDRESS — could not split into columns'),
    airtableId != null ? put('Airtable Id (sync)', String(airtableId)) : null,
  ].filter(Boolean);
  await sheetWriteCells(token, cells);
  return row;
}

// Step 6: writes tracking details onto a row. Pass '' to skip a column.
export async function writeTrackingToRow(token, cols, row, { shipDate, carrier, tracking, trackingUrl, cost, note }) {
  const put = (header, value) => (cols[header] && value ? { a1: `${cols[header]}${row}`, value } : null);
  const cells = [
    put('Ship Date', shipDate), put('Carrier', carrier), put('Tracking #', tracking),
    put('Tracking Link', trackingUrl), put('Shipping Cost', cost), put('Status', 'Shipped'), put('Notes', note),
  ].filter(Boolean);
  if (cells.length) await sheetWriteCells(token, cells);
  return cells.map(c => c.a1);
}
