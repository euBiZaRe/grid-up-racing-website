#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const API_BASE = 'https://api.printify.com/v1';
const USER_AGENT = 'GRIDUP-Printify-Sync/1.0';
const DEFAULT_STORE_URL = 'https://grid-up.printify.me/';
const OUTPUT_PATH = path.resolve(__dirname, '..', 'js', 'shop-products.js');

function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function inferCategory(product) {
  const tags = Array.isArray(product.tags) ? product.tags.map((t) => String(t).toLowerCase()) : [];
  const title = String(product.title || '').toLowerCase();
  const haystack = `${tags.join(' ')} ${title}`;

  if (/\b(hoodie|sweatshirt|pullover|fleece)\b/.test(haystack)) return 'Hoodies';
  if (/\b(t-shirt|tshirt|tee|shirt)\b/.test(haystack)) return 'T-Shirts';
  if (/\b(jacket|windbreaker|vest)\b/.test(haystack)) return 'Jackets';
  if (/\b(hat|cap|beanie|headwear)\b/.test(haystack)) return 'Headwear';
  if (/\b(sticker|decal)\b/.test(haystack)) return 'Stickers';
  if (/\b(mug|tumbler|bottle|drinkware)\b/.test(haystack)) return 'Drinkware';
  if (/\b(mousepad|desk\s?mat|bag|tote|backpack|phone\s?case|accessory|accessories)\b/.test(haystack)) {
    return 'Accessories';
  }
  return 'Apparel';
}

function resolveProductUrl(product, storeUrl) {
  const base = (storeUrl || DEFAULT_STORE_URL).replace(/\/+$/, '');
  const handle = product.external && product.external.handle ? String(product.external.handle).trim() : '';
  const externalId = product.external && product.external.id ? String(product.external.id).trim() : '';

  if (/^https?:\/\//i.test(handle)) return handle;
  if (externalId) return `${base}/product/${externalId}`;
  return `${base}/`;
}

function mapPrintifyProducts(rawProducts, storeUrl = DEFAULT_STORE_URL) {
  const visible = (Array.isArray(rawProducts) ? rawProducts : []).filter((product) => {
    if (!product || product.visible === false) return false;
    const enabledVariants = Array.isArray(product.variants)
      ? product.variants.filter((v) => v && v.is_enabled)
      : [];
    return enabledVariants.length > 0;
  });

  const hasExplicitFeatured = visible.some(
    (p) => Array.isArray(p.tags) && p.tags.some((t) => String(t).toLowerCase() === 'featured')
  );

  return visible.map((product, index) => {
    const enabledVariants = product.variants.filter((v) => v && v.is_enabled && Number.isFinite(v.price));
    const minPriceCents = enabledVariants.reduce(
      (min, v) => (v.price < min ? v.price : min),
      enabledVariants[0] ? enabledVariants[0].price : 0
    );
    const price = Number((minPriceCents / 100).toFixed(2));

    const images = Array.isArray(product.images) ? product.images.filter((img) => img && img.src) : [];
    const defaultImg = images.find((img) => img.is_default) || images[0];
    const secondaryImg = images.find((img) => img.src && (!defaultImg || img.src !== defaultImg.src));

    const externalId = product.external && product.external.id ? String(product.external.id).trim() : '';
    const id = externalId ? `printify-${externalId}` : `printify-${product.id}`;

    const isTaggedFeatured =
      Array.isArray(product.tags) && product.tags.some((t) => String(t).toLowerCase() === 'featured');

    const item = {
      id,
      name: String(product.title || 'GRiD UP Merchandise').trim(),
      category: inferCategory(product),
      price,
      currency: 'USD',
      priceDisplay: `$${price.toFixed(2)}`,
      image: defaultImg ? defaultImg.src : '',
      description: stripHtml(product.description).slice(0, 220),
      url: resolveProductUrl(product, storeUrl),
      featured: hasExplicitFeatured ? isTaggedFeatured : index < 2
    };

    if (secondaryImg && secondaryImg.src) {
      item.secondaryImage = secondaryImg.src;
    }

    return item;
  });
}

function renderShopProductsFile(products, storeUrl = DEFAULT_STORE_URL) {
  const serialized = JSON.stringify(products, null, 2)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n')
    .trimStart();

  return `/**
 * GRiD UP Sim Racing — Verified Merchandise Catalogue
 * Storefront hosted securely on Printify: ${storeUrl}
 * Auto-synced from Printify by .github/workflows/sync-printify.yml
 */
(function () {
  'use strict';

  window.GRIDUP_STORE_URL = ${JSON.stringify(storeUrl)};

  window.GRIDUP_SHOP_PRODUCTS = ${serialized};
})();
`;
}

async function fetchJson(url, token) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': USER_AGENT,
      Accept: 'application/json'
    }
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Printify API ${res.status} on ${url}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function resolveShopId(token, configuredShopId) {
  if (configuredShopId) return configuredShopId;
  const shops = await fetchJson(`${API_BASE}/shops.json`, token);
  if (!Array.isArray(shops) || shops.length === 0) {
    throw new Error('No Printify shops found for this API token.');
  }
  const popUp = shops.find((s) => s.sales_channel === 'printify_pop_up');
  return String((popUp || shops[0]).id);
}

async function fetchAllProducts(token, shopId) {
  const all = [];
  let page = 1;
  let lastPage = 1;

  do {
    const payload = await fetchJson(`${API_BASE}/shops/${shopId}/products.json?page=${page}&limit=50`, token);
    const items = Array.isArray(payload.data) ? payload.data : [];
    all.push(...items);
    lastPage = Number(payload.last_page || page);
    page += 1;
  } while (page <= lastPage);

  return all;
}

async function main() {
  const token = process.env.PRINTIFY_API_TOKEN;
  if (!token) {
    console.error('Error: PRINTIFY_API_TOKEN environment variable is required.');
    process.exit(1);
  }

  const storeUrl = process.env.GRIDUP_STORE_URL || DEFAULT_STORE_URL;
  const shopId = await resolveShopId(token, process.env.PRINTIFY_SHOP_ID);
  const rawProducts = await fetchAllProducts(token, shopId);
  const mapped = mapPrintifyProducts(rawProducts, storeUrl);
  const output = renderShopProductsFile(mapped, storeUrl);

  const existing = fs.existsSync(OUTPUT_PATH) ? fs.readFileSync(OUTPUT_PATH, 'utf8') : '';
  if (existing === output) {
    console.log(`No changes (${mapped.length} products in Printify shop ${shopId}).`);
    return;
  }

  fs.writeFileSync(OUTPUT_PATH, output, 'utf8');
  console.log(`Updated ${OUTPUT_PATH} with ${mapped.length} visible product(s) from shop ${shopId}.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = {
  stripHtml,
  inferCategory,
  resolveProductUrl,
  mapPrintifyProducts,
  renderShopProductsFile
};
