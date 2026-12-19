/**
 * GRiD UP Sim Racing — Storefront Catalogue & Filter Controller
 * Renders verified Printify merchandise cards and category filters.
 * Checkout and fulfilment are handled externally by Printify.
 */
(function () {
  'use strict';

  var products = Array.isArray(window.GRIDUP_SHOP_PRODUCTS) ? window.GRIDUP_SHOP_PRODUCTS : [];
  var fallbackStoreUrl = window.GRIDUP_STORE_URL || 'https://grid-up.printify.me/';
  var activeCategory = 'All Merchandise';

  function createProductCard(product, options) {
    var opts = options || {};
    var card = document.createElement('article');
    card.className = 'shop-product-card';

    var mediaLink = document.createElement('a');
    mediaLink.href = product.url || fallbackStoreUrl;
    mediaLink.target = '_blank';
    mediaLink.rel = 'noopener noreferrer';
    mediaLink.className = 'shop-product-media';
    mediaLink.setAttribute('aria-label', product.name + ' — View on Printify (opens in new tab)');

    var img = document.createElement('img');
    img.src = product.image;
    img.alt = product.name;
    img.width = 800;
    img.height = 800;
    img.decoding = 'async';
    img.loading = opts.eager ? 'eager' : 'lazy';
    mediaLink.appendChild(img);

    var body = document.createElement('div');
    body.className = 'shop-product-body';

    var metaRow = document.createElement('div');
    metaRow.className = 'shop-product-meta';

    var catTag = document.createElement('span');
    catTag.className = 'shop-product-category';
    catTag.textContent = product.category;
    metaRow.appendChild(catTag);

    var priceEl = document.createElement('span');
    priceEl.className = 'shop-product-price mono';
    priceEl.textContent = product.priceDisplay || ('$' + Number(product.price || 0).toFixed(2));
    metaRow.appendChild(priceEl);

    var title = document.createElement('h3');
    title.className = 'shop-product-title';
    title.textContent = product.name;

    var desc = document.createElement('p');
    desc.className = 'shop-product-desc';
    desc.textContent = product.description || '';

    var actions = document.createElement('div');
    actions.className = 'shop-product-actions';

    var cta = document.createElement('a');
    cta.href = product.url || fallbackStoreUrl;
    cta.target = '_blank';
    cta.rel = 'noopener noreferrer';
    cta.className = 'btn btn-primary shop-product-btn';
    cta.textContent = 'VIEW PRODUCT';

    var note = document.createElement('span');
    note.className = 'shop-product-external';
    note.textContent = 'Checkout via Printify';

    actions.appendChild(cta);
    actions.appendChild(note);

    body.appendChild(metaRow);
    body.appendChild(title);
    if (product.description) body.appendChild(desc);
    body.appendChild(actions);

    card.appendChild(mediaLink);
    card.appendChild(body);
    return card;
  }

  function renderFeatured() {
    var featuredGrid = document.getElementById('featured-merch-grid');
    if (!featuredGrid) return;
    featuredGrid.innerHTML = '';

    var featured = products.filter(function (p) { return Boolean(p.featured); });
    if (featured.length === 0) featured = products.slice(0, 2);

    featured.forEach(function (product) {
      featuredGrid.appendChild(createProductCard(product, { eager: true }));
    });
  }

  function renderFilters() {
    var filterBar = document.getElementById('shop-category-filters');
    if (!filterBar) return;
    filterBar.innerHTML = '';

    var categories = ['All Merchandise'];
    products.forEach(function (p) {
      if (p.category && categories.indexOf(p.category) === -1) {
        categories.push(p.category);
      }
    });

    categories.forEach(function (cat) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'shop-filter-btn';
      btn.setAttribute('aria-pressed', activeCategory === cat ? 'true' : 'false');
      btn.textContent = cat;
      btn.addEventListener('click', function () {
        activeCategory = cat;
        renderFilters();
        renderCatalogue();
      });
      filterBar.appendChild(btn);
    });
  }

  function renderCatalogue() {
    var grid = document.getElementById('catalogue-grid');
    var countEl = document.getElementById('catalogue-count');
    if (!grid) return;
    grid.innerHTML = '';

    var filtered = activeCategory === 'All Merchandise'
      ? products
      : products.filter(function (p) { return p.category === activeCategory; });

    if (countEl) {
      countEl.textContent = filtered.length + (filtered.length === 1 ? ' item' : ' items');
    }

    filtered.forEach(function (product) {
      grid.appendChild(createProductCard(product, { eager: false }));
    });
  }

  function bindSmoothScroll() {
    var exploreBtn = document.getElementById('explore-collection-btn');
    var target = document.getElementById('catalogue');
    if (!exploreBtn || !target) return;

    exploreBtn.addEventListener('click', function (e) {
      e.preventDefault();
      var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    renderFeatured();
    renderFilters();
    renderCatalogue();
    bindSmoothScroll();
  });
})();
