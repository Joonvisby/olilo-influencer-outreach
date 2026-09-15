#!/bin/zsh
# Pushes .env.shopify values to Vercel project olilo-kit (kit.olilosweet.com). Prints no secrets. Redeploy after.
set -e
cd "$(dirname "$0")/.."
[ -f .env.shopify ] || { echo "Create .env.shopify from .env.shopify.example first"; exit 1; }
get() { grep "^$1=" .env.shopify | cut -d= -f2- | sed 's/[[:space:]]*#.*//' | tr -d '[:space:]'; }
[ -n "$(get KIT_API_KEY)" ] || { echo "KIT_API_KEY is empty — generate one: openssl rand -hex 24"; exit 1; }
for k in SHOPIFY_STORE_DOMAIN SHOPIFY_ADMIN_TOKEN SHOPIFY_API_SECRET SHOPIFY_KIT_VARIANT_ID KIT_API_KEY; do
  printf '%s' "$(get $k)" | vercel env add "$k" production --force $( [[ $k == *TOKEN* || $k == *SECRET* || $k == *KEY* ]] && echo --sensitive )
done
echo "Done. Now: vercel redeploy --prod here, then add KIT_API_KEY as an Apps Script property (see Address to ship/DEPLOY.md)"
