// A creator's own Amazon Attribution numbers, for /stats/<token>.
// F1 Brain writes them daily to Creators → Stats Data; this only reads one row,
// found by its private Stats Token, and returns nothing but the first name,
// their own Amazon link (for the copy button) and that JSON. No other creator's data and no commission ever leaves here.
//
// Served at /api/stats, which vercel.json rewrites to api/creators.js: the Hobby
// plan allows 12 functions per deployment and the site already had 12.

const TABLE = 'tblbBNgHxp6YNOJOQ'; // Creators
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/; // also keeps the token safe inside the Airtable formula
const AMAZON_LINK = /^https:\/\/(www\.)?amazon\.com\/\S+$/;
const INVISIBLE = /[​-‏⁠﻿­]/g;

export default async function statsHandler(req, res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const token = String(req.query.t || '');
  if (!TOKEN_RE.test(token)) return notFound(res);

  const params = new URLSearchParams({ filterByFormula: `{Stats Token} = '${token}'`, maxRecords: '2' });
  ['Name', 'Stats Data', 'Amazon Attribution Link', 'Archived'].forEach(f => params.append('fields[]', f));

  try {
    const resp = await fetch(
      `https://api.airtable.com/v0/${process.env.AIRTABLE_BASE_ID}/${TABLE}?${params}`,
      { headers: { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}` } }
    );
    if (!resp.ok) {
      console.error('stats: airtable', resp.status, (await resp.text()).slice(0, 300));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ error: 'upstream' });
    }
    const records = ((await resp.json()).records || []).filter(r => !r.fields.Archived);
    if (records.length !== 1) return notFound(res);

    const f = records[0].fields;
    let stats = null;
    try { stats = JSON.parse(f['Stats Data'] || 'null'); } catch { stats = null; }
    const firstName = String(f.Name || '').replace(INVISIBLE, '').trim().split(/\s+/)[0] || '';
    const saved = String(f['Amazon Attribution Link'] || '').trim();
    const link = AMAZON_LINK.test(saved) ? saved : '';

    // Pages change once a day; a short CDN cache spares Airtable's 5-requests-a-second limit.
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ firstName, link, stats });
  } catch (err) {
    console.error('stats error:', err);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).json({ error: 'Server error' });
  }
}

function notFound(res) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).json({ error: 'not_found' });
}
