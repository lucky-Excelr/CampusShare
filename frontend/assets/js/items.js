/**
 * Handles Dashboard, Explore, Categories, Item Details, List Item, and My Listings pages.
 */
import {
  supabase,
  PLACEHOLDER_IMG,
  assetUrl,
  escapeHtml,
  formatCurrency,
  formatDateTime,
  statusBadgeClass,
  formatAvailabilityLabel,
  showToast,
  setButtonLoading,
  showFieldErrors,
  initStudentShell,
  renderItemCard,
  renderSkeletonGrid,
  uploadImageToBucket,
  validateProductImageFile,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;
  const user = await initStudentShell(page);
  if (!user) return;

  if (page === 'dashboard') await initDashboard(user);
  if (page === 'explore') await initExplore();
  if (page === 'categories') await initCategoriesPage();
  if (page === 'item-details') await initItemDetails(user);
  if (page === 'list-item') await initListItemForm(user);
  if (page === 'my-listings') await initMyListings(user);
});

function subscribeItemCardsRealtime() {
  if (window._campusItemCardsRealtime) return;
  window._campusItemCardsRealtime = supabase
    .channel('public-items-availability')
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'items' },
      (payload) => {
        const updated = payload.new;
        if (!updated?.id) return;
        const label = formatAvailabilityLabel(updated.status);
        document.querySelectorAll(`.item-card[data-item-id="${updated.id}"] .item-card-badge, .card[data-item-id="${updated.id}"] .item-card-badge`).forEach((badge) => {
          badge.className = `badge ${statusBadgeClass(updated.status)} item-card-badge`;
          badge.textContent = label;
        });
      }
    )
    .subscribe();
}
function normalizeItemCard(row) {
  const imgs = Array.isArray(row.item_images) ? [...row.item_images] : [];
  imgs.sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.id - b.id);
  return {
    ...row,
    category_name: row.categories?.name || row.category_name || 'Item',
    owner_name: row.users?.full_name || row.owner_name || '',
    primary_image: imgs[0]?.image_path || row.primary_image || null,
  };
}

