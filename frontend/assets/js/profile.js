/**
 * Handles student Profile viewing, editing, listings, and verified reviews.
 */
import {
  supabase,
  escapeHtml,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  initStudentShell,
  renderItemCard,
  uploadImageToBucket,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const user = await initStudentShell('profile');
  if (!user) return;

  const mount = document.getElementById('profile-container');
  const targetId = new URLSearchParams(window.location.search).get('user_id');

  const load = async () => {
    try {
      const { data, error } = await supabase.rpc('get_user_profile', {
        p_target_user_id: targetId ? Number(targetId) : null,
      });
      if (error) throw error;

      const { profile: p, is_self, listings, reviews } = data;

      mount.innerHTML = `
        <div class="two-col-grid">
          <div>
            <div class="card mb-4">
              <div class="flex-between">
                <div>
                  <h1>${escapeHtml(p.full_name)}</h1>
                  <p class="text-small text-muted mt-1">USN: ${escapeHtml(p.usn)} · ${escapeHtml(p.department)} · Sem ${p.semester}</p>
                </div>
                <div class="flex-gap">
                  <span class="badge ${statusBadgeClass(p.verification_status)}">${escapeHtml(p.verification_status)}</span>
                  <span class="badge badge-neutral">★ ${Number(p.rating_avg || 0).toFixed(1)} (${p.rating_count})</span>
                </div>
              </div>

              ${is_self && p.verification_status !== 'Verified' ? `
                <div class="card mb-4" style="border-color:var(--warning);">
                  <h3 class="mb-2">College ID Verification</h3>
                  <p class="text-small text-muted mb-3">Upload or re-submit your college ID card (JPG, PNG, WEBP, max 2 MB) for admin approval.</p>
                  <form id="reupload-id-form" class="flex-gap" style="align-items:flex-end;">
                    <div class="form-group" style="flex:1;min-width:220px;margin-bottom:0;">
                      <label class="form-label" for="reupload_id_card">College ID Card Image</label>
                      <input class="input" type="file" id="reupload_id_card" name="id_card" accept="image/jpeg,image/png,image/webp" required>
                    </div>
                    <button type="submit" id="reupload-id-btn" class="btn btn-primary">Submit ID Card</button>
                  </form>
                </div>
              ` : ''}

              ${is_self ? `
                <div class="mt-4">
                  <h3 class="mb-3">Edit Profile</h3>
                  <form id="edit-profile-form">
                    <div class="form-row form-row-2">
                      <div class="form-group">
                        <label class="form-label" for="prof_name">Full Name</label>
                        <input class="input" type="text" id="prof_name" name="full_name" value="${escapeHtml(p.full_name)}" required>
                      </div>
                      <div class="form-group">
                        <label class="form-label" for="prof_mobile">Mobile</label>
                        <input class="input" type="tel" id="prof_mobile" name="mobile" value="${escapeHtml(p.mobile || '')}" maxlength="10" required>
                      </div>
                    </div>
                    <div class="form-row form-row-2">
                      <div class="form-group">
                        <label class="form-label" for="prof_dept">Department</label>
                        <input class="input" type="text" id="prof_dept" name="department" value="${escapeHtml(p.department)}" required>
                      </div>
                      <div class="form-group">
                        <label class="form-label" for="prof_sem">Semester</label>
                        <input class="input" type="number" id="prof_sem" name="semester" min="1" max="10" value="${p.semester}" required>
                      </div>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="prof_upi">UPI ID (Required to receive rental payments)</label>
                      <input class="input" type="text" id="prof_upi" name="upi_id" value="${escapeHtml(p.upi_id || '')}" placeholder="e.g. student@okaxis or username@ybl">
                    </div>
                    <button type="submit" id="save-profile-btn" class="btn btn-primary">Save Changes</button>
                  </form>
                </div>
              ` : `
                <div class="flex-gap mt-3">
                  <a href="messages.html?user_id=${p.id}" class="btn btn-secondary btn-sm">Message Student</a>
                  <button type="button" id="report-user-btn" class="btn btn-danger btn-sm">Report User</button>
                </div>
              `}
            </div>

            <div class="card mb-4">
              <div class="section-header">
                <h2>Available Listings (${listings.length})</h2>
                ${is_self ? '<a href="my-listings.html" class="btn btn-secondary btn-sm">Manage All</a>' : ''}
              </div>
              <div class="items-grid">
                ${listings.length === 0 ? '<p class="text-small text-muted">No active listings.</p>' : listings.map((item) => renderItemCard(item, { showAvailabilityBadge: false })).join('')}
              </div>
            </div>
          </div>

          <aside class="card">
            <h2 class="mb-3">Reviews (${reviews.length})</h2>
            ${reviews.length === 0 ? '<p class="text-small text-muted">No reviews yet.</p>' : reviews.map((r) => `
              <div style="border-bottom:1px solid var(--border);padding:10px 0;">
                <div class="flex-between">
                  <strong>${escapeHtml(r.reviewer_name)}</strong>
                  <span class="badge badge-success">★ ${r.overall_rating}/5</span>
                </div>
                <div class="text-small text-muted">${escapeHtml(r.item_name)}</div>
                <p class="text-small mt-1">${escapeHtml(r.comment || '')}</p>
              </div>
            `).join('')}
          </aside>
        </div>
      `;

      const reuploadForm = document.getElementById('reupload-id-form');
      if (reuploadForm) {
        reuploadForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = document.getElementById('reupload-id-btn');
          const file = reuploadForm.id_card.files?.[0];
          if (!file) {
            showToast('Please select your college ID card image.', 'error');
            return;
          }
          setButtonLoading(btn, true, 'Uploading...');
          try {
            const idCardPath = await uploadImageToBucket('id-cards', user.auth_user_id, file);
            const { error: subErr } = await supabase.rpc('submit_student_id_card', {
              p_id_card_path: idCardPath,
            });
            if (subErr) throw subErr;
            showToast('ID card submitted for admin verification.');
            load();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            setButtonLoading(btn, false);
          }
        });
      }

      const form = document.getElementById('edit-profile-form');
      if (form) {
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = document.getElementById('save-profile-btn');
          const full_name = form.full_name.value.trim();
          const mobile = form.mobile.value.trim();
          const department = form.department.value.trim();
          const semester = Number(form.semester.value);
          const upi_id = form.upi_id ? form.upi_id.value.trim().toLowerCase() : '';

          if (full_name.length < 2) {
            showToast('Please enter your full name.', 'error');
            return;
          }
          if (!/^[0-9]{10}$/.test(mobile)) {
            showToast('Please enter a valid 10-digit mobile number.', 'error');
            return;
          }
          if (department.length < 2 || semester < 1 || semester > 10) {
            showToast('Please enter valid department and semester.', 'error');
            return;
          }
          if (upi_id && !/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(upi_id)) {
            showToast('Please enter a valid UPI ID (e.g. student@okaxis).', 'error');
            return;
          }

          setButtonLoading(btn, true, 'Saving...');
          try {
            const { error: uErr } = await supabase
              .from('users')
              .update({ full_name, mobile, department, semester, upi_id: upi_id || null })
              .eq('id', user.id);
            if (uErr) throw uErr;
            showToast('Profile updated successfully.');
            load();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            setButtonLoading(btn, false);
          }
        });
      }

      const repBtn = document.getElementById('report-user-btn');
      if (repBtn) {
        repBtn.addEventListener('click', async () => {
          const reason = prompt('Reason for reporting this user:');
          if (!reason || reason.trim().length < 3) return;
          const details = prompt('Details:') || reason;
          try {
            const { error: repErr } = await supabase.from('reports').insert({
              reporter_id: user.id,
              target_type: 'user',
              target_id: Number(p.id),
              reason: reason.trim(),
              details: details.trim(),
            });
            if (repErr) throw repErr;
            showToast('Report submitted. The campus admin will review it shortly.');
          } catch (err) { showToast(err.message, 'error'); }
        });
      }
    } catch (err) {
      mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  await load();
});
