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
  renderRequestCardMedia,
  renderSkeletonGrid,
  uploadImageToBucket,
  validateProductImageFile,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;
  const user = await initStudentShell(page, page !== 'dashboard');
  if (!user && page !== 'dashboard') return;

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
    welcome.textContent = user?.full_name
      ? `Hi ${user.full_name.split(' ')[0]}, what do you need today?`
      : 'Welcome to CampusShare';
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
        <div class="card" style="display:flex;flex-direction:column;gap:8px;">
          ${renderRequestCardMedia(r)}
          <h3 style="margin:4px 0 0;"><a href="request-details.html?id=${r.id}" style="color:inherit;text-decoration:none;">${escapeHtml(r.item_name)}</a></h3>
          <div class="text-small text-muted">${escapeHtml(r.category_name || 'Any Category')} · ${r.offer_count} offer(s)</div>
          <p class="text-small text-secondary" style="margin:0;">${escapeHtml(r.description.slice(0, 80))}${r.description.length > 80 ? '...' : ''}</p>
          <div class="text-small text-muted">Requested by ${escapeHtml(r.requester_name || 'Student')}${r.requester_department ? ` (${escapeHtml(r.requester_department)})` : ''}</div>
          <div class="text-price">Budget ${r.budget_min != null && r.budget_max != null ? `${formatCurrency(r.budget_min)} – ${formatCurrency(r.budget_max)}` : ((r.additional_notes || '').match(/Budget Range:\s*(₹\d+\s*–\s*₹\d+)/)?.[1] || formatCurrency(r.budget_amount))}</div>
          <a href="request-details.html?id=${r.id}" class="btn btn-secondary btn-sm btn-full mt-2">View Request</a>
        </div>
      `).join('');
    }
    if (!window._campusHomeReqRealtime) {
      window._campusHomeReqRealtime = supabase
        .channel('home-required-requests-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'required_item_requests' }, () => {
          initDashboard(user);
        })
        .subscribe();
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
  const minInput = document.getElementById('min_price');
  const maxInput = document.getElementById('max_price');
  const sortSelect = document.getElementById('sort');
  const availSelect = document.getElementById('availability_filter');
  const resultsEl = document.getElementById('explore-results');
  const countEl = document.getElementById('explore-results-count');
  const catStrip = document.getElementById('explore-categories');
  const toggleBtn = document.getElementById('explore-filter-toggle-btn');
  const closeBtn = document.getElementById('explore-filter-close-btn');
  const panel = document.getElementById('explore-filter-panel');
  const backdrop = document.getElementById('explore-filter-backdrop');
  const badgeEl = document.getElementById('explore-filter-badge');
  const errEl = document.getElementById('explore-filter-error');

  if (params.get('q')) qInput.value = params.get('q');
  if (params.get('sort') && ['popular', 'price_asc', 'price_desc', 'newest', 'oldest'].includes(params.get('sort'))) {
    sortSelect.value = params.get('sort');
  }

  const updateFilterBadge = () => {
    let count = 0;
    if (selectedCatId > 0) count += 1;
    if (minInput.value.trim() !== '') count += 1;
    if (maxInput.value.trim() !== '') count += 1;
    if (sortSelect.value !== 'popular') count += 1;
    if (availSelect && availSelect.value !== 'all') count += 1;
    if (badgeEl) {
      badgeEl.textContent = String(count);
      badgeEl.classList.toggle('hidden', count === 0);
    }
  };

  const openPanel = () => {
    panel?.classList.remove('hidden');
    if (window.innerWidth < 640) backdrop?.classList.remove('hidden');
    toggleBtn?.setAttribute('aria-expanded', 'true');
  };

  const closePanel = () => {
    panel?.classList.add('hidden');
    backdrop?.classList.add('hidden');
    toggleBtn?.setAttribute('aria-expanded', 'false');
  };

  toggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (panel?.classList.contains('hidden')) openPanel();
    else closePanel();
  });
  closeBtn?.addEventListener('click', closePanel);
  backdrop?.addEventListener('click', closePanel);
  document.addEventListener('click', (e) => {
    if (panel && !panel.classList.contains('hidden') && !panel.contains(e.target) && !toggleBtn?.contains(e.target)) {
      closePanel();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePanel();
  });

  const validatePriceRange = () => {
    if (errEl) errEl.textContent = '';
    const minStr = minInput.value.trim();
    const maxStr = maxInput.value.trim();
    const minVal = minStr === '' ? null : Number(minStr);
    const maxVal = maxStr === '' ? null : Number(maxStr);
    if (minVal !== null && (Number.isNaN(minVal) || minVal < 0)) {
      if (errEl) errEl.textContent = 'Minimum price must be a non-negative number.';
      return false;
    }
    if (maxVal !== null && (Number.isNaN(maxVal) || maxVal < 0)) {
      if (errEl) errEl.textContent = 'Maximum price must be a non-negative number.';
      return false;
    }
    if (minVal !== null && maxVal !== null && minVal > maxVal) {
      if (errEl) errEl.textContent = 'Minimum price cannot exceed maximum price.';
      return false;
    }
    return true;
  };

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
        });
      });
    } catch {
      catStrip.innerHTML = '';
    }
  };

  const runSearch = async () => {
    if (!validatePriceRange()) return;
    updateFilterBadge();
    resultsEl.innerHTML = renderSkeletonGrid(8);
    const q = qInput.value.trim();
    const minPrice = minInput.value.trim();
    const maxPrice = maxInput.value.trim();
    const sort = sortSelect.value;
    const avail = availSelect ? availSelect.value : 'all';

    try {
      let query = supabase
        .from('items')
        .select(`
          *,
          categories(id, name, parent_id),
          users!items_owner_id_fkey(full_name, verification_status, is_blocked),
          item_images(id, image_path, is_primary)
        `);

      if (avail === 'available') {
        query = query.eq('status', 'Available');
      } else if (avail === 'unavailable') {
        query = query.in('status', ['Unavailable', 'Rented']);
      } else {
        query = query.in('status', ['Available', 'Unavailable', 'Rented']);
      }

      if (selectedCatId > 0) {
        const childIds = allCategories
          .filter((c) => Number(c.parent_id) === selectedCatId)
          .map((c) => Number(c.id));
        query = query.in('category_id', [selectedCatId, ...childIds]);
      }

      if (minPrice !== '') {
        query = query.gte('price_per_day', Number(minPrice));
      }
      if (maxPrice !== '') {
        query = query.lte('price_per_day', Number(maxPrice));
      }

      if (sort === 'price_asc') {
        query = query.order('price_per_day', { ascending: true });
      } else if (sort === 'price_desc') {
        query = query.order('price_per_day', { ascending: false });
      } else if (sort === 'newest') {
        query = query.order('created_at', { ascending: false });
      } else if (sort === 'oldest') {
        query = query.order('created_at', { ascending: true });
      } else {
        query = query.order('rental_count', { ascending: false }).order('rating_avg', { ascending: false });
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

      if (countEl) {
        countEl.textContent = `Showing ${items.length} product${items.length === 1 ? '' : 's'}`;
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
      resultsEl.innerHTML = items.slice(0, 60).map((item) => renderItemCard(item, { showAvailabilityBadge: true })).join('');
      subscribeItemCardsRealtime();
    } catch (err) {
      if (countEl) countEl.textContent = '';
      resultsEl.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  let searchDebounce = null;
  qInput.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(runSearch, 250);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!validatePriceRange()) return;
    closePanel();
    runSearch();
  });

  document.getElementById('reset-filters-btn').addEventListener('click', () => {
    minInput.value = '';
    maxInput.value = '';
    sortSelect.value = 'popular';
    if (availSelect) availSelect.value = 'all';
    if (errEl) errEl.textContent = '';
    selectedCatId = 0;
    catStrip.querySelectorAll('.category-chip').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.cat) === 0);
    });
    updateFilterBadge();
    closePanel();
    runSearch();
  });

  await loadCats();
  updateFilterBadge();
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

const DEFAULT_PICKUP_SLOTS = ['16:00', '17:00', '18:00', '19:00', '20:00'];

function toLocalDateKey(d) {
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dy = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${dy}`;
}