async function initDashboard(user) {
  const welcome = document.getElementById('welcome-heading');
  if (welcome) {
    welcome.textContent = `Hi ${user.full_name.split(' ')[0]}, what do you need today?`;
  }

  // Load categories
  const catMount = document.getElementById('dashboard-categories');
  try {
    const { data, error } = await supabase.rpc('get_categories_with_counts');
    if (error) throw error;
    const topCats = (data?.categories || []).filter((c) => !c.parent_id);
    catMount.innerHTML = `<a href="explore.html" class="category-chip active">All Items</a>` +
      topCats.map((c) => `<a href="explore.html?category_id=${c.id}" class="category-chip">${escapeHtml(c.name)}</a>`).join('');
  } catch {
    catMount.innerHTML = '';
  }

  // Load Recent, Popular & All Items (including Unavailable / booked items)
  const recentEl = document.getElementById('recent-grid');
  const popularEl = document.getElementById('popular-grid');
  const allEl = document.getElementById('all-items-grid');
  recentEl.innerHTML = renderSkeletonGrid(4);
  popularEl.innerHTML = renderSkeletonGrid(4);
  if (allEl) allEl.innerHTML = renderSkeletonGrid(4);

  try {
    let allItems = [];
    const { data: rpcData, error: rpcErr } = await supabase.rpc('list_dashboard_items');
    if (!rpcErr && Array.isArray(rpcData?.items)) {
      allItems = rpcData.items.map((r) => ({
        ...r,
        status: r.computed_availability || r.status,
      }));
    } else {
      const selectCols = `
        *,
        categories(name),
        users!items_owner_id_fkey(full_name, verification_status, is_blocked),
        item_images(id, image_path, is_primary)
      `;
      const { data: fallbackRows, error: fbErr } = await supabase
        .from('items')
        .select(selectCols)
        .not('status', 'in', '("Paused","Removed")')
        .eq('users.is_blocked', false)
        .eq('users.verification_status', 'Verified')
        .order('created_at', { ascending: false });
      if (fbErr) throw fbErr;
      allItems = (fallbackRows || [])
        .filter((r) => r.users && !r.users.is_blocked && r.users.verification_status === 'Verified')
        .map(normalizeItemCard);
    }

    const recentList = allItems.slice(0, 8);
    const popularList = [...allItems]
      .sort((a, b) => (Number(b.rental_count || 0) - Number(a.rental_count || 0)) || (Number(b.rating_avg || 0) - Number(a.rating_avg || 0)))
      .slice(0, 8);

    const renderSection = (el, list, emptyMsg) => {
      if (!el) return;
      if (!list || list.length === 0) {
        el.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>${emptyMsg}</p></div>`;
        return;
      }
      el.innerHTML = list.map((item) => renderItemCard(item, { showAvailabilityBadge: true })).join('');
    };

    renderSection(recentEl, recentList, 'No items listed yet. Be the first!');
    renderSection(popularEl, popularList, 'No popular items yet.');
    renderSection(allEl, allItems, 'No items listed yet. Be the first!');
    subscribeItemCardsRealtime();
    if (!window._campusDashboardBookingsRealtime) {
      window._campusDashboardBookingsRealtime = supabase
        .channel('dashboard-bookings-availability')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, () => {
          initDashboard(user);
        })
        .subscribe();
    }
    if (!window._campusDashboardFocusSync) {
      window._campusDashboardFocusSync = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          initDashboard(user);
        }
      });
    }
  } catch (err) {
    recentEl.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p><button class="btn btn-secondary btn-sm" onclick="location.reload()">Try again</button></div>`;
    popularEl.innerHTML = '';
    if (allEl) allEl.innerHTML = '';
  }

  // Load Required Item Board preview (only shown when open requests exist)
  const reqSection = document.getElementById('requests-preview-section');
  const reqMount = document.getElementById('requests-preview');
  try {
    const { data: reqData, error: reqErr } = await supabase.rpc('list_required_requests', {
      p_q: '',
      p_status: '',
      p_mine: false,
      p_limit: 4,
    });
    if (reqErr) throw reqErr;
    const reqs = reqData?.requests || [];
    if (reqs.length === 0) {
      if (reqSection) reqSection.classList.add('hidden');
      reqMount.innerHTML = '';
    } else {
      if (reqSection) reqSection.classList.remove('hidden');
      reqMount.innerHTML = reqs.map((r) => `
        <a href="request-details.html?id=${r.id}" class="card" style="text-decoration:none;color:inherit;">
          <div class="flex-between mb-2">
            <span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span>
            <span class="text-small text-muted">${r.offer_count} offers</span>
          </div>
          <h3 class="mb-2">${escapeHtml(r.item_name)}</h3>
          <p class="text-small text-secondary">${escapeHtml(r.description.slice(0, 80))}${r.description.length > 80 ? '...' : ''}</p>
          <div class="text-price">Budget ${formatCurrency(r.budget_amount)} / ${escapeHtml(r.budget_unit)}</div>
        </a>
      `).join('');
    }
  } catch {
    if (reqSection) reqSection.classList.add('hidden');
    reqMount.innerHTML = '';
  }
}

async function initExplore() {
  const params = new URLSearchParams(window.location.search);
  let selectedCatId = Number(params.get('category_id') || 0);
  let allCategories = [];
  const form = document.getElementById('explore-filter-form');
  const qInput = document.getElementById('explore-q');
  const sortSelect = document.getElementById('sort');
  const resultsEl = document.getElementById('explore-results');
  const catStrip = document.getElementById('explore-categories');

  if (params.get('q')) qInput.value = params.get('q');
  if (params.get('sort')) sortSelect.value = params.get('sort');

  const loadCats = async () => {
    try {
      const { data, error } = await supabase.rpc('get_categories_with_counts');
      if (error) throw error;
      allCategories = data?.categories || [];
      const topCats = allCategories.filter((c) => !c.parent_id);
      catStrip.innerHTML = `
        <button type="button" class="category-chip ${selectedCatId === 0 ? 'active' : ''}" data-cat="0">All</button>
        ${topCats.map((c) => `
          <button type="button" class="category-chip ${selectedCatId === Number(c.id) ? 'active' : ''}" data-cat="${c.id}">
            ${escapeHtml(c.name)}
          </button>
        `).join('')}
      `;
      catStrip.querySelectorAll('.category-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedCatId = Number(btn.dataset.cat);
          catStrip.querySelectorAll('.category-chip').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          runSearch();
        });
      });
    } catch {
      catStrip.innerHTML = '';
    }
  };

  const runSearch = async () => {
    resultsEl.innerHTML = renderSkeletonGrid(8);
    const q = qInput.value.trim();
    const minPrice = document.getElementById('min_price').value;
    const maxPrice = document.getElementById('max_price').value;
    const sort = sortSelect.value;

    try {
      let query = supabase
        .from('items')
        .select(`
          *,
          categories(id, name, parent_id),
          users!items_owner_id_fkey(full_name, verification_status, is_blocked),
          item_images(id, image_path, is_primary)
        `)
        .in('status', ['Available', 'Unavailable', 'Rented']);

      if (selectedCatId > 0) {
        const childIds = allCategories
          .filter((c) => Number(c.parent_id) === selectedCatId)
          .map((c) => Number(c.id));
        query = query.in('category_id', [selectedCatId, ...childIds]);
      }

      if (minPrice !== '' && !Number.isNaN(Number(minPrice))) {
        query = query.gte('price_per_day', Number(minPrice));
      }
      if (maxPrice !== '' && !Number.isNaN(Number(maxPrice))) {
        query = query.lte('price_per_day', Number(maxPrice));
      }

      if (sort === 'price_asc') {
        query = query.order('price_per_day', { ascending: true });
      } else if (sort === 'price_desc') {
        query = query.order('price_per_day', { ascending: false });
      } else if (sort === 'popular') {
        query = query.order('rental_count', { ascending: false }).order('rating_avg', { ascending: false });
      } else {
        query = query.order('created_at', { ascending: false });
      }

      const { data, error } = await query.limit(100);
      if (error) throw error;

      let items = (data || [])
        .filter((r) => r.users && !r.users.is_blocked && r.users.verification_status === 'Verified')
        .map(normalizeItemCard);

      if (q !== '') {
        const needle = q.toLowerCase();
        items = items.filter((item) =>
          (item.name || '').toLowerCase().includes(needle) ||
          (item.description || '').toLowerCase().includes(needle) ||
          (item.category_name || '').toLowerCase().includes(needle) ||
          (item.pickup_location || '').toLowerCase().includes(needle)
        );
      }

      if (items.length === 0) {
        resultsEl.innerHTML = `
          <div class="empty-state" style="grid-column:1/-1;">
            <h3>No matching items found</h3>
            <p class="mt-2">Try clearing filters or post on the Required Item Board so owners can send you offers.</p>
            <a href="required-items.html" class="btn btn-accent btn-sm">Post on Required Item Board</a>
          </div>
        `;
        return;
      }
      resultsEl.innerHTML = items.slice(0, 60).map((item) => renderItemCard(item, { showAvailabilityBadge: false })).join('');
      subscribeItemCardsRealtime();
    } catch (err) {
      resultsEl.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    runSearch();
  });

  document.getElementById('reset-filters-btn').addEventListener('click', () => {
    form.reset();
    selectedCatId = 0;
    loadCats();
    runSearch();
  });

  await loadCats();
  await runSearch();
}

