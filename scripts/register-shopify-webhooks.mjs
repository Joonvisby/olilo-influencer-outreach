#!/usr/bin/env node
// One-off: point Shopify's fulfillment webhooks at kit.olilosweet.com/api/shopify-fulfillment.
// Reads SHOPIFY_STORE_DOMAIN + SHOPIFY_ADMIN_TOKEN from .env.shopify (gitignored). Safe to re-run.
import fs from 'node:fs';
const env = Object.fromEntries(fs.readFileSync('.env.shopify', 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const CALLBACK = env.WEBHOOK_URL || 'https://kit.olilosweet.com/api/shopify-fulfillment';
const gql = async (query, variables) => {
  const r = await fetch(`https://${env.SHOPIFY_STORE_DOMAIN}/admin/api/2026-07/graphql.json`, { method: 'POST', headers: { 'X-Shopify-Access-Token': env.SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const j = await r.json(); if (j.errors) throw new Error(JSON.stringify(j.errors)); return j.data;
};
const existing = (await gql(`{ webhookSubscriptions(first: 50) { edges { node { id topic endpoint { ... on WebhookHttpEndpoint { callbackUrl } } } } } }`)).webhookSubscriptions.edges.map(e => e.node);
for (const topic of ['FULFILLMENTS_CREATE', 'FULFILLMENTS_UPDATE']) {
  if (existing.some(w => w.topic === topic && w.endpoint?.callbackUrl === CALLBACK)) { console.log(`${topic}: already registered`); continue; }
  const d = await gql(`mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id } userErrors { message } } }`,
    { topic, sub: { callbackUrl: CALLBACK, format: 'JSON' } });
  const r = d.webhookSubscriptionCreate;
  console.log(`${topic}:`, r.userErrors.length ? 'ERROR ' + r.userErrors.map(e => e.message).join('; ') : 'registered ' + r.webhookSubscription.id);
}
