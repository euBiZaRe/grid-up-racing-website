#!/usr/bin/env node
'use strict';

const assert = require('node:assert');
const {
  mapPrintifyProducts,
  renderShopProductsFile
} = require('../scripts/sync-printify.js');

const sample = [
  {
    id: '6b1f461e806926d2f20b514d',
    title: 'GRiD UP Sim Racing Tee',
    description: "<p>Team T's for race days at the track, on the couch or in the sim.</p>",
    tags: ['T-Shirts', 'Apparel'],
    visible: true,
    external: { id: '36097262' },
    variants: [
      { id: 1, price: 2558, is_enabled: true },
      { id: 2, price: 2999, is_enabled: false }
    ],
    images: [
      { src: 'https://images-api.printify.com/front.jpg', is_default: true },
      { src: 'https://images-api.printify.com/back.jpg', is_default: false }
    ]
  },
  {
    id: 'hidden-draft',
    title: 'Draft Hoodie',
    visible: false,
    variants: [{ id: 3, price: 4500, is_enabled: true }],
    images: [{ src: 'https://images-api.printify.com/hoodie.jpg', is_default: true }]
  }
];

const mapped = mapPrintifyProducts(sample);
assert.strictEqual(mapped.length, 1, 'Hidden draft products must be excluded');
assert.strictEqual(mapped[0].id, 'printify-36097262');
assert.strictEqual(mapped[0].category, 'T-Shirts');
assert.strictEqual(mapped[0].price, 25.58);
assert.strictEqual(mapped[0].priceDisplay, '$25.58');
assert.strictEqual(mapped[0].url, 'https://grid-up.printify.me/product/36097262');
assert.strictEqual(mapped[0].image, 'https://images-api.printify.com/front.jpg');
assert.strictEqual(mapped[0].secondaryImage, 'https://images-api.printify.com/back.jpg');
assert.strictEqual(mapped[0].featured, true);

const rendered = renderShopProductsFile(mapped);
assert(rendered.includes('window.GRIDUP_SHOP_PRODUCTS ='));
assert(rendered.includes('https://grid-up.printify.me/product/36097262'));

console.log('test_sync_printify.js: all assertions passed');