const CATEGORY_ICON_PATHS = {
  'Academic Equipment': '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  'Electronics and Technology': '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
  'Tools and Hardware': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  'Daily-use Items': '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  'Other': '<path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/>',
  'Books & Reference': '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  'Drawing Tools & Calculators': '<rect width="16" height="20" x="4" y="2" rx="2"/><line x1="8" x2="16" y1="6" y2="6"/><line x1="16" x2="16" y1="14" y2="18"/><path d="M16 10h.01"/><path d="M12 10h.01"/><path d="M8 10h.01"/><path d="M12 14h.01"/><path d="M8 14h.01"/><path d="M12 18h.01"/><path d="M8 18h.01"/>',
  'Microcontrollers & Kits': '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  'Cameras & Projectors': '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  'Lab & Measuring Tools': '<path d="M6 18h8"/><path d="M3 22h18"/><path d="M14 22a7 7 0 1 0 0-14h-1"/><path d="M9 14h2"/><path d="M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z"/><path d="M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3"/>',
  'Hostel Essentials': '<path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/>',
};

function renderCategoryIcon(name) {
  const inner = CATEGORY_ICON_PATHS[name] || CATEGORY_ICON_PATHS.Other;
  return `
    <span class="category-icon-wrap" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        ${inner}
      </svg>
    </span>
  `;
}

async function initCategoriesPage() {
  const grid = document.getElementById('categories-grid');
  grid.innerHTML = renderSkeletonGrid(4);
  try {
    const { data, error } = await supabase.rpc('get_categories_with_counts');
    if (error) throw error;
    const cats = data?.categories || [];
    grid.innerHTML = cats.map((c) => `
      <a href="explore.html?category_id=${c.id}" class="category-card">
        ${renderCategoryIcon(c.name)}
        <h3 class="category-card-title">${escapeHtml(c.name)}</h3>
        <p class="category-card-count">${c.item_count || 0} available items</p>
      </a>
    `).join('');
  } catch (err) {
    grid.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
  }
}