function formatSlotLabel(hhmm) {
  const [hStr, mStr] = String(hhmm || '16:00').split(':');
  const h = Number(hStr);
  const m = Number(mStr || 0);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m > 0 ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`;
}

function getScheduleConfig(availabilityArr) {
  const row = Array.isArray(availabilityArr) && availabilityArr.length > 0 ? availabilityArr[0] : {};
  const availableDays = Array.isArray(row.available_days) && row.available_days.length > 0
    ? row.available_days.map(Number)
    : [0, 1, 2, 3, 4, 5, 6];
  const pickupSlots = Array.isArray(row.pickup_slots) && row.pickup_slots.length > 0
    ? row.pickup_slots
    : DEFAULT_PICKUP_SLOTS;
  const blockedDates = new Set(Array.isArray(row.blocked_dates) ? row.blocked_dates.map(String) : []);
  return {
    available_from: row.available_from ? new Date(row.available_from) : null,
    available_to: row.available_to ? new Date(row.available_to) : null,
    availableDays,
    pickupSlots,
    blockedDates,
    notes: row.notes || '',
    exactAddressAfterBooking: row.exact_address_after_booking !== false,
  };
}

function buildSlotDate(dateKey, hhmm) {
  const [yr, mo, dy] = dateKey.split('-').map(Number);
  const [hh, mm] = String(hhmm || '16:00').split(':').map(Number);
  return new Date(yr, mo - 1, dy, hh, mm || 0, 0, 0);
}

function isSlotDisabled(dateKey, hhmm, durationDays, bookedSlots) {
  const startDt = buildSlotDate(dateKey, hhmm);
  if (startDt.getTime() < Date.now() - 5 * 60 * 1000) return true;
  const endDt = new Date(startDt.getTime() + Math.max(1, Number(durationDays || 1)) * 86400000);
  const s = startDt.getTime();
  const e = endDt.getTime();
  return (bookedSlots || []).some((b) => {
    const bs = new Date(b.start_time).getTime();
    const be = new Date(b.end_time).getTime();
    return bs < e && be > s;
  });
}

function isCalendarDateDisabled(dateObj, schedule, bookedSlots) {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  if (dateObj < todayStart) return true;
  const dateKey = toLocalDateKey(dateObj);
  if (!schedule.availableDays.includes(dateObj.getDay())) return true;
  if (schedule.blockedDates.has(dateKey)) return true;

  const dayStart = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), 0, 0, 0, 0);
  const dayEnd = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), 23, 59, 59, 999);
  if (schedule.available_from && dayEnd < schedule.available_from) return true;
  if (schedule.available_to && dayStart > schedule.available_to) return true;

  return schedule.pickupSlots.every((slot) => isSlotDisabled(dateKey, slot, 1, bookedSlots));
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
    const schedule = getScheduleConfig(availability);

    let weekOffset = 0;
    let selectedDateKey = null;
    let selectedSlot = null;
    let selectedDays = 1;

    const calcPricing = (days) => {
      const d = Math.max(1, Number(days || 1));
      const rent = d * Number(item.price_per_day);
      const deposit = Number(item.deposit_amount || 0);
      const extra = Number(item.extra_charges || 0);
      return { days: d, rent, deposit, extra, total: rent + deposit + extra };
    };

    const todayKey = toLocalDateKey(new Date());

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

          <div class="card mt-4 avail-card" id="item-availability-card">
            <div class="avail-card-head">
              <h3 style="margin:0;">Availability</h3>
              ${!is_owner && !isHardLocked ? '<button type="button" id="open-choose-dates-btn" class="btn btn-secondary btn-sm">Choose dates</button>' : ''}
            </div>
            <p id="avail-week-summary" class="text-small text-muted" style="margin:0;"></p>
            <div class="avail-week-nav">
              <button type="button" id="avail-prev-week" class="btn btn-secondary btn-sm" aria-label="Previous week">‹</button>
              <span id="avail-week-range" class="text-small" style="font-weight:600;"></span>
              <button type="button" id="avail-next-week" class="btn btn-secondary btn-sm" aria-label="Next week">›</button>
            </div>
            <div id="avail-week-grid" class="avail-week-grid"></div>
            ${booked_slots.length > 0 ? `
              <div class="mt-3">
                <p class="text-small text-muted" style="margin-bottom:6px;">Upcoming booked periods:</p>
                <div class="flex-gap">${booked_slots.map((b) => `<span class="badge badge-warning">${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</span>`).join('')}</div>
              </div>
            ` : ''}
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
              <p class="text-small" style="color:var(--error);font-weight:600;margin:0;">This product is currently unavailable. Please check back later.</p>
              <button type="button" class="btn btn-secondary btn-full mt-3" disabled>Unavailable</button>
            </div>
          ` : `
            <div class="price-breakdown mt-4">
              <div class="price-row"><span>Rental Price (1 day)</span><span>${formatCurrency(item.price_per_day)}</span></div>
              <div class="price-row"><span>Refundable Security Deposit</span><span>${formatCurrency(item.deposit_amount)}</span></div>
              <div class="price-row"><span>Additional Charges</span><span>${formatCurrency(item.extra_charges)}</span></div>
              <div class="price-row total"><span>Estimated 1-Day Total</span><span>${formatCurrency(calcPricing(1).total)}</span></div>
            </div>
            <button type="button" id="aside-choose-dates-btn" class="btn btn-accent btn-full">Choose dates</button>
            <p class="text-small text-muted mt-2">Pickup at ${escapeHtml(item.pickup_location)}${schedule.exactAddressAfterBooking ? ' · Exact address after booking' : ''}.</p>
          `}
        </aside>
      </div>
      ${!is_owner && !isHardLocked ? `
        <div class="mobile-sticky-bookbar" id="mobile-sticky-bookbar">
          <div>
            <div class="text-price" style="font-size:16px;">${formatCurrency(item.price_per_day)}<span class="text-small text-muted" style="font-weight:400;">/day</span></div>
            <div class="text-small text-muted">Deposit ${formatCurrency(item.deposit_amount)}</div>
          </div>
          <button type="button" id="mobile-choose-dates-btn" class="btn btn-accent btn-sm">Choose dates</button>
        </div>
      ` : ''}
    `;

    // Gallery thumbnail switching
    mount.querySelectorAll('.gallery-thumb').forEach((thumb) => {
      thumb.addEventListener('click', () => {
        document.getElementById('main-gallery-img').src = thumb.dataset.src;
        mount.querySelectorAll('.gallery-thumb').forEach((t) => t.classList.remove('active'));
        thumb.classList.add('active');
      });
    });

    // Render 7-day horizontal calendar strip
    const renderWeekStrip = () => {
      const grid = document.getElementById('avail-week-grid');
      const rangeEl = document.getElementById('avail-week-range');
      const summaryEl = document.getElementById('avail-week-summary');
      const prevBtn = document.getElementById('avail-prev-week');
      if (!grid) return;

      const base = new Date();
      base.setHours(0, 0, 0, 0);
      base.setDate(base.getDate() + weekOffset * 7);

      const days = Array.from({ length: 7 }).map((_, idx) => {
        const d = new Date(base);
        d.setDate(base.getDate() + idx);
        return d;
      });

      const fmtShort = (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      if (rangeEl) rangeEl.textContent = `${fmtShort(days[0])} – ${fmtShort(days[6])}`;
      if (prevBtn) prevBtn.disabled = weekOffset <= 0;

      let availableCount = 0;
      grid.innerHTML = days.map((d) => {
        const key = toLocalDateKey(d);
        const disabled = isHardLocked || isCalendarDateDisabled(d, schedule, booked_slots);
        if (!disabled) availableCount += 1;
        const dow = d.toLocaleDateString('en-US', { weekday: 'short' });
        const classes = [
          'avail-day-pill',
          key === todayKey ? 'is-today' : '',
          key === selectedDateKey ? 'is-selected' : '',
          disabled ? 'is-disabled' : '',
        ].filter(Boolean).join(' ');
        return `
          <button type="button" class="${classes}" data-date="${key}" ${disabled ? 'disabled' : ''}>
            <span class="avail-day-dow">${dow}</span>
            <span class="avail-day-num">${d.getDate()}</span>
          </button>
        `;
      }).join('');

      if (summaryEl) {
        summaryEl.textContent = isHardLocked
          ? 'Currently unavailable for booking'
          : availableCount === 7
            ? 'Available all 7 days this week'
            : `Available ${availableCount} of 7 days this week`;
      }

      grid.querySelectorAll('.avail-day-pill:not(:disabled)').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedDateKey = btn.dataset.date;
          openDateSelectionSheet(selectedDateKey);
        });
      });
    };

    document.getElementById('avail-prev-week')?.addEventListener('click', () => {
      if (weekOffset > 0) {
        weekOffset -= 1;
        renderWeekStrip();
      }
    });
    document.getElementById('avail-next-week')?.addEventListener('click', () => {
      weekOffset += 1;
      renderWeekStrip();
    });
    renderWeekStrip();

    // Date Selection Bottom Sheet / Modal ("When do you need it?")
    const openDateSelectionSheet = (preselectedDateKey = null) => {
      const existing = document.getElementById('date-selection-sheet');
      if (existing) existing.remove();

      if (preselectedDateKey) selectedDateKey = preselectedDateKey;
      const now = new Date();
      let viewYear = selectedDateKey ? Number(selectedDateKey.split('-')[0]) : now.getFullYear();
      let viewMonth = selectedDateKey ? Number(selectedDateKey.split('-')[1]) - 1 : now.getMonth();
      let step = 'select'; // 'select' | 'confirm'

      const backdrop = document.createElement('div');
      backdrop.id = 'date-selection-sheet';
      backdrop.className = 'date-sheet-backdrop';
      backdrop.innerHTML = `<div class="date-sheet-modal" role="dialog" aria-modal="true" aria-labelledby="sheet-heading"></div>`;
      document.body.appendChild(backdrop);

      const modal = backdrop.querySelector('.date-sheet-modal');
      const closeSheet = () => backdrop.remove();
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeSheet();
      });

      const renderSheet = () => {
        const pricing = calcPricing(selectedDays);

        if (step === 'confirm' && selectedDateKey && selectedSlot) {
          const startDt = buildSlotDate(selectedDateKey, selectedSlot);
          const endDt = new Date(startDt.getTime() + selectedDays * 86400000);
          modal.innerHTML = `
            <div class="date-sheet-head">
              <div>
                <h2 id="sheet-heading" style="margin:0;font-size:18px;">Confirm Booking Details</h2>
                <p class="text-small text-muted" style="margin:2px 0 0;">${escapeHtml(item.name)}</p>
              </div>
              <button type="button" id="sheet-close-btn" class="btn btn-secondary btn-sm">✕</button>
            </div>
            <div class="date-sheet-body">
              <div class="price-breakdown" style="margin:0;">
                <div class="price-row"><span>Collection Date &amp; Time</span><strong>${escapeHtml(formatDateTime(startDt.toISOString()))}</strong></div>
                <div class="price-row"><span>Return Date &amp; Time</span><strong>${escapeHtml(formatDateTime(endDt.toISOString()))}</strong></div>
                <div class="price-row"><span>Pickup Location</span><strong>${escapeHtml(item.pickup_location)}</strong></div>
              </div>
              <div class="price-breakdown" style="margin:0;">
                <div class="price-row"><span>Rental (${pricing.days} day${pricing.days > 1 ? 's' : ''})</span><span>${formatCurrency(pricing.rent)}</span></div>
                <div class="price-row"><span>Refundable Security Deposit</span><span>${formatCurrency(pricing.deposit)}</span></div>
                <div class="price-row"><span>Additional Charges</span><span>${formatCurrency(pricing.extra)}</span></div>
                <div class="price-row total"><span>Total Payable</span><span>${formatCurrency(pricing.total)}</span></div>
              </div>
              <div id="sheet-confirm-error"></div>
            </div>
            <div class="date-sheet-footer">
              <button type="button" id="sheet-back-btn" class="btn btn-secondary btn-sm">Back</button>
              <button type="button" id="sheet-submit-booking-btn" class="btn btn-accent">Confirm &amp; Request Booking</button>
            </div>
          `;
          modal.querySelector('#sheet-close-btn').addEventListener('click', closeSheet);
          modal.querySelector('#sheet-back-btn').addEventListener('click', () => {
            step = 'select';
            renderSheet();
          });
          modal.querySelector('#sheet-submit-booking-btn').addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            const errBox = modal.querySelector('#sheet-confirm-error');
            errBox.innerHTML = '';
            setButtonLoading(btn, true, 'Booking...');
            try {
              const { data: bRes, error: bErr } = await supabase.rpc('create_booking', {
                p_item_id: Number(item.id),
                p_start_time: startDt.toISOString(),
                p_end_time: endDt.toISOString(),
              });
              if (bErr) throw bErr;
              showToast('Booking request created!');
              closeSheet();
              window.location.href = `booking-details.html?id=${bRes.booking_id}`;
            } catch (err) {
              errBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
              showToast(err.message, 'error');
            } finally {
              setButtonLoading(btn, false);
            }
          });
          return;
        }

        const firstDay = new Date(viewYear, viewMonth, 1);
        const startPad = firstDay.getDay();
        const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
        const monthLabel = firstDay.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

        const calCells = [];
        for (let i = 0; i < startPad; i += 1) {
          calCells.push('<span></span>');
        }
        for (let day = 1; day <= daysInMonth; day += 1) {
          const d = new Date(viewYear, viewMonth, day);
          const key = toLocalDateKey(d);
          const disabled = isCalendarDateDisabled(d, schedule, booked_slots);
          const classes = [
            'cal-cell',
            key === todayKey ? 'is-today' : '',
            key === selectedDateKey ? 'is-selected' : '',
            disabled ? 'is-disabled' : '',
          ].filter(Boolean).join(' ');
          calCells.push(`<button type="button" class="${classes}" data-date="${key}" ${disabled ? 'disabled' : ''}>${day}</button>`);
        }

        const selectedDateLabel = selectedDateKey
          ? new Date(`${selectedDateKey}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
          : 'Select a date on the calendar';

        const validSlotSelected = Boolean(
          selectedDateKey && selectedSlot && !isSlotDisabled(selectedDateKey, selectedSlot, selectedDays, booked_slots)
        );

        modal.innerHTML = `
          <div class="date-sheet-head">
            <div>
              <h2 id="sheet-heading" style="margin:0;font-size:18px;">When do you need it?</h2>
              <p class="text-small text-muted" style="margin:2px 0 0;">${escapeHtml(item.name)}</p>
            </div>
            <button type="button" id="sheet-close-btn" class="btn btn-secondary btn-sm">✕</button>
          </div>

          <div class="date-sheet-body">
            <div>
              <div class="cal-month-head">
                <button type="button" id="cal-prev-month" class="btn btn-secondary btn-sm">‹</button>
                <strong>${escapeHtml(monthLabel)}</strong>
                <button type="button" id="cal-next-month" class="btn btn-secondary btn-sm">›</button>
              </div>
              <div class="cal-weekdays">
                <span>S</span><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span>
              </div>
              <div class="cal-month-grid">${calCells.join('')}</div>
            </div>

            <div>
              <div class="flex-between mb-2">
                <span class="text-small text-muted">Collection date</span>
                <strong style="font-size:13px;">${escapeHtml(selectedDateLabel)}</strong>
              </div>
              <div class="flex-between">
                <label class="text-small text-muted" for="sheet-days-select">Rental duration</label>
                <select class="select" id="sheet-days-select" style="width:auto;padding:4px 10px;font-size:13px;">
                  ${[1, 2, 3, 4, 5, 7, 14].map((d) => `<option value="${d}" ${selectedDays === d ? 'selected' : ''}>${d} day${d > 1 ? 's' : ''}</option>`).join('')}
                </select>
              </div>
            </div>

            <div>
              <div class="text-small text-muted mb-2">Pickup time</div>
              <div class="slot-pills-grid">
                ${schedule.pickupSlots.map((slot) => {
                  const disabled = !selectedDateKey || isSlotDisabled(selectedDateKey, slot, selectedDays, booked_slots);
                  const active = selectedSlot === slot && !disabled;
                  return `<button type="button" class="slot-pill-btn ${active ? 'is-selected' : ''}" data-slot="${escapeHtml(slot)}" ${disabled ? 'disabled' : ''}>${escapeHtml(formatSlotLabel(slot))}</button>`;
                }).join('')}
              </div>
              <div class="flex-between mt-2" style="gap:10px;">
                <label class="text-small text-muted" for="sheet-manual-time">Or choose time manually</label>
                <input class="input" type="time" id="sheet-manual-time" value="${escapeHtml(selectedSlot || '')}" ${!selectedDateKey ? 'disabled' : ''} style="width:auto;padding:5px 10px;font-size:13px;">
              </div>
              <div id="sheet-manual-time-error" class="text-small mt-1" style="color:var(--error);">
                ${selectedDateKey && selectedSlot && !validSlotSelected ? 'Selected time is in the past or overlaps an existing booking. Try another time.' : ''}
              </div>
            </div>

            <div style="padding:10px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--border);">
              <div class="text-small text-muted">Collection location</div>
              <div style="font-size:13px;font-weight:600;margin-top:2px;">${escapeHtml(item.pickup_location)}</div>
              ${schedule.exactAddressAfterBooking ? '<div class="text-small text-muted">Exact address after booking</div>' : ''}
            </div>
          </div>

          <div class="date-sheet-footer">
            <div>
              <div class="text-price" style="font-size:17px;">${formatCurrency(item.price_per_day)}<span class="text-small text-muted" style="font-weight:400;">/day</span></div>
              <div class="text-small text-muted">Total w/ deposit: ${formatCurrency(pricing.total)}</div>
            </div>
            <button type="button" id="sheet-continue-btn" class="btn btn-accent" ${validSlotSelected ? '' : 'disabled'}>Continue</button>
          </div>
        `;

        modal.querySelector('#sheet-close-btn').addEventListener('click', closeSheet);
        modal.querySelector('#cal-prev-month').addEventListener('click', () => {
          viewMonth -= 1;
          if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
          renderSheet();
        });
        modal.querySelector('#cal-next-month').addEventListener('click', () => {
          viewMonth += 1;
          if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
          renderSheet();
        });
        modal.querySelectorAll('.cal-cell:not(:disabled)').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedDateKey = btn.dataset.date;
            if (selectedSlot && isSlotDisabled(selectedDateKey, selectedSlot, selectedDays, booked_slots)) {
              selectedSlot = null;
            }
            renderSheet();
          });
        });
        modal.querySelector('#sheet-days-select').addEventListener('change', (ev) => {
          selectedDays = Number(ev.target.value || 1);
          if (selectedDateKey && selectedSlot && isSlotDisabled(selectedDateKey, selectedSlot, selectedDays, booked_slots)) {
            selectedSlot = null;
          }
          renderSheet();
        });
        modal.querySelectorAll('.slot-pill-btn:not(:disabled)').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedSlot = btn.dataset.slot;
            renderSheet();
          });
        });
        const manualTimeInput = modal.querySelector('#sheet-manual-time');
        const manualTimeErr = modal.querySelector('#sheet-manual-time-error');
        const continueBtn = modal.querySelector('#sheet-continue-btn');
        if (manualTimeInput) {
          const handleManualTime = () => {
            const val = manualTimeInput.value;
            selectedSlot = val || null;
            modal.querySelectorAll('.slot-pill-btn').forEach((pill) => {
              pill.classList.toggle('is-selected', pill.dataset.slot === selectedSlot && !pill.disabled);
            });
            const isValid = Boolean(
              selectedDateKey && selectedSlot && !isSlotDisabled(selectedDateKey, selectedSlot, selectedDays, booked_slots)
            );
            if (continueBtn) continueBtn.disabled = !isValid;
            if (manualTimeErr) {
              manualTimeErr.textContent = (selectedDateKey && selectedSlot && !isValid)
                ? 'Selected time is in the past or overlaps an existing booking. Try another time.'
                : '';
            }
          };
          manualTimeInput.addEventListener('input', handleManualTime);
          manualTimeInput.addEventListener('change', handleManualTime);
        }
        modal.querySelector('#sheet-continue-btn').addEventListener('click', () => {
          if (!selectedDateKey || !selectedSlot) return;
          if (isSlotDisabled(selectedDateKey, selectedSlot, selectedDays, booked_slots)) return;
          step = 'confirm';
          renderSheet();
        });
      };

      renderSheet();
    };

    document.getElementById('open-choose-dates-btn')?.addEventListener('click', () => openDateSelectionSheet());
    document.getElementById('aside-choose-dates-btn')?.addEventListener('click', () => openDateSelectionSheet());
    document.getElementById('mobile-choose-dates-btn')?.addEventListener('click', () => openDateSelectionSheet());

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
          <button type="button" class="btn btn-secondary btn-sm manage-avail-btn" data-id="${item.id}">Availability</button>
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

    gridEl.querySelectorAll('.manage-avail-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const item = items.find((x) => Number(x.id) === Number(btn.dataset.id));
        if (!item) return;

        const existingModal = document.getElementById('manage-avail-modal');
        if (existingModal) existingModal.remove();

        let existingAvail = null;
        try {
          const { data: avRows } = await supabase
            .from('item_availability')
            .select('*')
            .eq('item_id', Number(item.id))
            .order('id', { ascending: true })
            .limit(1);
          existingAvail = avRows?.[0] || null;
        } catch {
          existingAvail = null;
        }

        const toLocalInput = (iso, fallbackOffsetDays = 0) => {
          const d = iso ? new Date(iso) : new Date(Date.now() + fallbackOffsetDays * 86400000);
          return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        };

        const curDays = new Set(Array.isArray(existingAvail?.available_days) ? existingAvail.available_days.map(Number) : [0, 1, 2, 3, 4, 5, 6]);
        const curSlots = new Set(Array.isArray(existingAvail?.pickup_slots) ? existingAvail.pickup_slots : DEFAULT_PICKUP_SLOTS);
        let blockedDates = Array.isArray(existingAvail?.blocked_dates) ? [...existingAvail.blocked_dates] : [];
        const allSlotChoices = ['09:00', '11:00', '12:00', '14:00', '16:00', '17:00', '18:00', '19:00', '20:00'];
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        const modal = document.createElement('div');
        modal.id = 'manage-avail-modal';
        modal.className = 'modal-backdrop';
        modal.innerHTML = `
          <div class="modal-card" style="max-width:540px;">
            <div class="flex-between mb-3">
              <div>
                <h2 style="margin:0;">Availability Settings</h2>
                <p class="text-small text-muted">${escapeHtml(item.name)}</p>
              </div>
              <button type="button" id="close-avail-modal" class="btn btn-secondary btn-sm">Close</button>
            </div>
            <form id="manage-avail-form">
              <div class="form-row form-row-2">
                <div class="form-group">
                  <label class="form-label" for="av_from">Available From</label>
                  <input class="input" type="datetime-local" id="av_from" value="${toLocalInput(existingAvail?.available_from, 0)}" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="av_to">Available Until</label>
                  <input class="input" type="datetime-local" id="av_to" value="${toLocalInput(existingAvail?.available_to, 30)}" required>
                </div>
              </div>

              <div class="form-group">
                <label class="form-label">Available Days of the Week</label>
                <div class="flex-gap">
                  ${dayNames.map((lbl, idx) => `
                    <label class="slot-pill-btn ${curDays.has(idx) ? 'is-selected' : ''}" style="cursor:pointer;">
                      <input type="checkbox" name="av_days" value="${idx}" ${curDays.has(idx) ? 'checked' : ''} style="display:none;">
                      ${lbl}
                    </label>
                  `).join('')}
                </div>
              </div>

              <div class="form-group">
                <label class="form-label">Collection Time Slots</label>
                <div class="slot-pills-grid">
                  ${allSlotChoices.map((sl) => `
                    <label class="slot-pill-btn ${curSlots.has(sl) ? 'is-selected' : ''}" style="cursor:pointer;">
                      <input type="checkbox" name="av_slots" value="${sl}" ${curSlots.has(sl) ? 'checked' : ''} style="display:none;">
                      ${escapeHtml(formatSlotLabel(sl))}
                    </label>
                  `).join('')}
                </div>
              </div>

              <div class="form-group">
                <label class="form-label" for="av_block_date_input">Block Specific Date (Personal Use / Maintenance)</label>
                <div class="flex-gap">
                  <input class="input" type="date" id="av_block_date_input" min="${toLocalDateKey(new Date())}" style="width:auto;flex:1;">
                  <button type="button" id="av_add_block_btn" class="btn btn-secondary btn-sm">Block Date</button>
                </div>
                <div id="av_blocked_list" class="flex-gap mt-2"></div>
              </div>

              <div class="form-group">
                <label class="flex-gap" style="cursor:pointer;">
                  <input type="checkbox" id="av_exact_addr" ${existingAvail?.exact_address_after_booking !== false ? 'checked' : ''}>
                  <span class="text-small">Show "Exact address after booking" on item page</span>
                </label>
              </div>

              <div class="flex-gap mt-3">
                <button type="submit" id="save-avail-btn" class="btn btn-primary">Save Availability</button>
                <button type="button" id="cancel-avail-modal" class="btn btn-secondary">Cancel</button>
              </div>
            </form>
          </div>
        `;
        document.body.appendChild(modal);

        const closeModal = () => modal.remove();
        modal.querySelector('#close-avail-modal').addEventListener('click', closeModal);
        modal.querySelector('#cancel-avail-modal').addEventListener('click', closeModal);
        modal.addEventListener('click', (e) => {
          if (e.target === modal) closeModal();
        });

        modal.querySelectorAll('input[name="av_days"], input[name="av_slots"]').forEach((cb) => {
          cb.addEventListener('change', () => {
            cb.closest('.slot-pill-btn').classList.toggle('is-selected', cb.checked);
          });
        });

        const renderBlockedList = () => {
          const box = modal.querySelector('#av_blocked_list');
          if (blockedDates.length === 0) {
            box.innerHTML = '<span class="text-small text-muted">No blocked dates.</span>';
            return;
          }
          box.innerHTML = blockedDates.sort().map((dt) => `
            <span class="badge badge-unavailable" style="gap:6px;">
              ${escapeHtml(dt)}
              <button type="button" class="remove-blocked-date" data-date="${escapeHtml(dt)}" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700;padding:0;">✕</button>
            </span>
          `).join('');
          box.querySelectorAll('.remove-blocked-date').forEach((rb) => {
            rb.addEventListener('click', () => {
              blockedDates = blockedDates.filter((d) => d !== rb.dataset.date);
              renderBlockedList();
            });
          });
        };
        renderBlockedList();

        modal.querySelector('#av_add_block_btn').addEventListener('click', () => {
          const val = modal.querySelector('#av_block_date_input').value;
          if (val && !blockedDates.includes(val)) {
            blockedDates.push(val);
            renderBlockedList();
          }
        });

        modal.querySelector('#manage-avail-form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const saveBtn = modal.querySelector('#save-avail-btn');
          const days = Array.from(modal.querySelectorAll('input[name="av_days"]:checked')).map((c) => Number(c.value));
          const slots = Array.from(modal.querySelectorAll('input[name="av_slots"]:checked')).map((c) => c.value);
          const avFrom = modal.querySelector('#av_from').value;
          const avTo = modal.querySelector('#av_to').value;
          const exactAddr = modal.querySelector('#av_exact_addr').checked;

          if (days.length === 0) { showToast('Select at least one day of the week.', 'error'); return; }
          if (slots.length === 0) { showToast('Select at least one pickup time slot.', 'error'); return; }

          setButtonLoading(saveBtn, true, 'Saving...');
          try {
            const { data: res, error: avErr } = await supabase.rpc('update_item_availability_settings', {
              p_item_id: Number(item.id),
              p_available_from: new Date(avFrom).toISOString(),
              p_available_to: new Date(avTo).toISOString(),
              p_available_days: days,
              p_pickup_slots: slots,
              p_blocked_dates: blockedDates,
              p_notes: null,
              p_exact_address_after_booking: exactAddr,
            });
            if (avErr) throw avErr;
            showToast(res?.message || 'Availability settings saved.');
            closeModal();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            setButtonLoading(saveBtn, false);
          }
        });
      });
    });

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
