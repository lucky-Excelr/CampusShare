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

  renderAdminShell(page, sessionData);

  if (page === 'admin-dashboard') await initAdminDashboard();
  if (page === 'admin-verifications') await initAdminVerifications();
  if (page === 'admin-student-ids') await initAdminStudentIds();
  if (page === 'admin-users') await initAdminUsers();
  if (page === 'admin-listings') await initAdminListings();
  if (page === 'admin-bookings') await initAdminBookings();
  if (page === 'admin-payments') await initAdminPayments();
  if (page === 'admin-reports') await initAdminReports();
  if (page === 'admin-requests') await initAdminRequests();
});

const ADMIN_ICONS = {
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
  verifications: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12l2 2 4-4"/><path d="M12 2l7 4v6c0 5-3.5 9.5-7 10-3.5-.5-7-5-7-10V6l7-4z"/></svg>',
  studentIds: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M14 10h4"/><path d="M14 14h4"/></svg>',
  approved: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  listings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>',
  bookings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
  payments: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>',
  requests: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  reports: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/></svg>',
  collapse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>',
};

function renderAdminShell(activeKey, sessionData) {
  const sidebar = document.getElementById('admin-sidebar');
  if (!sidebar) return;

  const currentStatusParam = new URLSearchParams(window.location.search).get('status');
  const isApprovedSubView = activeKey === 'admin-student-ids' && currentStatusParam === 'Verified';

  const links = [
    { key: 'admin-dashboard', label: 'Dashboard & Categories', href: 'dashboard.html', icon: ADMIN_ICONS.dashboard },
    { key: 'admin-verifications', label: 'ID Verifications', href: 'verifications.html', icon: ADMIN_ICONS.verifications },
    { key: 'admin-student-ids', label: 'Student ID Management', href: 'student-ids.html', icon: ADMIN_ICONS.studentIds },
    { key: 'admin-approved', label: 'Approved', href: 'student-ids.html?status=Verified', icon: ADMIN_ICONS.approved },
    { key: 'admin-users', label: 'Users', href: 'users.html', icon: ADMIN_ICONS.users },
    { key: 'admin-listings', label: 'Listings', href: 'listings.html', icon: ADMIN_ICONS.listings },
    { key: 'admin-bookings', label: 'Bookings', href: 'bookings.html', icon: ADMIN_ICONS.bookings },
    { key: 'admin-payments', label: 'Payments', href: 'payments.html', icon: ADMIN_ICONS.payments },
    { key: 'admin-requests', label: 'Required Requests', href: 'requests.html', icon: ADMIN_ICONS.requests },
    { key: 'admin-reports', label: 'Reports & Disputes', href: 'reports.html', icon: ADMIN_ICONS.reports },
  ];

  const isCollapsed = localStorage.getItem('adminSidebarCollapsed') === '1';
  if (isCollapsed) sidebar.classList.add('collapsed');

  sidebar.innerHTML = `
    <div class="admin-sidebar-header">
      <div class="brand-logo" style="margin:0;">
        <span class="admin-brand-text"><span class="brand-campus">Campus</span><span class="brand-share">Share</span></span>
      </div>
      <span class="badge badge-info admin-badge-role">Admin</span>
    </div>
    <nav class="admin-sidebar-nav" aria-label="Admin navigation">
      ${links.map((l) => {
        const active = l.key === 'admin-approved'
          ? isApprovedSubView
          : (l.key === activeKey && !isApprovedSubView);
        return `
          <a href="${l.href}" class="admin-nav-link ${active ? 'active' : ''}" title="${escapeHtml(l.label)}">
            ${l.icon}
            <span class="admin-nav-label">${escapeHtml(l.label)}</span>
          </a>
        `;
      }).join('')}
    </nav>
    <div class="admin-sidebar-footer">
      <button type="button" id="admin-logout-btn" class="btn btn-danger btn-sm">Logout</button>
    </div>
  `;

  // Mobile slide-out backdrop
  let backdrop = document.getElementById('admin-sidebar-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'admin-sidebar-backdrop';
    backdrop.className = 'admin-sidebar-backdrop';
    document.body.appendChild(backdrop);
  }
  const closeMobileSidebar = () => {
    sidebar.classList.remove('open');
    backdrop.classList.remove('open');
  };
  const toggleMobileSidebar = () => {
    sidebar.classList.toggle('open');
    backdrop.classList.toggle('open');
  };
  backdrop.addEventListener('click', closeMobileSidebar);
  sidebar.querySelectorAll('.admin-nav-link').forEach((linkEl) => {
    linkEl.addEventListener('click', closeMobileSidebar);
  });

  // Render compact topbar inside .admin-main
  const mainEl = document.querySelector('.admin-main');
  const adminUser = sessionData?.user || {};
  const adminName = adminUser.full_name || 'Campus Admin';
  const adminInitials = adminName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('') || 'AD';
  const unreadCount = Number(sessionData?.unread_notifications || 0);

  if (mainEl && !document.getElementById('admin-topbar')) {
    const topbar = document.createElement('header');
    topbar.id = 'admin-topbar';
    topbar.className = 'admin-topbar';
    topbar.innerHTML = `
      <div class="admin-topbar-left">
        <button type="button" id="admin-topbar-mobile-menu" class="admin-icon-btn mobile-only" aria-label="Open menu" title="Menu">${ADMIN_ICONS.menu}</button>
        <button type="button" id="admin-sidebar-collapse-btn" class="admin-icon-btn desktop-only-inline" aria-label="Toggle sidebar" title="Collapse / Expand Sidebar">${ADMIN_ICONS.collapse}</button>
        <span class="text-small text-muted" style="font-weight:500;">Admin Console</span>
      </div>
      <div class="admin-topbar-right">
        <div class="admin-notif-wrap">
          <button type="button" id="admin-notif-btn" class="admin-icon-btn" aria-label="Notifications" title="Notifications">
            ${ADMIN_ICONS.bell}
            ${unreadCount > 0 ? `<span class="admin-notif-badge">${unreadCount > 99 ? '99+' : unreadCount}</span>` : ''}
          </button>
          <div id="admin-notif-popover" class="admin-notif-popover hidden"></div>
        </div>
        ${renderThemeToggleButton()}
        <div class="admin-profile-pill" title="${escapeHtml(adminUser.email || adminName)}">
          <span class="admin-avatar">${escapeHtml(adminInitials)}</span>
          <div class="admin-profile-meta">
            <span class="admin-profile-name">${escapeHtml(adminName)}</span>
            <span class="admin-profile-role">Administrator</span>
          </div>
        </div>
        <button type="button" id="admin-topbar-logout-btn" class="btn btn-danger btn-sm">Logout</button>
      </div>
    `;
    mainEl.insertBefore(topbar, mainEl.firstChild);

    document.getElementById('admin-topbar-mobile-menu')?.addEventListener('click', toggleMobileSidebar);
    document.getElementById('admin-sidebar-collapse-btn')?.addEventListener('click', () => {
      sidebar.classList.toggle('collapsed');
      localStorage.setItem('adminSidebarCollapsed', sidebar.classList.contains('collapsed') ? '1' : '0');
    });

    const handleLogout = async () => {
      await supabase.auth.signOut();
      window.location.href = 'login.html';
    };
    document.getElementById('admin-topbar-logout-btn')?.addEventListener('click', handleLogout);
    document.getElementById('admin-logout-btn')?.addEventListener('click', handleLogout);

    // Notification popover
    const notifBtn = document.getElementById('admin-notif-btn');
    const notifPopover = document.getElementById('admin-notif-popover');
    if (notifBtn && notifPopover) {
      notifBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const isHidden = notifPopover.classList.contains('hidden');
        if (!isHidden) {
          notifPopover.classList.add('hidden');
          return;
        }
        notifPopover.classList.remove('hidden');
        notifPopover.innerHTML = '<p class="text-small text-muted">Loading notifications...</p>';
        try {
          const { data: notifs, error } = await supabase
            .from('notifications')
            .select('id, title, body, is_read, created_at')
            .eq('user_id', adminUser.id)
            .order('created_at', { ascending: false })
            .limit(8);
          if (error) throw error;
          if (!notifs || notifs.length === 0) {
            notifPopover.innerHTML = '<p class="text-small text-muted">No notifications yet.</p>';
            return;
          }
          notifPopover.innerHTML = `
            <div class="flex-between mb-2">
              <strong style="font-size:13px;">Notifications</strong>
              <button type="button" id="admin-mark-all-read" class="btn btn-secondary btn-sm" style="padding:3px 8px;font-size:11px;">Mark all read</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${notifs.map((n) => `
                <div style="padding:8px;border-radius:8px;border:1px solid var(--border);background:${n.is_read ? 'var(--bg)' : 'var(--primary-light)'};">
                  <div style="font-size:12px;font-weight:600;">${escapeHtml(n.title)}</div>
                  <div class="text-small text-muted">${escapeHtml(n.body)}</div>
                </div>
              `).join('')}
            </div>
          `;
          notifPopover.querySelector('#admin-mark-all-read')?.addEventListener('click', async () => {
            await supabase
              .from('notifications')
              .update({ is_read: true })
              .eq('user_id', adminUser.id)
              .eq('is_read', false);
            const badge = notifBtn.querySelector('.admin-notif-badge');
            if (badge) badge.remove();
            notifPopover.classList.add('hidden');
            showToast('Notifications marked as read.');
          });
        } catch (err) {
          notifPopover.innerHTML = `<p class="text-small text-muted">${escapeHtml(err.message)}</p>`;
        }
      });
      document.addEventListener('click', (e) => {
        if (!notifPopover.classList.contains('hidden') && !notifPopover.contains(e.target) && !notifBtn.contains(e.target)) {
          notifPopover.classList.add('hidden');
        }
      });
    }
  } else {
    document.getElementById('admin-logout-btn')?.addEventListener('click', async () => {
      await supabase.auth.signOut();
      window.location.href = 'login.html';
    });
  }

  const menuToggle = document.getElementById('admin-menu-toggle');
  if (menuToggle) {
    menuToggle.addEventListener('click', toggleMobileSidebar);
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
  const reuploadBadge = document.getElementById('temp-id-reupload-badge');
  const reuploadToggle = document.getElementById('temp-id-reupload-toggle');
  let reuploadEnabled = true;

  const loadReuploadSetting = async () => {
    if (!reuploadBadge || !reuploadToggle) return;
    try {
      const { data: settingRow, error: sErr } = await supabase
        .from('app_settings')
        .select('value_bool')
        .eq('key', 'temp_id_reupload_enabled')
        .maybeSingle();
      if (sErr) throw sErr;
      reuploadEnabled = settingRow ? Boolean(settingRow.value_bool) : true;
      reuploadBadge.className = `badge ${reuploadEnabled ? 'badge-success' : 'badge-error'}`;
      reuploadBadge.textContent = reuploadEnabled ? 'Enabled' : 'Disabled';
      reuploadToggle.textContent = reuploadEnabled ? 'Disable Re-Upload' : 'Enable Re-Upload';
      reuploadToggle.disabled = false;
    } catch {
      reuploadBadge.className = 'badge badge-neutral';
      reuploadBadge.textContent = 'Default (Enabled)';
      reuploadToggle.disabled = false;
    }
  };

  if (reuploadToggle) {
    reuploadToggle.addEventListener('click', async () => {
      setButtonLoading(reuploadToggle, true, 'Saving...');
      try {
        const nextVal = !reuploadEnabled;
        const { data: res, error } = await supabase.rpc('admin_set_id_reupload_enabled', {
          p_enabled: nextVal,
        });
        if (error) throw error;
        showToast(res?.message || 'Setting updated.');
        await loadReuploadSetting();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        setButtonLoading(reuploadToggle, false);
      }
    });
  }

  const load = async () => {
    try {
      const { data, error } = await supabase.rpc('admin_list_verifications', {
        p_status: filter.value,
      });
      if (error) throw error;
      const rows = data?.verifications || [];
      if (rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-muted">No verification records found.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map((v) => `
        <tr>
          <td><strong>${escapeHtml(v.full_name)}</strong><div class="text-small text-muted">${escapeHtml(v.email)} · User #${v.user_id}</div></td>
          <td>${escapeHtml(v.usn)}</td>
          <td>${escapeHtml(v.department)} (Sem ${v.semester})</td>
          <td>
            ${v.id_card_path
              ? `<button type="button" class="btn btn-secondary btn-sm view-id-btn" data-path="${escapeHtml(v.id_card_path)}">View ID Card</button>`
              : '<span class="badge badge-neutral">No ID uploaded</span>'}
          </td>
          <td><span class="badge ${statusBadgeClass(v.review_status)}">${escapeHtml(v.review_status)}</span></td>
          <td class="text-small text-muted">${v.reviewed_at ? formatDateTime(v.reviewed_at) : '—'}</td>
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
      tbody.innerHTML = `<tr><td colspan="7">${escapeHtml(err.message)}</td></tr>`;
    }
  };

  filter.addEventListener('change', load);
  await loadReuploadSetting();
  await load();
}

async function initAdminStudentIds() {
  const grid = document.getElementById('student-ids-grid');
  const summaryEl = document.getElementById('student-ids-summary');
  const searchInput = document.getElementById('student-id-search');
  const statusFilter = document.getElementById('student-id-status-filter');
  const refreshBtn = document.getElementById('student-id-refresh-btn');
  const historyBtn = document.getElementById('student-id-history-btn');
  let allStudents = [];

  const getDisplayState = (s) => {
    const status = s.review_status || s.verification_status;
    if (status === 'Verified') {
      return { key: 'Verified', label: 'Verified', badge: 'badge-success' };
    }
    if (status === 'Rejected' || status === 'reupload_required') {
      return { key: 'Rejected', label: 'Re-Upload Required', badge: 'badge-error' };
    }
    if (!s.id_card_path) {
      return { key: 'Awaiting', label: 'Awaiting ID Upload', badge: 'badge-neutral' };
    }
    return { key: 'Pending', label: 'Pending Review', badge: 'badge-warning' };
  };

  const resolveSignedUrl = async (path) => {
    if (!path) return null;
    return getSignedStorageUrl(path, 300);
  };

  const deleteStorageObjectIfPresent = async (storedPath, studentUserId) => {
    if (!storedPath) return;
    const clean = String(storedPath).replace(/^\/+/, '');
    if (!clean.startsWith('id-cards/')) return;

    const { data: fnData, error: fnErr } = await supabase.functions.invoke('delete-student-id-object', {
      body: {
        user_id: Number(studentUserId),
        id_card_path: clean,
      },
    });
    if (fnErr) {
      let msg = fnErr.message || 'Storage deletion failed.';
      if (fnErr.context && typeof fnErr.context.json === 'function') {
        const errBody = await fnErr.context.json().catch(() => null);
        if (errBody?.error) msg = errBody.error;
      }
      throw new Error(msg);
    }
    if (fnData?.error) {
      throw new Error(fnData.error);
    }
  };

  const openReasonDialog = ({ title, warningText, confirmLabel, confirmClass, defaultReason = '', onConfirm }) => {
    const existing = document.getElementById('admin-reason-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'admin-reason-modal';
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-card" style="max-width:460px;">
        <div class="flex-between mb-3">
          <h3 style="margin:0;">${escapeHtml(title)}</h3>
          <button type="button" id="close-reason-modal" class="btn btn-secondary btn-sm">✕</button>
        </div>
        ${warningText ? `<div class="alert alert-error mb-3">${escapeHtml(warningText)}</div>` : ''}
        <form id="admin-reason-form">
          <div class="form-group">
            <label class="form-label" for="admin-reason-input">Reason</label>
            <textarea class="textarea" id="admin-reason-input" rows="3" placeholder="Enter reason for the student..." required>${escapeHtml(defaultReason)}</textarea>
          </div>
          <div id="admin-reason-error" class="alert alert-error mb-3 hidden"></div>
          <div class="flex-gap">
            <button type="submit" id="confirm-reason-btn" class="btn ${confirmClass} btn-sm">${escapeHtml(confirmLabel)}</button>
            <button type="button" id="cancel-reason-btn" class="btn btn-secondary btn-sm">Cancel</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector('#close-reason-modal').addEventListener('click', close);
    modal.querySelector('#cancel-reason-btn').addEventListener('click', close);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });

    modal.querySelector('#admin-reason-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = modal.querySelector('#confirm-reason-btn');
      const errBox = modal.querySelector('#admin-reason-error');
      const reason = modal.querySelector('#admin-reason-input').value.trim();
      if (reason.length < 3) {
        errBox.textContent = 'Please enter a brief reason (at least 3 characters).';
        errBox.classList.remove('hidden');
        showToast('Please enter a brief reason (at least 3 characters).', 'error');
        return;
      }
      errBox.classList.add('hidden');
      errBox.textContent = '';
      setButtonLoading(btn, true, 'Processing...');
      try {
        await onConfirm(reason);
        close();
      } catch (err) {
        const msg = err?.message || 'Operation failed.';
        errBox.textContent = msg;
        errBox.classList.remove('hidden');
        showToast(msg, 'error');
      } finally {
        setButtonLoading(btn, false);
      }
    });
  };

  const handleApprove = async (student, onDone) => {
    try {
      const { data: res, error } = await supabase.rpc('admin_verify_student', {
        p_user_id: Number(student.user_id),
        p_action: 'Verified',
        p_admin_notes: 'Verified by campus admin.',
      });
      if (error) throw error;
      showToast(res?.message || 'Student College ID verified.');
      if (onDone) onDone();
      await loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleRejectOrReupload = (student, onDone) => {
    openReasonDialog({
      title: `Reject / Request Re-Upload — ${student.full_name}`,
      warningText: 'The student will be notified in their Profile section to upload a replacement College ID.',
      confirmLabel: 'Reject & Request Re-Upload',
      confirmClass: 'btn-danger',
      defaultReason: 'Blurry or invalid College ID. Please upload a clear photo or PDF.',
      onConfirm: async (reason) => {
        const { data: res, error } = await supabase.rpc('admin_verify_student', {
          p_user_id: Number(student.user_id),
          p_action: 'Re-Upload Requested',
          p_admin_notes: reason,
        });
        if (error) throw error;
        showToast(res?.message || 'Re-upload requested and student notified.');
        if (onDone) onDone();
        await loadAll();
      },
    });
  };

  const handleDeleteIdImage = (student, onDone) => {
    openReasonDialog({
      title: `Delete ID Image — ${student.full_name}`,
      warningText: "The student's College ID image will be permanently deleted from storage.",
      confirmLabel: 'Permanently Delete ID Image',
      confirmClass: 'btn-danger',
      defaultReason: 'Old College ID removed. Please upload a new College ID from your Profile.',
      onConfirm: async (reason) => {
        const { data: res, error } = await supabase.rpc('admin_delete_student_id_image', {
          p_reason: reason,
          p_user_id: Number(student.user_id),
        });
        if (error) {
          const raw = error.message || '';
          if (error.code === 'PGRST202' || raw.includes('Could not find the function')) {
            throw new Error('Delete function is unavailable in Supabase schema cache. Please reload schema and try again.');
          }
          if (error.code === '42501' || raw.toLowerCase().includes('admin access required')) {
            throw new Error('Permission denied: Only authorized admins can delete student ID images.');
          }
          if (raw.toLowerCase().includes('verification record not found')) {
            throw new Error('Missing student verification record for this student.');
          }
          throw new Error(`Database update failed: ${raw}`);
        }
        const pathToDelete = res?.old_id_card_path || student.id_card_path;
        if (pathToDelete) {
          await deleteStorageObjectIfPresent(pathToDelete, student.user_id);
        }
        showToast(res?.message || 'College ID image permanently deleted.');
        if (onDone) onDone();
        await loadAll();
      },
    });
  };

  const openAuditHistoryModal = async () => {
    const existing = document.getElementById('student-id-history-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'student-id-history-modal';
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-card" style="max-width:760px;">
        <div class="flex-between mb-3">
          <h2 style="margin:0;">Verification Audit History</h2>
          <button type="button" id="close-history-modal" class="btn btn-secondary btn-sm">Close</button>
        </div>
        <div id="history-modal-body"><p class="text-small text-muted">Loading audit logs...</p></div>
      </div>
    `;
    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector('#close-history-modal').addEventListener('click', close);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });

    try {
      const { data, error } = await supabase.rpc('admin_list_verification_history', { p_user_id: null });
      if (error) throw error;
      const logs = data?.logs || [];
      const body = modal.querySelector('#history-modal-body');
      if (logs.length === 0) {
        body.innerHTML = '<p class="text-small text-muted">No verification audit logs yet.</p>';
        return;
      }
      body.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Time</th><th>Student</th><th>Action</th><th>Status Change</th><th>Admin</th><th>Reason</th></tr></thead>
            <tbody>
              ${logs.map((l) => `
                <tr>
                  <td class="text-small">${escapeHtml(formatDateTime(l.created_at))}</td>
                  <td><strong>${escapeHtml(l.student_name)}</strong><div class="text-small text-muted">${escapeHtml(l.student_usn)}</div></td>
                  <td><span class="badge badge-neutral">${escapeHtml(l.action)}</span></td>
                  <td class="text-small">${escapeHtml(l.previous_status || '—')} → ${escapeHtml(l.new_status || '—')}</td>
                  <td class="text-small">${escapeHtml(l.admin_name || 'Student')}</td>
                  <td class="text-small" style="white-space:normal;min-width:160px;">${escapeHtml(l.reason || '—')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } catch (err) {
      modal.querySelector('#history-modal-body').innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  const openStudentModal = async (student) => {
    const existing = document.getElementById('student-id-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'student-id-modal';
    modal.className = 'modal-backdrop';
    const st = getDisplayState(student);
    const isPdf = (student.id_card_path || '').toLowerCase().endsWith('.pdf');
    const collegeName = student.college_name || 'S.G. Balekundri Institute of Technology';

    modal.innerHTML = `
      <div class="modal-card" style="max-width:680px;">
        <div class="flex-between mb-3">
          <div>
            <h2 style="margin:0;">${escapeHtml(student.full_name)}</h2>
            <p class="text-small text-muted" style="margin:2px 0 0;">${escapeHtml(student.usn)} · ${escapeHtml(student.email)}</p>
          </div>
          <button type="button" id="close-student-id-modal" class="btn btn-secondary btn-sm">Close</button>
        </div>
        <div class="student-id-details mb-3" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));padding:10px;border-radius:10px;background:var(--bg);border:1px solid var(--border);">
          <div class="student-id-row"><span class="student-id-label">Status:</span><span class="badge ${st.badge}">${escapeHtml(st.label)}</span></div>
          <div class="student-id-row"><span class="student-id-label">Course:</span><span class="student-id-val">${escapeHtml(student.department || '—')} · Sem ${student.semester || '—'}</span></div>
          <div class="student-id-row"><span class="student-id-label">USN:</span><span class="student-id-val">${escapeHtml(student.usn)}</span></div>
          <div class="student-id-row"><span class="student-id-label">College:</span><span class="student-id-val">${escapeHtml(collegeName)}</span></div>
          <div class="student-id-row"><span class="student-id-label">Email:</span><span class="student-id-val" title="${escapeHtml(student.email)}">${escapeHtml(student.email)}</span></div>
          ${student.created_at ? `<div class="student-id-row"><span class="student-id-label">Submitted:</span><span class="student-id-val">${escapeHtml(formatDateTime(student.created_at))}</span></div>` : ''}
          ${student.reviewed_at ? `<div class="student-id-row"><span class="student-id-label">Reviewed:</span><span class="student-id-val">${escapeHtml(formatDateTime(student.reviewed_at))}</span></div>` : ''}
        </div>
        ${student.admin_notes ? `<div class="alert alert-warning mb-3"><strong>Admin Note:</strong> ${escapeHtml(student.admin_notes)}</div>` : ''}
        <div id="student-id-modal-media" class="mb-3" style="text-align:center;">
          ${student.id_card_path ? '<p class="text-small text-muted">Loading College ID...</p>' : `<div class="empty-state"><p>${st.key === 'Rejected' ? 'ID Upload Required — student must upload a new College ID.' : 'Awaiting ID Upload — student has not submitted a new College ID yet.'}</p></div>`}
        </div>
        <div class="flex-gap">
          ${student.id_card_path ? '<button type="button" id="modal-open-original-btn" class="btn btn-secondary btn-sm">Open Original</button>' : ''}
          ${student.id_card_path ? '<button type="button" id="modal-approve-btn" class="btn btn-primary btn-sm">Approve</button>' : ''}
          <button type="button" id="modal-reject-btn" class="btn btn-secondary btn-sm">Reject / Re-Upload</button>
          ${student.id_card_path ? '<button type="button" id="modal-delete-id-btn" class="btn btn-danger btn-sm">Delete ID Image</button>' : ''}
          <button type="button" id="modal-close-btn" class="btn btn-secondary btn-sm">Close</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector('#close-student-id-modal').addEventListener('click', close);
    modal.querySelector('#modal-close-btn').addEventListener('click', close);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });

    if (student.id_card_path) {
      const mediaBox = modal.querySelector('#student-id-modal-media');
      const openBtn = modal.querySelector('#modal-open-original-btn');
      try {
        const url = await resolveSignedUrl(student.id_card_path);
        if (!url) throw new Error('ID file not found in storage.');
        if (isPdf) {
          mediaBox.innerHTML = `<div class="empty-state"><span class="badge badge-info mb-2">PDF Document</span><p class="text-small text-muted">Click "Open Original" to view the student's PDF College ID.</p></div>`;
        } else {
          mediaBox.innerHTML = `<img src="${escapeHtml(url)}" alt="ID card for ${escapeHtml(student.full_name)}" style="max-width:100%;max-height:440px;width:auto;height:auto;border-radius:10px;object-fit:contain;border:1px solid var(--border);">`;
        }
        openBtn.addEventListener('click', async () => {
          try {
            const freshUrl = await getSignedStorageUrl(student.id_card_path, 300);
            if (!freshUrl) throw new Error('ID file not found in storage.');
            window.open(freshUrl, '_blank', 'noopener,noreferrer');
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      } catch (err) {
        mediaBox.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
      }
    }

    modal.querySelector('#modal-approve-btn')?.addEventListener('click', () => handleApprove(student, close));
    modal.querySelector('#modal-reject-btn')?.addEventListener('click', () => handleRejectOrReupload(student, close));
    modal.querySelector('#modal-delete-id-btn')?.addEventListener('click', () => handleDeleteIdImage(student, close));
  };

  const renderGrid = async () => {
    const q = searchInput.value.trim().toLowerCase();
    const status = statusFilter.value;

    const filtered = allStudents.filter((s) => {
      const st = getDisplayState(s);
      const matchesStatus = status === 'All' || st.key === status;
      const matchesQuery = !q ||
        (s.full_name || '').toLowerCase().includes(q) ||
        (s.usn || '').toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });

    summaryEl.textContent = `Showing ${filtered.length} of ${allStudents.length} registered student${allStudents.length === 1 ? '' : 's'}`;

    if (filtered.length === 0) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;"><p>No matching student records found.</p></div>';
      return;
    }

    grid.innerHTML = filtered.map((s) => {
      const st = getDisplayState(s);
      const course = `${s.department || '—'} · Sem ${s.semester || '—'}`;
      const collegeName = s.college_name || 'S.G. Balekundri Institute of Technology';
      const isPdf = (s.id_card_path || '').toLowerCase().endsWith('.pdf');
      return `
        <article class="student-id-card">
          <div class="student-id-thumb-wrap" data-user-id="${s.user_id}" title="${s.id_card_path ? 'Click to view full size' : st.label}">
            ${s.id_card_path
              ? (isPdf
                  ? '<span class="badge badge-info">PDF ID Document</span><span class="student-id-zoom-hint">View Full Size</span>'
                  : `<img class="student-id-thumb" data-path="${escapeHtml(s.id_card_path)}" data-user-id="${s.user_id}" alt="ID Card of ${escapeHtml(s.full_name)}"><span class="student-id-zoom-hint">View Full Size</span>`)
              : `<span class="text-small text-muted">${st.key === 'Rejected' ? 'ID Upload Required' : 'Awaiting ID Upload'}</span>`}
          </div>
          <div class="student-id-header">
            <h3 class="student-id-name" title="${escapeHtml(s.full_name)}">${escapeHtml(s.full_name)}</h3>
            <span class="badge ${st.badge}">${escapeHtml(st.label)}</span>
          </div>
          <div class="student-id-details">
            <div class="student-id-row"><span class="student-id-label">USN:</span><span class="student-id-val">${escapeHtml(s.usn)}</span></div>
            <div class="student-id-row"><span class="student-id-label">Course:</span><span class="student-id-val" title="${escapeHtml(course)}">${escapeHtml(course)}</span></div>
            <div class="student-id-row"><span class="student-id-label">College:</span><span class="student-id-val" title="${escapeHtml(collegeName)}">${escapeHtml(collegeName)}</span></div>
            <div class="student-id-row"><span class="student-id-label">Email:</span><span class="student-id-val" title="${escapeHtml(s.email)}">${escapeHtml(s.email)}</span></div>
          </div>
          <div class="student-id-actions" style="flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm view-student-id-btn" data-user-id="${s.user_id}">View Full Size</button>
            ${s.id_card_path ? `<button type="button" class="btn btn-secondary btn-sm open-original-id-btn" data-path="${escapeHtml(s.id_card_path)}">Open Original</button>` : ''}
            ${s.id_card_path ? `<button type="button" class="btn btn-primary btn-sm card-approve-btn" data-user-id="${s.user_id}">Approve</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm card-reject-btn" data-user-id="${s.user_id}">Reject</button>
            ${s.id_card_path ? `<button type="button" class="btn btn-danger btn-sm card-delete-id-btn" data-user-id="${s.user_id}">Delete ID</button>` : ''}
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('.student-id-thumb').forEach(async (imgEl) => {
      try {
        const url = await resolveSignedUrl(imgEl.dataset.path);
        if (url) imgEl.src = url;
      } catch {
        imgEl.alt = 'Unable to load ID card preview';
      }
    });

    grid.querySelectorAll('.student-id-thumb-wrap, .view-student-id-btn').forEach((el) => {
      el.addEventListener('click', () => {
        const student = filtered.find((x) => Number(x.user_id) === Number(el.dataset.userId));
        if (student) openStudentModal(student);
      });
    });

    grid.querySelectorAll('.open-original-id-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const url = await getSignedStorageUrl(btn.dataset.path, 300);
          if (!url) throw new Error('ID file not found in storage.');
          window.open(url, '_blank', 'noopener,noreferrer');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    grid.querySelectorAll('.card-approve-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const student = filtered.find((x) => Number(x.user_id) === Number(btn.dataset.userId));
        if (student) handleApprove(student);
      });
    });

    grid.querySelectorAll('.card-reject-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const student = filtered.find((x) => Number(x.user_id) === Number(btn.dataset.userId));
        if (student) handleRejectOrReupload(student);
      });
    });

    grid.querySelectorAll('.card-delete-id-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const student = filtered.find((x) => Number(x.user_id) === Number(btn.dataset.userId));
        if (student) handleDeleteIdImage(student);
      });
    });
  };

  const loadAll = async () => {
    try {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1;"><p class="text-muted">Loading student ID records...</p></div>';
      const { data, error } = await supabase.rpc('admin_list_verifications', {
        p_status: 'All',
      });
      if (error) throw error;
      allStudents = data?.verifications || [];
      await renderGrid();
    } catch (err) {
      grid.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  const initialStatus = new URLSearchParams(window.location.search).get('status');
  if (initialStatus && ['All', 'Awaiting', 'Pending', 'Verified', 'Rejected'].includes(initialStatus)) {
    statusFilter.value = initialStatus;
  }

  searchInput.addEventListener('input', renderGrid);
  statusFilter.addEventListener('change', renderGrid);
  refreshBtn?.addEventListener('click', loadAll);
  historyBtn?.addEventListener('click', openAuditHistoryModal);

  if (!window._campusAdminStudentIdsRealtime) {
    window._campusAdminStudentIdsRealtime = supabase
      .channel('admin-student-ids-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'student_verifications' }, () => {
        loadAll();
      })
      .subscribe();
  }

  await loadAll();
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
  const statusFilter = document.getElementById('listings-status-filter');
  let allListings = [];

  const renderRows = () => {
    const filterVal = statusFilter ? statusFilter.value : 'All';
    const rows = filterVal === 'All'
      ? allListings
      : allListings.filter((i) => i.status === filterVal);

    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-muted">No product listings match this filter.</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map((i) => `
      <tr>
        <td><strong>${escapeHtml(i.name)}</strong></td>
        <td>${escapeHtml(i.category_name || '—')}</td>
        <td>${escapeHtml(i.owner_name || '—')} (${escapeHtml(i.owner_usn || '')})</td>
        <td>${formatCurrency(i.price_per_day)}/day</td>
        <td>
          <span class="badge ${statusBadgeClass(i.status)}">${escapeHtml(i.status)}</span>
          ${i.availability_locked ? '<span class="text-small text-muted" title="Admin locked">(Locked)</span>' : ''}
        </td>
        <td>${i.renter_name ? `${escapeHtml(i.renter_name)} (${escapeHtml(i.renter_usn || '')})` : '<span class="text-muted">—</span>'}</td>
        <td class="text-small">
          ${i.rental_start_time && i.rental_end_time
            ? `${escapeHtml(formatDateTime(i.rental_start_time))} → ${escapeHtml(formatDateTime(i.rental_end_time))}`
            : '<span class="text-muted">—</span>'}
        </td>
        <td>
          <select class="select adm-avail-select" data-id="${i.id}" style="width:auto;padding:4px 8px;font-size:12px;">
            ${['Available', 'Rented', 'Unavailable', 'Paused', 'Removed'].map((st) => `
              <option value="${st}" ${i.status === st ? 'selected' : ''}>${st}</option>
            `).join('')}
          </select>
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.adm-avail-select').forEach((sel) => {
      sel.addEventListener('change', async () => {
        try {
          const { data: res, error: mErr } = await supabase.rpc('admin_set_item_availability', {
            p_item_id: Number(sel.dataset.id),
            p_status: sel.value,
          });
          if (mErr) throw mErr;
          showToast(res?.message || 'Availability updated.');
          await load();
        } catch (err) {
          showToast(err.message, 'error');
          await load();
        }
      });
    });
  };

  const load = async () => {
    try {
      const { data, error } = await supabase.rpc('admin_list_listings_with_rentals');
      if (error) throw error;
      allListings = data?.listings || [];
      renderRows();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="8">${escapeHtml(err.message)}</td></tr>`;
    }
  };

  if (statusFilter) statusFilter.addEventListener('change', renderRows);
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