async function initItemDetails(user) {
  const mount = document.getElementById('item-details-container');
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    mount.innerHTML = '<div class="error-state"><p>No item selected.</p></div>';
    return;
  }

  try {
    const { data, error } = await supabase.rpc('get_item_details', { p_item_id: Number(id) });
    if (error) throw error;

    const { item, images, availability, booked_slots, reviews, is_owner } = data;
    const galleryImgs = images.length > 0 ? images.map((i) => assetUrl(i.image_path)) : [PLACEHOLDER_IMG];
    const isHardLocked = Boolean(item.availability_locked) || ['Paused', 'Removed'].includes(item.status);
    const expectedReturnText = item.expected_return_date ? formatDateTime(item.expected_return_date) : '';

    mount.innerHTML = `
      <div class="two-col-grid">
        <div>
          <div class="gallery-main">
            <img id="main-gallery-img" src="${escapeHtml(galleryImgs[0])}" alt="${escapeHtml(item.name)}" onerror="this.src='${PLACEHOLDER_IMG}'">
          </div>
          <div class="gallery-thumbs">
            ${galleryImgs.map((src, idx) => `
              <button type="button" class="gallery-thumb ${idx === 0 ? 'active' : ''}" data-src="${escapeHtml(src)}">
                <img src="${escapeHtml(src)}" alt="Thumbnail ${idx + 1}" onerror="this.src='${PLACEHOLDER_IMG}'">
              </button>
            `).join('')}
          </div>

          <div class="card mt-4">
            <div class="flex-between mb-2">
              <span class="badge badge-neutral">Condition: ${escapeHtml(item.item_condition)}</span>
            </div>
            <h1>${escapeHtml(item.name)}</h1>
            <p class="text-small text-muted mt-2">${escapeHtml(item.category_name)} · Pickup: ${escapeHtml(item.pickup_location)}</p>
            <p class="mt-3">${escapeHtml(item.description)}</p>
          </div>

          <div class="card mt-4">
            <h3 class="mb-2">Owner</h3>
            <div class="flex-between">
              <div>
                <strong>${escapeHtml(item.owner_name)}</strong>
                <span class="badge badge-success">${escapeHtml(item.owner_verified)}</span>
                <p class="text-small text-muted mt-2">${escapeHtml(item.owner_department)} · Sem ${item.owner_semester} · ★ ${Number(item.owner_rating || 0).toFixed(1)}</p>
              </div>
              <div class="flex-gap">
                ${!is_owner ? `<a href="messages.html?user_id=${item.owner_id}&item_id=${item.id}" class="btn btn-secondary btn-sm">Chat with Owner</a>` : ''}
                <button type="button" id="report-item-btn" class="btn btn-danger btn-sm">Report</button>
              </div>
            </div>
          </div>

          <div class="card mt-4">
            <h3 class="mb-3">Availability &amp; Booked Slots</h3>
            ${availability.map((a) => `<p class="text-small">Available: <strong>${formatDateTime(a.available_from)}</strong> to <strong>${formatDateTime(a.available_to)}</strong></p>`).join('') || '<p class="text-small text-muted">Standard campus hours</p>'}
            ${booked_slots.length > 0 ? `
              <p class="text-small text-muted mt-2">Already booked dates:</p>
              ${booked_slots.map((b) => `<div class="badge badge-warning mb-2">${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</div>`).join(' ')}
            ` : '<p class="text-small text-muted">No upcoming bookings yet.</p>'}
          </div>

          <div class="card mt-4">
            <h3 class="mb-3">Verified Rental Reviews (${reviews.length})</h3>
            ${reviews.length === 0 ? '<p class="text-small text-muted">No reviews yet.</p>' : reviews.map((r) => `
              <div style="border-bottom:1px solid var(--border);padding:10px 0;">
                <div class="flex-between">
                  <strong>${escapeHtml(r.reviewer_name)}</strong>
                  <span class="badge badge-success">★ ${r.overall_rating}/5 · Verified Rental</span>
                </div>
                <p class="mt-2 text-small">${escapeHtml(r.comment || '')}</p>
              </div>
            `).join('')}
          </div>
        </div>

        <aside class="card" style="position:sticky;top:84px;">
          <h2>Rental Pricing</h2>
          <div class="mt-2">
            <span class="text-price" style="font-size:24px;">${formatCurrency(item.price_per_day)}</span>
            <span class="text-muted"> / day</span>
            ${item.price_per_hour ? `<div class="text-small text-muted">or ${formatCurrency(item.price_per_hour)} / hour (under 24 hrs)</div>` : ''}
          </div>

          ${is_owner ? `
            <div class="alert alert-info mt-4">This is your own listing. Manage it from <a href="my-listings.html">My Listings</a>.</div>
          ` : isHardLocked ? `
            <div class="mt-4" style="padding:14px;border-radius:12px;border:1px solid var(--border);background:var(--error-bg);">
              <div class="flex-between mb-2">
                <strong>${escapeHtml(item.name)}</strong>
                <span class="badge ${statusBadgeClass(item.status)}">${escapeHtml(formatAvailabilityLabel(item.status))}</span>
              </div>
              <p class="text-small" style="color:var(--error);font-weight:600;">This product is currently rented and unavailable. Please check back later.</p>
              ${expectedReturnText ? `<p class="text-small text-muted mt-2">Expected return date: <strong>${escapeHtml(expectedReturnText)}</strong></p>` : ''}
              <button type="button" id="book-now-btn" class="btn btn-secondary btn-full mt-3" disabled>
                Rent Now (Unavailable)
              </button>
            </div>
          ` : `
            <form id="booking-request-form" class="mt-4">
              <div class="form-group">
                <label class="form-label" for="start_time">Pickup Date &amp; Time</label>
                <input class="input" type="datetime-local" id="start_time" name="start_time" required>
                <div class="field-error" data-error-for="start_time"></div>
              </div>
              <div class="form-group">
                <label class="form-label" for="end_time">Return Date &amp; Time</label>
                <input class="input" type="datetime-local" id="end_time" name="end_time" required>
                <div class="field-error" data-error-for="end_time"></div>
              </div>

              <div id="selected-period-status" class="mb-3"></div>

              <div class="price-breakdown">
                <div class="price-row"><span>Estimated Rent (<span id="calc-duration">—</span>)</span><span id="calc-rent">₹0</span></div>
                <div class="price-row"><span>Refundable Security Deposit</span><span id="calc-deposit">${formatCurrency(item.deposit_amount)}</span></div>
                <div class="price-row"><span>Additional Charges</span><span id="calc-extra">${formatCurrency(item.extra_charges)}</span></div>
                <div class="price-row total"><span>Estimated Total</span><span id="calc-total">${formatCurrency(Number(item.deposit_amount) + Number(item.extra_charges))}</span></div>
              </div>

              <button type="submit" id="book-now-btn" class="btn btn-accent btn-full">
                Rent Now
              </button>
              <p class="text-small text-muted mt-2">No delivery — campus meetup at ${escapeHtml(item.pickup_location)}.</p>
            </form>
          `}
        </aside>
      </div>
    `;

    // Gallery thumbnail switching
    mount.querySelectorAll('.gallery-thumb').forEach((thumb) => {
      thumb.addEventListener('click', () => {
        document.getElementById('main-gallery-img').src = thumb.dataset.src;
        mount.querySelectorAll('.gallery-thumb').forEach((t) => t.classList.remove('active'));
        thumb.classList.add('active');
      });
    });

    // Live price calculation preview + selected date-range overlap check
    const startInput = document.getElementById('start_time');
    const endInput = document.getElementById('end_time');
    const periodStatusEl = document.getElementById('selected-period-status');
    const bookNowBtn = document.getElementById('book-now-btn');
    if (startInput && endInput) {
      const updatePreview = () => {
        if (!startInput.value || !endInput.value) {
          if (periodStatusEl) periodStatusEl.innerHTML = '';
          if (bookNowBtn) bookNowBtn.disabled = false;
          return;
        }
        const s = new Date(startInput.value).getTime();
        const e = new Date(endInput.value).getTime();
        if (e <= s) {
          if (periodStatusEl) periodStatusEl.innerHTML = '';
          return;
        }

        const overlaps = booked_slots.some((b) => {
          const bs = new Date(b.start_time).getTime();
          const be = new Date(b.end_time).getTime();
          return bs < e && be > s;
        });

        if (periodStatusEl && bookNowBtn) {
          if (overlaps) {
            periodStatusEl.innerHTML = `
              <div class="flex-gap" style="padding:8px 10px;border-radius:8px;background:var(--error-bg);border:1px solid #FCA5A5;">
                <span class="badge badge-unavailable">UNAVAILABLE</span>
                <span class="text-small" style="color:var(--error);">This item is already booked for those dates. Try another time.</span>
              </div>
            `;
            bookNowBtn.disabled = true;
          } else {
            periodStatusEl.innerHTML = `
              <div class="flex-gap" style="padding:8px 10px;border-radius:8px;background:var(--success-bg);border:1px solid #86EFAC;">
                <span class="badge badge-available">AVAILABLE</span>
                <span class="text-small" style="color:var(--success);">Selected dates are available for booking.</span>
              </div>
            `;
            bookNowBtn.disabled = false;
          }
        }

        const hours = (e - s) / 3600000;
        let rent = 0;
        let label = '';
        if (hours < 24 && item.price_per_hour && Number(item.price_per_hour) > 0) {
          const h = Math.ceil(hours);
          rent = h * Number(item.price_per_hour);
          label = `${h} hr${h > 1 ? 's' : ''}`;
        } else {
          const d = Math.max(1, Math.ceil(hours / 24));
          rent = d * Number(item.price_per_day);
          label = `${d} day${d > 1 ? 's' : ''}`;
        }
        const total = rent + Number(item.deposit_amount) + Number(item.extra_charges);
        document.getElementById('calc-duration').textContent = label;
        document.getElementById('calc-rent').textContent = formatCurrency(rent);
        document.getElementById('calc-total').textContent = formatCurrency(total);
      };
      startInput.addEventListener('change', updatePreview);
      endInput.addEventListener('change', updatePreview);

      document.getElementById('booking-request-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const btn = document.getElementById('book-now-btn');
        showFieldErrors(ev.target, {});
        setButtonLoading(btn, true, 'Sending request...');
        try {
          const startIso = new Date(startInput.value).toISOString();
          const endIso = new Date(endInput.value).toISOString();
          const { data: bRes, error: bErr } = await supabase.rpc('create_booking', {
            p_item_id: Number(item.id),
            p_start_time: startIso,
            p_end_time: endIso,
          });
          if (bErr) throw bErr;
          showToast('Booking request sent to the owner!');
          window.location.href = `booking-details.html?id=${bRes.booking_id}`;
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          setButtonLoading(btn, false);
        }
      });
    }

    const reportBtn = document.getElementById('report-item-btn');
    if (reportBtn) {
      reportBtn.addEventListener('click', async () => {
        const reason = prompt('Reason for reporting this listing:');
        if (!reason || reason.trim().length < 3) return;
        const details = prompt('Brief details:') || reason;
        try {
          const { error: repErr } = await supabase.from('reports').insert({
            reporter_id: user.id,
            target_type: 'item',
            target_id: Number(item.id),
            reason: reason.trim(),
            details: details.trim(),
          });
          if (repErr) throw repErr;
          showToast('Report submitted. The campus admin will review it shortly.');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    if (!window._campusItemDetailRealtime) {
      window._campusItemDetailRealtime = supabase
        .channel(`item-detail-${item.id}`)
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'items', filter: `id=eq.${item.id}` },
          () => {
            initItemDetails(user);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'bookings', filter: `item_id=eq.${item.id}` },
          () => {
            initItemDetails(user);
          }
        )
        .subscribe();
    }
  } catch (err) {
    mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }
}

