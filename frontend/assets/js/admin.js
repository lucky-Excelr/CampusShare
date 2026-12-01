/**
 * Handles all Admin pages: login, dashboard stats + categories, verifications,
 * users, listings, bookings, payments, reports, and required item requests.
 */
import {
  supabase,
  escapeHtml,
  formatCurrency,
  formatDateTime,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  getSessionProfile,
  getSignedStorageUrl,
  renderThemeToggleButton,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;

  if (page === 'admin-login') {
    const form = document.getElementById('admin-login-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('admin-login-btn');
      const alertBox = document.getElementById('admin-login-alert');
      alertBox.innerHTML = '';
      setButtonLoading(btn, true, 'Signing in...');
      try {
        const email = form.email.value.trim().toLowerCase();
        const password = form.password.value;
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw new Error('Invalid admin credentials.');

        const { data: sessData, error: profErr } = await supabase.rpc('get_my_session_data');
        if (profErr || !sessData?.user || sessData.user.role !== 'admin') {
          await supabase.auth.signOut();
          throw new Error('Admin access required.');
        }

        window.location.href = 'dashboard.html';
      } catch (err) {
        alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
      } finally {
        setButtonLoading(btn, false);
      }
    });
    return;
  }

  const sessionData = await getSessionProfile({
    redirectTo: 'login.html',
    requireAdmin: true,
  });
  if (!sessionData) return;

  renderAdminShell(page);

  if (page === 'admin-dashboard') await initAdminDashboard();
  if (page === 'admin-verifications') await initAdminVerifications();
  if (page === 'admin-users') await initAdminUsers();
  if (page === 'admin-listings') await initAdminListings();
  if (page === 'admin-bookings') await initAdminBookings();
  if (page === 'admin-payments') await initAdminPayments();
  if (page === 'admin-reports') await initAdminReports();
  if (page === 'admin-requests') await initAdminRequests();
});

function renderAdminShell(activeKey) {
  const sidebar = document.getElementById('admin-sidebar');
  if (!sidebar) return;

  const links = [
    { key: 'admin-dashboard', label: 'Dashboard & Categories', href: 'dashboard.html' },
    { key: 'admin-verifications', label: 'ID Verifications', href: 'verifications.html' },
    { key: 'admin-users', label: 'Users', href: 'users.html' },
    { key: 'admin-listings', label: 'Listings', href: 'listings.html' },
    { key: 'admin-bookings', label: 'Bookings', href: 'bookings.html' },
    { key: 'admin-payments', label: 'Payments', href: 'payments.html' },
    { key: 'admin-requests', label: 'Required Requests', href: 'requests.html' },
    { key: 'admin-reports', label: 'Reports & Disputes', href: 'reports.html' },
  ];

  sidebar.innerHTML = `
    <div class="brand-logo mb-4">
      <span><span class="brand-campus">Campus</span><span class="brand-share">Share</span></span>
    </div>
    <span class="badge badge-info mb-3" style="align-self:flex-start;">Admin Panel</span>
    ${links.map((l) => `
      <a href="${l.href}" class="nav-link ${l.key === activeKey ? 'active' : ''}">${l.label}</a>
    `).join('')}
    <div class="mt-4 flex-gap">
      ${renderThemeToggleButton()}
    </div>
    <button type="button" id="admin-logout-btn" class="btn btn-danger btn-sm mt-2">Logout</button>
  `;

  document.getElementById('admin-logout-btn').addEventListener('click', async () => {
    await supabase.auth.signOut();
    window.location.href = 'login.html';
  });

  const menuToggle = document.getElementById('admin-menu-toggle');
  if (menuToggle) {
    menuToggle.addEventListener('click', () => sidebar.classList.toggle('open'));
  }
}

