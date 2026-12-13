/**
 * Handles student Profile viewing, editing, listings, and verified reviews.
 */
import {
  supabase,
  escapeHtml,
  formatDateTime,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  initStudentShell,
  renderItemCard,
  uploadImageToBucket,
  getSignedStorageUrl,
  validateCollegeIdFile,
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
      let idState = {
        reupload_enabled: true,
        verification_status: p.verification_status,
        id_card_path: null,
        submitted_at: null,
        admin_notes: null,
      };
      if (is_self && p.role === 'student') {
        const { data: stData, error: stErr } = await supabase.rpc('get_my_id_verification_state');
        if (!stErr && stData) {
          idState = { ...idState, ...stData };
        }
      }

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

              ${is_self && p.role === 'student' ? `
                <div class="card mt-4 mb-4" style="border-color:var(--border);">
                  <div class="flex-between mb-2">
                    <h3 style="margin:0;">College ID Verification</h3>
                    <span class="badge ${statusBadgeClass(idState.verification_status)}">${escapeHtml(idState.verification_status === 'reupload_required' ? 'Re-Upload Required' : idState.verification_status)}</span>
                  </div>
                  ${idState.submitted_at ? `<p class="text-small text-muted mb-2">Submitted on: <strong>${escapeHtml(formatDateTime(idState.submitted_at))}</strong></p>` : ''}
                  ${(idState.verification_status === 'reupload_required' || idState.verification_status === 'Rejected') ? `
                    <div class="alert alert-error mb-3">
                      <div><strong>Your College ID verification requires a new upload. Please upload your College ID again.</strong></div>
                      ${idState.admin_notes ? `<div class="mt-1 text-small">Reason: ${escapeHtml(idState.admin_notes)}</div>` : ''}
                    </div>
                  ` : ''}
                  <div id="current-id-preview-wrap" class="mb-3">
                    ${idState.id_card_path ? '<p class="text-small text-muted">Loading College ID preview...</p>' : '<p class="text-small text-muted">No College ID image on file.</p>'}
                  </div>
                  ${idState.reupload_enabled ? `
                    <form id="reupload-id-form">
                      <div class="form-group">
                        <label class="form-label" for="reupload_id_card">Select College ID File</label>
                        <input class="input" type="file" id="reupload_id_card" name="id_card" accept="image/jpeg,image/png,application/pdf" required>
                        <div class="text-small text-muted mt-1">Accepted formats: JPG, JPEG, PNG, PDF</div>
                        <div class="text-small text-muted">Maximum file size: 2 MB</div>
                        <div id="reupload-id-error" class="field-error"></div>
                      </div>
                      <div id="reupload-id-preview" class="mb-3 hidden"></div>
                      <button type="submit" id="reupload-id-btn" class="btn btn-primary btn-sm">
                        ${idState.id_card_path ? 'Replace ID' : 'Upload College ID'}
                      </button>
                    </form>
                  ` : `
                    <div class="alert alert-warning" style="margin:0;">College ID re-upload is currently closed.</div>
                  `}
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

      if (is_self && idState.id_card_path) {
        const curWrap = document.getElementById('current-id-preview-wrap');
        if (curWrap) {
          try {
            const signedUrl = await getSignedStorageUrl(idState.id_card_path, 180);
            if (signedUrl) {
              if (idState.id_card_path.toLowerCase().endsWith('.pdf')) {
                curWrap.innerHTML = `<a href="${escapeHtml(signedUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">View Uploaded College ID (PDF)</a>`;
              } else {
                curWrap.innerHTML = `<img src="${escapeHtml(signedUrl)}" alt="Your College ID" style="max-width:260px;max-height:150px;width:auto;height:auto;object-fit:contain;border-radius:10px;border:1px solid var(--border);display:block;">`;
              }
            } else {
              curWrap.innerHTML = '<p class="text-small text-muted">College ID image unavailable.</p>';
            }
          } catch {
            curWrap.innerHTML = '<p class="text-small text-muted">Unable to load College ID preview.</p>';
          }
        }
      }

      const reuploadForm = document.getElementById('reupload-id-form');
      if (reuploadForm) {
        const fileInput = document.getElementById('reupload_id_card');
        const previewEl = document.getElementById('reupload-id-preview');
        const errEl = document.getElementById('reupload-id-error');

        fileInput?.addEventListener('change', () => {
          if (errEl) errEl.textContent = '';
          if (previewEl) {
            previewEl.innerHTML = '';
            previewEl.classList.add('hidden');
          }
          const file = fileInput.files?.[0];
          if (!file) return;
          const valErr = validateCollegeIdFile(file);
          if (valErr) {
            if (errEl) errEl.textContent = valErr;
            showToast(valErr, 'error');
            fileInput.value = '';
            return;
          }
          if (previewEl) {
            const sizeLabel = file.size >= 1024 * 1024
              ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
              : `${Math.max(1, Math.round(file.size / 1024))} KB`;
            if (file.type === 'application/pdf') {
              previewEl.innerHTML = `
                <div class="flex-gap" style="padding:10px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--border);">
                  <span class="badge badge-info">PDF</span>
                  <span class="text-small"><strong>${escapeHtml(file.name)}</strong> (${sizeLabel})</span>
                </div>
              `;
            } else {
              const objUrl = URL.createObjectURL(file);
              previewEl.innerHTML = `
                <div class="text-small text-muted mb-1">${escapeHtml(file.name)} (${sizeLabel})</div>
                <img src="${objUrl}" alt="New College ID Preview" style="max-width:260px;max-height:150px;width:auto;height:auto;object-fit:contain;border-radius:10px;border:1px solid var(--border);">
              `;
            }
            previewEl.classList.remove('hidden');
          }
        });

        reuploadForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = document.getElementById('reupload-id-btn');
          const file = reuploadForm.id_card.files?.[0];
          if (!file) {
            showToast('Please select your college ID file.', 'error');
            return;
          }
          const valErr = validateCollegeIdFile(file);
          if (valErr) {
            if (errEl) errEl.textContent = valErr;
            showToast(valErr, 'error');
            return;
          }
          setButtonLoading(btn, true, 'Uploading...');
          let uploadedPath = null;
          try {
            uploadedPath = await uploadImageToBucket('id-cards', user.auth_user_id, file);
            const { data: subRes, error: subErr } = await supabase.rpc('submit_student_id_card', {
              p_id_card_path: uploadedPath,
            });
            if (subErr) {
              // Clean up newly uploaded file if database update fails
              if (uploadedPath) {
                await supabase.storage.from('id-cards').remove([uploadedPath]).catch(() => {});
              }
              throw subErr;
            }
            const prevPath = subRes?.previous_id_card_path;
            if (prevPath && prevPath !== uploadedPath && prevPath.startsWith(`${user.auth_user_id}/`)) {
              await supabase.storage.from('id-cards').remove([prevPath]).catch(() => {});
            }
            showToast(subRes?.message || 'Your College ID has been submitted for verification.');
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

  const isSelf = !targetId || Number(targetId) === Number(user.id);
  if (isSelf && user.role === 'student') {
    const verifChannel = supabase
      .channel(`profile-id-sync-${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'student_verifications',
          filter: `user_id=eq.${user.id}`,
        },
        () => {
          load();
        },
      )
      .subscribe();

    window.addEventListener('beforeunload', () => {
      supabase.removeChannel(verifChannel).catch(() => {});
    });
  }
});