async function initListItemForm(user) {
  const catSelect = document.getElementById('category_id');
  try {
    const { data, error } = await supabase.rpc('get_categories_with_counts');
    if (error) throw error;
    catSelect.innerHTML = '<option value="">Select category</option>' +
      (data?.categories || []).map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  } catch {
    catSelect.innerHTML = '<option value="5">Other</option>';
  }

  // Default availability: now to +30 days
  const now = new Date();
  const future = new Date(Date.now() + 30 * 86400000);
  const toLocal = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  document.getElementById('available_from').value = toLocal(now);
  document.getElementById('available_to').value = toLocal(future);

  const photosInput = document.getElementById('photos');
  const previewGrid = document.getElementById('photo-preview-grid');
  const validateSelectedPhotos = () => {
    const selected = Array.from(photosInput.files || []).slice(0, 5);
    for (const file of selected) {
      const errMsg = validateProductImageFile(file);
      if (errMsg) return errMsg;
    }
    return null;
  };

  photosInput.addEventListener('change', () => {
    previewGrid.innerHTML = '';
    const photoErrEl = form?.querySelector('[data-error-for="photos"]');
    if (photoErrEl) photoErrEl.textContent = '';

    const errMsg = validateSelectedPhotos();
    if (errMsg) {
      if (photoErrEl) photoErrEl.textContent = errMsg;
      showToast(errMsg, 'error');
      photosInput.value = '';
      return;
    }

    Array.from(photosInput.files).slice(0, 5).forEach((file) => {
      const url = URL.createObjectURL(file);
      const sizeKb = Math.max(1, Math.round(file.size / 1024));
      previewGrid.innerHTML += `<div class="preview-thumb" title="${escapeHtml(file.name)} (${sizeKb} KB)"><img src="${url}" alt="Preview"></div>`;
    });
  });

  const form = document.getElementById('list-item-form');
  if (!user.upi_id) {
    const alertEl = document.getElementById('list-item-alert');
    if (alertEl) {
      alertEl.innerHTML = '<div class="alert alert-warning"><div><strong>UPI ID Required:</strong> Please add your UPI ID in <a href="profile.html#edit-profile-form">My Profile</a> before listing items so renters can pay you via UPI.</div></div>';
    }
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('list-item-submit');
    const alertBox = document.getElementById('list-item-alert');
    alertBox.innerHTML = '';
    showFieldErrors(form, {});

    if (user.role !== 'admin' && user.verification_status !== 'Verified') {
      alertBox.innerHTML = '<div class="alert alert-error">Only verified students can create listings. Please wait for admin verification.</div>';
      return;
    }
    if (!user.upi_id) {
      alertBox.innerHTML = '<div class="alert alert-error">Please add your UPI ID in <a href="profile.html#edit-profile-form">Profile Settings</a> before listing an item.</div>';
      return;
    }

    const name = form.name.value.trim();
    const category_id = Number(form.category_id.value || 0);
    const description = form.description.value.trim();
    const item_condition = form.item_condition.value || 'Good';
    const price_per_hour = form.price_per_hour.value;
    const price_per_day = form.price_per_day.value;
    const deposit_amount = form.deposit_amount.value || '0';
    const extra_charges = form.extra_charges.value || '0';
    const replacement_value = form.replacement_value.value;
    const pickup_location = form.pickup_location.value.trim();
    const available_from = form.available_from.value;
    const available_to = form.available_to.value;

    const errors = {};
    if (name.length < 3) errors.name = 'Item name must be at least 3 characters.';
    if (category_id <= 0) errors.category_id = 'Please select a category.';
    if (description.length < 10) errors.description = 'Please provide a short description (at least 10 characters).';
    if (price_per_day === '' || Number(price_per_day) < 0) errors.price_per_day = 'Price per day must be 0 or greater.';
    if (price_per_hour !== '' && Number(price_per_hour) < 0) errors.price_per_hour = 'Price per hour must be 0 or greater.';
    if (Number(deposit_amount) < 0) errors.deposit_amount = 'Deposit must be 0 or greater.';
    if (pickup_location.length < 3) errors.pickup_location = 'Please specify a campus pickup location.';
    if (!available_from || !available_to || new Date(available_to) <= new Date(available_from)) {
      errors.available_to = 'Available-to date must be after available-from date.';
    }
    const photoValidationError = validateSelectedPhotos();
    if (photoValidationError) {
      errors.photos = photoValidationError;
    }

    if (Object.keys(errors).length > 0) {
      showFieldErrors(form, errors);
      alertBox.innerHTML = '<div class="alert alert-error">Please fix the highlighted fields.</div>';
      return;
    }

    setButtonLoading(btn, true, 'Publishing...');
    try {
      const { data: created, error: insErr } = await supabase
        .from('items')
        .insert({
          owner_id: user.id,
          category_id,
          name,
          description,
          item_condition,
          price_per_hour: price_per_hour !== '' ? Number(Number(price_per_hour).toFixed(2)) : null,
          price_per_day: Number(Number(price_per_day).toFixed(2)),
          deposit_amount: Number(Number(deposit_amount).toFixed(2)),
          extra_charges: Number(Number(extra_charges).toFixed(2)),
          replacement_value: replacement_value !== '' ? Number(Number(replacement_value).toFixed(2)) : null,
          pickup_location,
          status: 'Available',
        })
        .select('id')
        .single();

      if (insErr) throw insErr;

      const { error: availErr } = await supabase.from('item_availability').insert({
        item_id: created.id,
        available_from: new Date(available_from).toISOString(),
        available_to: new Date(available_to).toISOString(),
      });
      if (availErr) throw availErr;

      const files = Array.from(photosInput.files || []).slice(0, 5);
      for (let i = 0; i < files.length; i += 1) {
        const uploadedPath = await uploadImageToBucket('item-images', user.auth_user_id, files[i]);
        const { error: imgErr } = await supabase.from('item_images').insert({
          item_id: created.id,
          image_path: uploadedPath,
          is_primary: i === 0,
        });
        if (imgErr) throw imgErr;
      }

      showToast('Item listed!');
      window.location.href = `item-details.html?id=${created.id}`;
    } catch (err) {
      alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    } finally {
      setButtonLoading(btn, false);
    }
  });
}