async function initAdminDashboard() {
  const statsEl = document.getElementById('admin-stats-grid');
  try {
    const { data: s, error } = await supabase.rpc('admin_get_stats');
    if (error) throw error;
    statsEl.innerHTML = `
      <div class="card"><div class="text-small text-muted">Students</div><div class="text-price" style="font-size:22px;">${s.total_users}</div></div>
      <div class="card"><div class="text-small text-muted">Pending IDs</div><div class="text-price" style="font-size:22px;color:var(--warning);">${s.pending_verifications}</div></div>
      <div class="card"><div class="text-small text-muted">Active Listings</div><div class="text-price" style="font-size:22px;">${s.total_items}</div></div>
      <div class="card"><div class="text-small text-muted">Total Bookings</div><div class="text-price" style="font-size:22px;">${s.total_bookings}</div></div>
      <div class="card"><div class="text-small text-muted">Payments Volume</div><div class="text-price" style="font-size:22px;">${formatCurrency(s.total_payments_amount)}</div></div>
    `;
  } catch (err) {
    statsEl.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }

  // Categories CRUD
  const catBody = document.getElementById('admin-categories-body');
  const loadCats = async () => {
    try {
      const { data: cats, error } = await supabase
        .from('categories')
        .select('*')
        .order('parent_id', { ascending: true, nullsFirst: true })
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });
      if (error) throw error;

      catBody.innerHTML = (cats || []).map((c) => `
        <tr>
          <td>${c.id}</td>
          <td>${escapeHtml(c.name)}</td>
          <td>${c.parent_id ? `Subcategory (#${c.parent_id})` : 'Top-level'}</td>
          <td>
            <button type="button" class="btn btn-secondary btn-sm edit-cat-btn" data-id="${c.id}" data-name="${escapeHtml(c.name)}">Rename</button>
            <button type="button" class="btn btn-danger btn-sm del-cat-btn" data-id="${c.id}">Delete</button>
          </td>
        </tr>
      `).join('');

      catBody.querySelectorAll('.edit-cat-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          const name = prompt('New category name:', b.dataset.name);
          if (!name || name.trim().length < 2) return;
          try {
            const { error: uErr } = await supabase
              .from('categories')
              .update({ name: name.trim() })
              .eq('id', Number(b.dataset.id));
            if (uErr) throw uErr;
            showToast('Category updated.');
            loadCats();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });

      catBody.querySelectorAll('.del-cat-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this category?')) return;
          try {
            const { count } = await supabase
              .from('items')
              .select('id', { count: 'exact', head: true })
              .eq('category_id', Number(b.dataset.id))
              .neq('status', 'Removed');
            if ((count || 0) > 0) {
              throw new Error('Cannot delete a category that has active items.');
            }
            const { error: dErr } = await supabase
              .from('categories')
              .delete()
              .eq('id', Number(b.dataset.id));
            if (dErr) throw dErr;
            showToast('Category deleted.');
            loadCats();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (err) {
      catBody.innerHTML = `<tr><td colspan="4">${escapeHtml(err.message)}</td></tr>`;
    }
  };

  document.getElementById('add-category-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (name.length < 2) return;
    try {
      const { error } = await supabase.from('categories').insert({ name });
      if (error) throw error;
      e.target.reset();
      showToast('Category added.');
      loadCats();
    } catch (err) { showToast(err.message, 'error'); }
  });

  await loadCats();
}

async function initAdminVerifications() {
  const tbody = document.getElementById('verifications-body');
  const filter = document.getElementById('verif-status-filter');

  const load = async () => {
    try {
      const { data, error } = await supabase.rpc('admin_list_verifications', {
        p_status: filter.value,
      });
      if (error) throw error;
      const rows = data?.verifications || [];
      if (rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-muted">No verification records found.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map((v) => `
        <tr>
          <td><strong>${escapeHtml(v.full_name)}</strong><div class="text-small text-muted">${escapeHtml(v.email)}</div></td>
          <td>${escapeHtml(v.usn)}</td>
          <td>${escapeHtml(v.department)} (Sem ${v.semester})</td>
          <td>
            ${v.id_card_path
              ? `<button type="button" class="btn btn-secondary btn-sm view-id-btn" data-path="${escapeHtml(v.id_card_path)}">View ID Card</button>`
              : '<span class="badge badge-neutral">No ID uploaded</span>'}
          </td>
          <td><span class="badge ${statusBadgeClass(v.review_status)}">${escapeHtml(v.review_status)}</span></td>
          <td>
            <div class="flex-gap">
              <button type="button" class="btn btn-primary btn-sm verify-btn" data-user="${v.user_id}" data-action="Verified" ${v.id_card_path ? '' : 'disabled title="Student has not uploaded an ID card yet"'}>Approve</button>
              <button type="button" class="btn btn-danger btn-sm verify-btn" data-user="${v.user_id}" data-action="Rejected">Reject</button>
            </div>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.view-id-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const url = await getSignedStorageUrl(btn.dataset.path, 120);
            if (!url) throw new Error('ID card not found in storage.');
            window.open(url, '_blank', 'noopener,noreferrer');
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      tbody.querySelectorAll('.verify-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const notes = btn.dataset.action === 'Rejected'
            ? (prompt('Reason for rejection:') || 'Invalid ID card')
            : 'Verified by campus admin.';
          try {
            const { error: vErr } = await supabase.rpc('admin_verify_student', {
              p_user_id: Number(btn.dataset.user),
              p_action: btn.dataset.action,
              p_admin_notes: notes,
            });
            if (vErr) throw vErr;
            showToast(`Student ${btn.dataset.action}.`);
            load();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6">${escapeHtml(err.message)}</td></tr>`;
    }
  };

  filter.addEventListener('change', load);
  await load();
}

async function initAdminUsers() {
  const tbody = document.getElementById('users-body');
  const qInput = document.getElementById('users-search-q');

  const load = async () => {
    try {
      const { data, error } = await supabase.rpc('admin_list_users', {
        p_query: qInput.value.trim(),
      });
      if (error) throw error;
      tbody.innerHTML = (data?.users || []).map((u) => `
        <tr>
          <td><strong>${escapeHtml(u.full_name)}</strong><div class="text-small text-muted">${escapeHtml(u.email)}</div></td>
          <td>${escapeHtml(u.usn)}</td>
          <td>${escapeHtml(u.department)} · Sem ${u.semester}</td>
          <td><span class="badge ${statusBadgeClass(u.verification_status)}">${escapeHtml(u.verification_status)}</span></td>
          <td>${u.is_blocked ? '<span class="badge badge-error">Blocked</span>' : '<span class="badge badge-success">Active</span>'}</td>
          <td>
            <button type="button" class="btn ${u.is_blocked ? 'btn-primary' : 'btn-danger'} btn-sm block-btn" data-id="${u.id}" data-action="${u.is_blocked ? 'unblock' : 'block'}">
              ${u.is_blocked ? 'Unblock' : 'Block'}
            </button>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.block-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const { error: bErr } = await supabase.rpc('admin_toggle_user_block', {
              p_user_id: Number(b.dataset.id),
              p_action: b.dataset.action,
            });
            if (bErr) throw bErr;
            showToast('User updated.');
            load();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6">${escapeHtml(err.message)}</td></tr>`;
    }
  };

  qInput.addEventListener('input', load);
  await load();
}

async function initAdminListings() {
  const tbody = document.getElementById('listings-body');
  const load = async () => {
    try {
      const { data: listings, error } = await supabase
        .from('items')
        .select('*, categories(name), users!items_owner_id_fkey(full_name, usn)')
        .order('created_at', { ascending: false });
      if (error) throw error;

      tbody.innerHTML = (listings || []).map((i) => `
        <tr>
          <td><strong>${escapeHtml(i.name)}</strong></td>
          <td>${escapeHtml(i.categories?.name || '—')}</td>
          <td>${escapeHtml(i.users?.full_name || '—')} (${escapeHtml(i.users?.usn || '')})</td>
          <td>${formatCurrency(i.price_per_day)}/day</td>
          <td><span class="badge ${statusBadgeClass(i.status)}">${escapeHtml(i.status)}</span></td>
          <td>
            ${i.status !== 'Removed'
              ? `<button type="button" class="btn btn-danger btn-sm adm-item-btn" data-id="${i.id}" data-action="remove">Remove</button>`
              : `<button type="button" class="btn btn-secondary btn-sm adm-item-btn" data-id="${i.id}" data-action="restore">Restore</button>`}
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.adm-item-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const { error: mErr } = await supabase.rpc('admin_manage_listing', {
              p_item_id: Number(b.dataset.id),
              p_action: b.dataset.action,
            });
            if (mErr) throw mErr;
            showToast('Listing updated.');
            load();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6">${escapeHtml(err.message)}</td></tr>`;
    }
  };
  await load();
}

async function initAdminBookings() {
  const tbody = document.getElementById('bookings-body');
  try {
    const { data: bookings, error } = await supabase
      .from('bookings')
      .select(`
        *,
        items(name),
        borrower:users!bookings_borrower_id_fkey(full_name),
        owner:users!bookings_owner_id_fkey(full_name)
      `)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;

    tbody.innerHTML = (bookings || []).map((b) => `
      <tr>
        <td>#${b.id}</td>
        <td>${escapeHtml(b.items?.name || '—')}</td>
        <td>${escapeHtml(b.borrower?.full_name || '—')}</td>
        <td>${escapeHtml(b.owner?.full_name || '—')}</td>
        <td>${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</td>
        <td>${formatCurrency(b.total_amount)}</td>
        <td><span class="badge ${statusBadgeClass(b.status)}">${escapeHtml(b.status)}</span></td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7">${escapeHtml(err.message)}</td></tr>`;
  }
}

async function initAdminPayments() {
  const tbody = document.getElementById('payments-body');
  try {
    const { data: payments, error } = await supabase
      .from('payments')
      .select(`
        *,
        bookings(items(name)),
        payer:users!payments_payer_id_fkey(full_name)
      `)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;

    tbody.innerHTML = (payments || []).map((p) => `
      <tr>
        <td><code>${escapeHtml(p.transaction_ref)}</code></td>
        <td>${escapeHtml(p.bookings?.items?.name || '—')} (#${p.booking_id})</td>
        <td>${escapeHtml(p.payer?.full_name || '—')}</td>
        <td>${formatCurrency(p.amount)}</td>
        <td>${escapeHtml(p.payment_mode)}</td>
        <td><span class="badge ${statusBadgeClass(p.status)}">${escapeHtml(p.status)}</span></td>
        <td>${formatCurrency(p.refund_amount)}</td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7">${escapeHtml(err.message)}</td></tr>`;
  }
}

async function initAdminReports() {
  const tbody = document.getElementById('reports-body');
  const load = async () => {
    try {
      const { data: reports, error } = await supabase
        .from('reports')
        .select('*, reporter:users!reports_reporter_id_fkey(full_name, usn)')
        .order('status', { ascending: true })
        .order('created_at', { ascending: false });
      if (error) throw error;

      tbody.innerHTML = (reports || []).map((r) => `
        <tr>
          <td>#${r.id}</td>
          <td>${escapeHtml(r.reporter?.full_name || '—')} (${escapeHtml(r.reporter?.usn || '')})</td>
          <td>${escapeHtml(r.target_type)} #${r.target_id}</td>
          <td><strong>${escapeHtml(r.reason)}</strong><div class="text-small text-muted">${escapeHtml(r.details)}</div></td>
          <td><span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span></td>
          <td>
            ${r.status === 'Open'
              ? `<button type="button" class="btn btn-primary btn-sm resolve-rep-btn" data-id="${r.id}">Resolve</button>`
              : `<span class="text-small text-muted">${escapeHtml(r.admin_notes || 'Resolved')}</span>`}
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.resolve-rep-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          const notes = prompt('Resolution note:') || 'Resolved by admin.';
          try {
            const { error: rErr } = await supabase.rpc('admin_resolve_report', {
              p_report_id: Number(b.dataset.id),
              p_admin_notes: notes,
            });
            if (rErr) throw rErr;
            showToast('Report resolved.');
            load();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6">${escapeHtml(err.message)}</td></tr>`;
    }
  };
  await load();
}

async function initAdminRequests() {
  const tbody = document.getElementById('requests-body');
  try {
    const { data, error } = await supabase.rpc('admin_list_requests');
    if (error) throw error;
    tbody.innerHTML = (data?.requests || []).map((r) => `
      <tr>
        <td>#${r.id}</td>
        <td>${escapeHtml(r.item_name)} (x${r.quantity})</td>
        <td>${escapeHtml(r.requester_name)} (${escapeHtml(r.requester_usn)})</td>
        <td>${formatCurrency(r.budget_amount)} / ${escapeHtml(r.budget_unit)}</td>
        <td>${r.offer_count}</td>
        <td><span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span></td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6">${escapeHtml(err.message)}</td></tr>`;
  }
}