async function initMyListings(user) {
  const statsEl = document.getElementById('owner-stats');
  const gridEl = document.getElementById('my-listings-grid');
  gridEl.innerHTML = renderSkeletonGrid(4);

  try {
    const [statsRes, itemsRes, bookingsRes] = await Promise.all([
      supabase.rpc('get_owner_stats'),
      supabase
        .from('items')
        .select('*, categories(name), item_images(id, image_path, is_primary)')
        .eq('owner_id', user.id)
        .neq('status', 'Removed')
        .order('created_at', { ascending: false }),
      supabase
        .from('bookings')
        .select('id, item_id, status, start_time, end_time, borrower:users!bookings_borrower_id_fkey(full_name, usn)')
        .eq('owner_id', user.id)
        .in('status', ['Confirmed', 'Active', 'Extension Requested', 'Return Requested'])
        .gt('end_time', new Date().toISOString())
        .order('start_time', { ascending: true }),
    ]);

    if (statsRes.error) throw statsRes.error;
    if (itemsRes.error) throw itemsRes.error;

    const activeBookingByItem = new Map();
    (bookingsRes.data || []).forEach((b) => {
      if (!activeBookingByItem.has(Number(b.item_id))) {
        activeBookingByItem.set(Number(b.item_id), b);
      }
    });

    const s = statsRes.data || {};
    statsEl.innerHTML = `
      <div class="card"><div class="text-small text-muted">Total Earnings</div><div class="text-price" style="font-size:22px;">${formatCurrency(s.total_earnings || 0)}</div></div>
      <div class="card"><div class="text-small text-muted">Active Rentals</div><div class="text-price" style="font-size:22px;">${s.active_rentals || 0}</div></div>
      <div class="card"><div class="text-small text-muted">Completed Rentals</div><div class="text-price" style="font-size:22px;">${s.completed_rentals || 0}</div></div>
    `;

    const items = (itemsRes.data || []).map(normalizeItemCard);
    if (items.length === 0) {
      gridEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>You haven't listed any items yet.</p><a href="list-item.html" class="btn btn-accent btn-sm">List Your First Item</a></div>`;
      return;
    }

    gridEl.innerHTML = items.map((item) => {
      const activeBooking = activeBookingByItem.get(Number(item.id));
      const effectiveStatus = (['Unavailable', 'Rented'].includes(item.status) || activeBooking)
        ? 'Unavailable'
        : item.status;
      const isRentedOrUnavailable = effectiveStatus === 'Unavailable';
      return `
      <div class="card" data-item-id="${item.id}">
        <div class="item-card-media" style="border-radius:12px;margin-bottom:12px;">
          <img src="${escapeHtml(assetUrl(item.primary_image))}" alt="${escapeHtml(item.name)}" onerror="this.src='${PLACEHOLDER_IMG}'">
          <span class="badge ${statusBadgeClass(effectiveStatus)} item-card-badge">${escapeHtml(formatAvailabilityLabel(effectiveStatus))}</span>
        </div>
        <h3>${escapeHtml(item.name)}</h3>
        <div class="text-price mt-2">${formatCurrency(item.price_per_day)} / day</div>
        <div class="text-small text-muted mb-2">Deposit: ${formatCurrency(item.deposit_amount)}</div>
        ${activeBooking ? `
          <div class="text-small mb-3" style="padding:8px;border-radius:8px;background:var(--bg);border:1px solid var(--border);">
            <div><strong>Current Booking:</strong> <span class="badge ${statusBadgeClass(activeBooking.status)}">${escapeHtml(activeBooking.status)}</span></div>
            <div class="text-muted mt-1">Renter: ${escapeHtml(activeBooking.borrower?.full_name || 'Student')} (${escapeHtml(activeBooking.borrower?.usn || '')})</div>
            <div class="text-muted">${escapeHtml(formatDateTime(activeBooking.start_time))} → ${escapeHtml(formatDateTime(activeBooking.end_time))}</div>
            <a href="booking-details.html?id=${activeBooking.id}" class="text-small">View Booking →</a>
          </div>
        ` : '<div class="mb-3"></div>'}
        <div class="flex-gap">
          <a href="item-details.html?id=${item.id}" class="btn btn-secondary btn-sm">View</a>
          <button type="button" class="btn btn-secondary btn-sm edit-item-btn" data-id="${item.id}">Edit</button>
          ${!isRentedOrUnavailable ? `
            <button type="button" class="btn btn-secondary btn-sm toggle-status-btn" data-id="${item.id}" data-status="${item.status}">
              ${item.status === 'Available' ? 'Pause' : 'Activate'}
            </button>
          ` : ''}
          <button type="button" class="btn btn-danger btn-sm remove-item-btn" data-id="${item.id}">Remove</button>
        </div>
      </div>
    `;
    }).join('');

    subscribeItemCardsRealtime();
    if (!window._campusVendorBookingRealtime) {
      window._campusVendorBookingRealtime = supabase
        .channel(`vendor-bookings-${user.id}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'bookings', filter: `owner_id=eq.${user.id}` },
          () => {
            initMyListings(user);
          }
        )
        .subscribe();
    }

    gridEl.querySelectorAll('.edit-item-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = items.find((x) => Number(x.id) === Number(btn.dataset.id));
        if (!item) return;

        const existingModal = document.getElementById('edit-listing-modal');
        if (existingModal) existingModal.remove();

        const modal = document.createElement('div');
        modal.id = 'edit-listing-modal';
        modal.className = 'modal-backdrop';
        modal.innerHTML = `
          <div class="modal-card">
            <div class="flex-between mb-3">
              <h2>Edit Listing</h2>
              <button type="button" id="close-edit-modal" class="btn btn-secondary btn-sm">Close</button>
            </div>
            <form id="edit-listing-form">
              <div class="form-group">
                <label class="form-label" for="edit_name">Item Name</label>
                <input class="input" type="text" id="edit_name" name="name" value="${escapeHtml(item.name)}" required>
              </div>
              <div class="form-group">
                <label class="form-label" for="edit_desc">Description</label>
                <textarea class="textarea" id="edit_desc" name="description" required>${escapeHtml(item.description || '')}</textarea>
              </div>
              <div class="form-row form-row-2">
                <div class="form-group">
                  <label class="form-label" for="edit_cond">Condition</label>
                  <select class="select" id="edit_cond" name="item_condition">
                    ${['New', 'Like New', 'Good', 'Fair'].map((c) => `<option value="${c}" ${item.item_condition === c ? 'selected' : ''}>${c}</option>`).join('')}
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="edit_loc">Pickup Location</label>
                  <input class="input" type="text" id="edit_loc" name="pickup_location" value="${escapeHtml(item.pickup_location || '')}" required>
                </div>
              </div>
              <div class="form-row form-row-3">
                <div class="form-group">
                  <label class="form-label" for="edit_hr">Price / Hour (₹)</label>
                  <input class="input" type="number" step="0.01" min="0" id="edit_hr" name="price_per_hour" value="${item.price_per_hour != null ? item.price_per_hour : ''}">
                </div>
                <div class="form-group">
                  <label class="form-label" for="edit_day">Price / Day (₹)</label>
                  <input class="input" type="number" step="0.01" min="0" id="edit_day" name="price_per_day" value="${item.price_per_day}" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="edit_dep">Deposit (₹)</label>
                  <input class="input" type="number" step="0.01" min="0" id="edit_dep" name="deposit_amount" value="${item.deposit_amount}" required>
                </div>
              </div>
              <div class="flex-gap">
                <button type="submit" id="save-edit-listing-btn" class="btn btn-primary">Save Changes</button>
                <button type="button" id="cancel-edit-modal" class="btn btn-secondary">Cancel</button>
              </div>
            </form>
          </div>
        `;
        document.body.appendChild(modal);

        const closeModal = () => modal.remove();
        modal.querySelector('#close-edit-modal').addEventListener('click', closeModal);
        modal.querySelector('#cancel-edit-modal').addEventListener('click', closeModal);
        modal.addEventListener('click', (e) => {
          if (e.target === modal) closeModal();
        });

        const editForm = modal.querySelector('#edit-listing-form');
        editForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const saveBtn = modal.querySelector('#save-edit-listing-btn');
          const name = editForm.name.value.trim();
          const description = editForm.description.value.trim();
          const pickup_location = editForm.pickup_location.value.trim();
          const price_per_hour = editForm.price_per_hour.value;
          const price_per_day = Number(editForm.price_per_day.value);
          const deposit_amount = Number(editForm.deposit_amount.value);

          if (name.length < 3 || description.length < 10 || pickup_location.length < 3 || price_per_day < 0 || deposit_amount < 0) {
            showToast('Please enter valid listing details.', 'error');
            return;
          }

          setButtonLoading(saveBtn, true, 'Saving...');
          try {
            const { error } = await supabase
              .from('items')
              .update({
                name,
                description,
                item_condition: editForm.item_condition.value,
                pickup_location,
                price_per_hour: price_per_hour !== '' ? Number(Number(price_per_hour).toFixed(2)) : null,
                price_per_day: Number(price_per_day.toFixed(2)),
                deposit_amount: Number(deposit_amount.toFixed(2)),
              })
              .eq('id', Number(item.id))
              .eq('owner_id', user.id);
            if (error) throw error;
            showToast('Listing updated.');
            closeModal();
            initMyListings(user);
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            setButtonLoading(saveBtn, false);
          }
        });
      });
    });

    gridEl.querySelectorAll('.toggle-status-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextStatus = btn.dataset.status === 'Available' ? 'Paused' : 'Available';
        try {
          const { error } = await supabase
            .from('items')
            .update({ status: nextStatus })
            .eq('id', Number(btn.dataset.id))
            .eq('owner_id', user.id);
          if (error) throw error;
          showToast(`Listing ${nextStatus.toLowerCase()}.`);
          initMyListings(user);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    gridEl.querySelectorAll('.remove-item-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this listing?')) return;
        try {
          const { error } = await supabase
            .from('items')
            .update({ status: 'Removed' })
            .eq('id', Number(btn.dataset.id))
            .eq('owner_id', user.id);
          if (error) throw error;
          showToast('Listing removed.');
          initMyListings(user);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  } catch (err) {
    gridEl.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
  }
}
