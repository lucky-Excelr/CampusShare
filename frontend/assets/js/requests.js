/**
 * Handles Required Item Board and Request Details / Offers pages.
 */
import {
  supabase,
  assetUrl,
  escapeHtml,
  formatCurrency,
  formatDateTime,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  showFieldErrors,
  initStudentShell,
  renderRequestCardMedia,
  renderSkeletonGrid,
  uploadImageToBucket,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;
  const user = await initStudentShell('required');
  if (!user) return;

  if (page === 'required') await initRequiredBoard(user);
  if (page === 'request-details') await initRequestDetails(user);
});

const PENCIL_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>';

function validateBudgetRange(minRaw, maxRaw) {
  const minStr = String(minRaw ?? '').trim();
  const maxStr = String(maxRaw ?? '').trim();
  if (minStr === '' || maxStr === '') return 'Budget must be between ₹0 and ₹2,000.';
  const minVal = Number(minStr);
  const maxVal = Number(maxStr);
  if (Number.isNaN(minVal) || Number.isNaN(maxVal) || minVal < 0 || maxVal > 2000) {
    return 'Budget must be between ₹0 and ₹2,000.';
  }
  if (minVal > maxVal) {
    return 'Minimum budget cannot exceed maximum budget.';
  }
  return null;
}

function getRequestBudgetBounds(req) {
  if (req.budget_min != null && req.budget_max != null) {
    return { min: Number(req.budget_min), max: Number(req.budget_max) };
  }
  const match = (req.additional_notes || '').match(/Budget Range:\s*₹(\d+)\s*–\s*₹(\d+)/);
  if (match) {
    return { min: Number(match[1]), max: Number(match[2]) };
  }
  const fallback = Math.min(2000, Math.max(0, Number(req.budget_amount || 2000)));
  return { min: 0, max: fallback };
}

function openEditRequestModal({ req, categories, user, onSaved }) {
  const existing = document.getElementById('edit-request-modal');
  if (existing) existing.remove();

  const bounds = getRequestBudgetBounds(req);
  const toLocalDT = (iso) => {
    const d = iso ? new Date(iso) : new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };

  let newFile = null;
  let removeExistingImage = false;
  let isSaving = false;

  const modal = document.createElement('div');
  modal.id = 'edit-request-modal';
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-card" style="max-width:580px;">
      <div class="flex-between mb-3">
        <h2 style="margin:0;">Edit Required Item Request</h2>
        <button type="button" id="close-edit-req-modal" class="btn btn-secondary btn-sm">Close</button>
      </div>
      <div id="edit-req-alert"></div>
      <form id="edit-request-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="edit_req_name">Item Name</label>
          <input class="input" type="text" id="edit_req_name" name="item_name" value="${escapeHtml(req.item_name)}" required>
          <div class="field-error" data-error-for="item_name"></div>
        </div>
        <div class="form-row form-row-2">
          <div class="form-group">
            <label class="form-label" for="edit_req_cat">Category</label>
            <select class="select" id="edit_req_cat" name="category_id">
              <option value="">Any Category</option>
              ${(categories || []).map((c) => `<option value="${c.id}" ${Number(req.category_id) === Number(c.id) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="edit_req_qty">Quantity</label>
            <input class="input" type="number" id="edit_req_qty" name="quantity" min="1" value="${Number(req.quantity || 1)}" required>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="edit_req_desc">Description</label>
          <textarea class="textarea" id="edit_req_desc" name="description" required>${escapeHtml(req.description || '')}</textarea>
          <div class="field-error" data-error-for="description"></div>
        </div>
        <div class="form-row form-row-2">
          <div class="form-group">
            <label class="form-label" for="edit_req_date">Required Date &amp; Time</label>
            <input class="input" type="datetime-local" id="edit_req_date" name="required_date" value="${toLocalDT(req.required_date)}" required>
            <div class="field-error" data-error-for="required_date"></div>
          </div>
          <div class="form-group">
            <label class="form-label" for="edit_req_loc">Campus Pickup Location</label>
            <input class="input" type="text" id="edit_req_loc" name="pickup_location" value="${escapeHtml(req.pickup_location || '')}" required>
            <div class="field-error" data-error-for="pickup_location"></div>
          </div>
        </div>
        <div class="form-group">
          <div class="budget-range-box">
            <div class="budget-range-header">
              <label class="form-label" style="margin:0;">Budget Range</label>
              <span id="edit-budget-display" class="budget-range-value">₹${Math.round(bounds.min)} – ₹${Math.round(bounds.max)}</span>
            </div>
            <div class="dual-range-wrap">
              <div class="dual-range-track">
                <div id="edit-budget-fill" class="dual-range-fill"></div>
              </div>
              <input type="range" id="edit_budget_min_range" class="dual-range-input" min="0" max="2000" step="10" value="${Math.round(bounds.min)}">
              <input type="range" id="edit_budget_max_range" class="dual-range-input" min="0" max="2000" step="10" value="${Math.round(bounds.max)}">
            </div>
            <div class="budget-range-inputs">
              <div>
                <label class="budget-range-field-label" for="edit_budget_min">Minimum Budget (₹)</label>
                <input class="input" type="number" id="edit_budget_min" name="budget_min" min="0" max="2000" step="1" value="${Math.round(bounds.min)}" required>
              </div>
              <div>
                <label class="budget-range-field-label" for="edit_budget_max">Maximum Budget (₹)</label>
                <input class="input" type="number" id="edit_budget_max" name="budget_max" min="0" max="2000" step="1" value="${Math.round(bounds.max)}" required>
              </div>
            </div>
          </div>
          <div class="field-error" data-error-for="budget_range"></div>
        </div>
        <div class="form-group">
          <label class="form-label">Request Image (optional · JPG, JPEG, PNG, WEBP, max 2 MB)</label>
          <div id="edit-req-img-box" class="mb-2"></div>
          <input type="file" id="edit_req_photo_input" accept="image/jpeg,image/png,image/webp" class="hidden">
          <div class="flex-gap">
            <button type="button" id="edit-req-replace-img-btn" class="btn btn-secondary btn-sm">Edit Image / Replace Image</button>
            <button type="button" id="edit-req-remove-img-btn" class="btn btn-danger btn-sm ${req.reference_photo ? '' : 'hidden'}">Remove Image</button>
          </div>
          <div class="field-error" data-error-for="reference_photo"></div>
        </div>
        <div class="flex-gap mt-3">
          <button type="submit" id="save-edit-req-btn" class="btn btn-primary">Save Changes</button>
          <button type="button" id="cancel-edit-req-btn" class="btn btn-secondary">Cancel</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.querySelector('#close-edit-req-modal').addEventListener('click', close);
  modal.querySelector('#cancel-edit-req-btn').addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  const editForm = modal.querySelector('#edit-request-form');
  const minR = modal.querySelector('#edit_budget_min_range');
  const maxR = modal.querySelector('#edit_budget_max_range');
  const minI = modal.querySelector('#edit_budget_min');
  const maxI = modal.querySelector('#edit_budget_max');
  const disp = modal.querySelector('#edit-budget-display');
  const fill = modal.querySelector('#edit-budget-fill');
  const rangeErr = editForm.querySelector('[data-error-for="budget_range"]');

  const syncEditBudget = (lo, hi) => {
    const sLo = Math.min(2000, Math.max(0, Math.round(lo)));
    const sHi = Math.min(2000, Math.max(sLo, Math.round(hi)));
    minR.value = String(sLo);
    maxR.value = String(sHi);
    minI.value = String(sLo);
    maxI.value = String(sHi);
    disp.textContent = `₹${sLo} – ₹${sHi}`;
    fill.style.left = `${(sLo / 2000) * 100}%`;
    fill.style.right = `${100 - (sHi / 2000) * 100}%`;
    if (rangeErr) rangeErr.textContent = '';
  };
  syncEditBudget(bounds.min, bounds.max);

  minR.addEventListener('input', () => syncEditBudget(Math.min(Number(minR.value), Number(maxR.value)), Number(maxR.value)));
  maxR.addEventListener('input', () => syncEditBudget(Number(minR.value), Math.max(Number(maxR.value), Number(minR.value))));
  const syncManualEditBudget = () => {
    const err = validateBudgetRange(minI.value, maxI.value);
    if (err) {
      if (rangeErr) rangeErr.textContent = err;
      return;
    }
    syncEditBudget(Number(minI.value), Number(maxI.value));
  };
  minI.addEventListener('input', syncManualEditBudget);
  maxI.addEventListener('input', syncManualEditBudget);

  const imgBox = modal.querySelector('#edit-req-img-box');
  const fileInput = modal.querySelector('#edit_req_photo_input');
  const replaceBtn = modal.querySelector('#edit-req-replace-img-btn');
  const removeImgBtn = modal.querySelector('#edit-req-remove-img-btn');
  const photoErr = editForm.querySelector('[data-error-for="reference_photo"]');

  const renderImgPreview = () => {
    if (newFile) {
      const objUrl = URL.createObjectURL(newFile);
      imgBox.innerHTML = `<img src="${objUrl}" alt="Replacement preview" style="max-height:150px;border-radius:10px;border:1px solid var(--border);object-fit:contain;">`;
      removeImgBtn.classList.remove('hidden');
    } else if (!removeExistingImage && req.reference_photo) {
      imgBox.innerHTML = `<img src="${escapeHtml(assetUrl(req.reference_photo))}" alt="${escapeHtml(req.item_name)}" style="max-height:150px;border-radius:10px;border:1px solid var(--border);object-fit:contain;">`;
      removeImgBtn.classList.remove('hidden');
    } else {
      imgBox.innerHTML = '<p class="text-small text-muted">No image attached.</p>';
      removeImgBtn.classList.add('hidden');
    }
  };
  renderImgPreview();

  replaceBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (photoErr) photoErr.textContent = '';
    const f = fileInput.files?.[0];
    if (!f) return;
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(f.type)) {
      if (photoErr) photoErr.textContent = 'Only JPG, JPEG, PNG, and WEBP images are allowed.';
      fileInput.value = '';
      return;
    }
    if (f.size > 2 * 1024 * 1024) {
      if (photoErr) photoErr.textContent = 'Image size must be 2 MB or less.';
      fileInput.value = '';
      return;
    }
    newFile = f;
    removeExistingImage = false;
    renderImgPreview();
  });

  removeImgBtn.addEventListener('click', () => {
    newFile = null;
    fileInput.value = '';
    removeExistingImage = true;
    renderImgPreview();
  });

  editForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isSaving) return;
    const saveBtn = modal.querySelector('#save-edit-req-btn');
    const alertBox = modal.querySelector('#edit-req-alert');
    alertBox.innerHTML = '';
    showFieldErrors(editForm, {});

    const item_name = editForm.item_name.value.trim();
    const category_id = Number(editForm.category_id.value || 0);
    const quantity = Math.max(1, Number(editForm.quantity.value || 1));
    const description = editForm.description.value.trim();
    const required_date = editForm.required_date.value;
    const pickup_location = editForm.pickup_location.value.trim();

    const errors = {};
    if (item_name.length < 3) errors.item_name = 'Please enter the item name (at least 3 characters).';
    if (description.length < 10) errors.description = 'Please describe what you need (at least 10 characters).';
    if (!required_date) errors.required_date = 'Please pick a valid required date/time.';
    if (pickup_location.length < 3) errors.pickup_location = 'Please enter a campus pickup location.';
    const bErr = validateBudgetRange(minI.value, maxI.value);
    if (bErr) errors.budget_range = bErr;

    if (Object.keys(errors).length > 0) {
      showFieldErrors(editForm, errors);
      alertBox.innerHTML = '<div class="alert alert-error">Please fix the highlighted fields.</div>';
      return;
    }

    const budget_min = Number(Number(minI.value).toFixed(2));
    const budget_max = Number(Number(maxI.value).toFixed(2));
    const oldPhotoPath = req.reference_photo || null;
    let nextPhotoPath = removeExistingImage ? null : oldPhotoPath;

    isSaving = true;
    setButtonLoading(saveBtn, true, 'Saving...');
    try {
      if (newFile) {
        nextPhotoPath = await uploadImageToBucket('request-images', user.auth_user_id, newFile);
      }

      const cleanedNotes = (req.additional_notes || '')
        .replace(/\s*\|\s*Budget Range:\s*₹\d+\s*–\s*₹\d+/g, '')
        .replace(/^Budget Range:\s*₹\d+\s*–\s*₹\d+$/g, '')
        .trim();

      const updateBase = {
        item_name,
        category_id: category_id > 0 ? category_id : null,
        quantity,
        description,
        required_date: new Date(required_date).toISOString(),
        pickup_location,
        reference_photo: nextPhotoPath,
        budget_amount: budget_max,
        additional_notes: cleanedNotes || null,
      };

      let { error: updErr } = await supabase
        .from('required_item_requests')
        .update({
          ...updateBase,
          budget_min,
          budget_max,
        })
        .eq('id', Number(req.id));

      if (updErr && (updErr.code === 'PGRST204' || /budget_(min|max)/i.test(updErr.message || ''))) {
        const rangeNote = `Budget Range: ₹${Math.round(budget_min)} – ₹${Math.round(budget_max)}`;
        const fbRes = await supabase
          .from('required_item_requests')
          .update({
            ...updateBase,
            additional_notes: cleanedNotes ? `${cleanedNotes} | ${rangeNote}` : rangeNote,
          })
          .eq('id', Number(req.id));
        updErr = fbRes.error;
      }

      if (updErr) throw updErr;

      // Clean up previous image ONLY after DB update succeeds
      if (oldPhotoPath && oldPhotoPath !== nextPhotoPath) {
        const cleanOld = oldPhotoPath.replace(/^\/+/, '').replace(/^request-images\//, '');
        if (cleanOld && !cleanOld.startsWith('http')) {
          await supabase.storage.from('request-images').remove([cleanOld]);
        }
      }

      showToast('Request updated!');
      close();
      if (onSaved) await onSaved();
    } catch (err) {
      alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    } finally {
      isSaving = false;
      setButtonLoading(saveBtn, false);
    }
  });
}

async function initRequiredBoard(user) {
  const grid = document.getElementById('requests-board-grid');
  const qInput = document.getElementById('req-search-q');
  const statusSelect = document.getElementById('req-status-filter');
  const mineCheck = document.getElementById('req-mine-only');

  const modal = document.getElementById('post-request-modal');
  document.getElementById('open-post-request-btn').addEventListener('click', () => modal.classList.remove('hidden'));
  document.getElementById('close-post-request-btn').addEventListener('click', () => modal.classList.add('hidden'));

  let categoriesList = [];
  try {
    const { data: catData } = await supabase.rpc('get_categories_with_counts');
    categoriesList = catData?.categories || [];
    document.getElementById('req_category_id').innerHTML = '<option value="">Any Category</option>' +
      categoriesList.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  } catch { /* ignore */ }

  const loadRequests = async () => {
    grid.innerHTML = renderSkeletonGrid(4);
    try {
      const { data, error } = await supabase.rpc('list_required_requests', {
        p_q: qInput.value.trim(),
        p_status: statusSelect.value,
        p_mine: mineCheck.checked,
        p_limit: 30,
      });
      if (error) throw error;
      const list = data?.requests || [];
      if (list.length === 0) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>No requests match your filters.</p></div>`;
        return;
      }
      grid.innerHTML = list.map((r) => {
        const isMine = Number(r.requester_id) === Number(user.id);
        const canEdit = isMine || user.role === 'admin';
        return `
          <div class="card" style="display:flex;flex-direction:column;gap:8px;">
            ${renderRequestCardMedia(r)}
            <div class="flex-between">
              <span class="text-small text-muted">${escapeHtml(r.category_name || 'Any Category')}</span>
              <span class="text-small text-muted">${r.offer_count} offer(s)</span>
            </div>
            <h3>${escapeHtml(r.item_name)}</h3>
            <p class="text-small text-secondary">${escapeHtml(r.description.slice(0, 100))}${r.description.length > 100 ? '...' : ''}</p>
            <div class="text-small text-muted">Qty: ${r.quantity} · Needed: ${formatDateTime(r.required_date)}</div>
            <div class="text-small text-muted">By ${escapeHtml(r.requester_name || 'Student')}</div>
            <div class="text-price">Budget ${r.budget_min != null && r.budget_max != null ? `${formatCurrency(r.budget_min)} – ${formatCurrency(r.budget_max)}` : ((r.additional_notes || '').match(/Budget Range:\s*(₹\d+\s*–\s*₹\d+)/)?.[1] || formatCurrency(r.budget_amount))}</div>
            <div class="flex-gap mt-2">
              <a href="request-details.html?id=${r.id}" class="btn ${isMine ? 'btn-primary' : 'btn-accent'} btn-sm" style="flex:1;text-align:center;">
                ${isMine ? 'View Offers' : 'Respond to Request'}
              </a>
              ${canEdit ? `<button type="button" class="btn btn-secondary btn-sm edit-request-btn" data-id="${r.id}" title="Edit Request">${PENCIL_ICON} Edit</button>` : ''}
            </div>
          </div>
        `;
      }).join('');

      grid.querySelectorAll('.edit-request-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const reqObj = list.find((x) => Number(x.id) === Number(btn.dataset.id));
          if (!reqObj) return;
          openEditRequestModal({
            req: reqObj,
            categories: categoriesList,
            user,
            onSaved: loadRequests,
          });
        });
      });
    } catch (err) {
      grid.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  qInput.addEventListener('input', loadRequests);
  statusSelect.addEventListener('change', loadRequests);
  mineCheck.addEventListener('change', loadRequests);

  const form = document.getElementById('post-request-form');
  const minRangeEl = document.getElementById('budget_min_range');
  const maxRangeEl = document.getElementById('budget_max_range');
  const minInputEl = document.getElementById('budget_min');
  const maxInputEl = document.getElementById('budget_max');
  const rangeDisplayEl = document.getElementById('budget-range-display');
  const rangeFillEl = document.getElementById('budget-range-fill');
  const rangeErrEl = form.querySelector('[data-error-for="budget_range"]');

  const validateBudgetRange = (minRaw, maxRaw) => {
    const minStr = String(minRaw ?? '').trim();
    const maxStr = String(maxRaw ?? '').trim();
    if (minStr === '' || maxStr === '') return 'Budget must be between ₹0 and ₹2,000.';
    const minVal = Number(minStr);
    const maxVal = Number(maxStr);
    if (Number.isNaN(minVal) || Number.isNaN(maxVal) || minVal < 0 || maxVal > 2000) {
      return 'Budget must be between ₹0 and ₹2,000.';
    }
    if (minVal > maxVal) {
      return 'Minimum budget cannot exceed maximum budget.';
    }
    return null;
  };

  const syncBudgetUI = (minVal, maxVal) => {
    const safeMin = Math.min(2000, Math.max(0, Math.round(minVal)));
    const safeMax = Math.min(2000, Math.max(safeMin, Math.round(maxVal)));
    if (minRangeEl) {
      minRangeEl.max = '2000';
      minRangeEl.value = String(safeMin);
    }
    if (maxRangeEl) {
      maxRangeEl.max = '2000';
      maxRangeEl.value = String(safeMax);
    }
    if (minInputEl) minInputEl.value = String(safeMin);
    if (maxInputEl) maxInputEl.value = String(safeMax);
    if (rangeDisplayEl) rangeDisplayEl.textContent = `₹${safeMin} – ₹${safeMax}`;
    if (rangeFillEl) {
      rangeFillEl.style.left = `${(safeMin / 2000) * 100}%`;
      rangeFillEl.style.right = `${100 - (safeMax / 2000) * 100}%`;
    }
    if (rangeErrEl) rangeErrEl.textContent = '';
  };

  if (minRangeEl && maxRangeEl && minInputEl && maxInputEl) {
    minRangeEl.addEventListener('input', () => {
      const nextMin = Math.min(Number(minRangeEl.value), Number(maxRangeEl.value));
      syncBudgetUI(nextMin, Number(maxRangeEl.value));
    });
    maxRangeEl.addEventListener('input', () => {
      const nextMax = Math.max(Number(maxRangeEl.value), Number(minRangeEl.value));
      syncBudgetUI(Number(minRangeEl.value), nextMax);
    });
    const handleManualInput = () => {
      const err = validateBudgetRange(minInputEl.value, maxInputEl.value);
      if (err) {
        if (rangeErrEl) rangeErrEl.textContent = err;
        return;
      }
      syncBudgetUI(Number(minInputEl.value), Number(maxInputEl.value));
    };
    minInputEl.addEventListener('input', handleManualInput);
    maxInputEl.addEventListener('input', handleManualInput);
    minInputEl.addEventListener('blur', handleManualInput);
    maxInputEl.addEventListener('blur', handleManualInput);
    syncBudgetUI(0, 2000);
  }

  let isSubmitting = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    const btn = document.getElementById('post-request-submit');
    const alertBox = document.getElementById('post-request-alert');
    alertBox.innerHTML = '';
    showFieldErrors(form, {});

    if (user.role !== 'admin' && user.verification_status !== 'Verified') {
      alertBox.innerHTML = '<div class="alert alert-error">Only verified students can post requests.</div>';
      return;
    }

    const item_name = form.item_name.value.trim();
    const category_id = Number(form.category_id.value || 0);
    const description = form.description.value.trim();
    const quantity = Math.max(1, Number(form.quantity.value || 1));
    const required_date = form.required_date.value;
    const duration_value = Math.max(1, Number(form.duration_value.value || 1));
    const duration_unit = form.duration_unit.value === 'hours' ? 'hours' : 'days';
    const budgetMinRaw = minInputEl ? minInputEl.value : '0';
    const budgetMaxRaw = maxInputEl ? maxInputEl.value : '500';
    const budget_unit = duration_unit === 'hours' ? 'hour' : 'day';
    const pickup_location = form.pickup_location.value.trim();
    const additional_notes = form.additional_notes?.value.trim() || '';
    const refFile = form.reference_photo?.files?.[0];

    const errors = {};
    if (item_name.length < 3) errors.item_name = 'Please enter the item name (at least 3 characters).';
    if (description.length < 10) errors.description = 'Please describe what you need (at least 10 characters).';
    if (!required_date || new Date(required_date).getTime() < Date.now() - 3600000) {
      errors.required_date = 'Please pick a valid required date/time.';
    }
    const budgetErr = validateBudgetRange(budgetMinRaw, budgetMaxRaw);
    if (budgetErr) errors.budget_range = budgetErr;
    if (pickup_location.length < 3) errors.pickup_location = 'Please enter a campus pickup location.';

    if (Object.keys(errors).length > 0) {
      showFieldErrors(form, errors);
      alertBox.innerHTML = '<div class="alert alert-error">Please fix the highlighted fields.</div>';
      return;
    }

    const budget_min = Number(Number(budgetMinRaw).toFixed(2));
    const budget_max = Number(Number(budgetMaxRaw).toFixed(2));

    isSubmitting = true;
    setButtonLoading(btn, true, 'Posting...');
    try {
      const reference_photo = refFile
        ? await uploadImageToBucket('request-images', user.auth_user_id, refFile)
        : null;

      const basePayload = {
        requester_id: user.id,
        category_id: category_id > 0 ? category_id : null,
        item_name,
        reference_photo,
        description,
        quantity,
        required_date: new Date(required_date).toISOString(),
        duration_value,
        duration_unit,
        budget_amount: budget_max,
        budget_unit,
        pickup_location,
        additional_notes: additional_notes || null,
        status: 'Open',
      };

      let { error } = await supabase.from('required_item_requests').insert({
        ...basePayload,
        budget_min,
        budget_max,
      });

      // Graceful fallback if 020_request_budget_range.sql hasn't been executed in Supabase yet
      if (error && (error.code === 'PGRST204' || /budget_(min|max)/i.test(error.message || ''))) {
        const rangeNote = `Budget Range: ₹${Math.round(budget_min)} – ₹${Math.round(budget_max)}`;
        const fallbackRes = await supabase.from('required_item_requests').insert({
          ...basePayload,
          additional_notes: additional_notes ? `${additional_notes} | ${rangeNote}` : rangeNote,
        });
        error = fallbackRes.error;
      }
      if (error) throw error;

      showToast('Request posted to the Required Item Board!');
      modal.classList.add('hidden');
      form.reset();
      syncBudgetUI(0, 2000);
      await loadRequests();
    } catch (err) {
      alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    } finally {
      isSubmitting = false;
      setButtonLoading(btn, false);
    }
  });

  await loadRequests();
  if (!window._campusBoardReqRealtime) {
    window._campusBoardReqRealtime = supabase
      .channel('board-required-requests-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'required_item_requests' }, () => {
        loadRequests();
      })
      .subscribe();
  }
}

async function initRequestDetails(user) {
  const mount = document.getElementById('request-details-container');
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    mount.innerHTML = '<div class="error-state"><p>No request specified.</p></div>';
    return;
  }

  try {
    const { data, error } = await supabase.rpc('get_request_details', {
      p_request_id: Number(id),
    });
    if (error) throw error;

    const { request: req, offers, is_requester } = data;

    mount.innerHTML = `
      <div class="two-col-grid">
        <div>
          <div class="card mb-4">
            <div class="flex-between mb-2">
              <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
              <span class="text-small text-muted">Posted by ${escapeHtml(req.requester_name)} (${escapeHtml(req.requester_department)})</span>
            </div>
            <h1>${escapeHtml(req.item_name)}</h1>
            ${req.reference_photo ? `<img src="${escapeHtml(assetUrl(req.reference_photo))}" alt="${escapeHtml(req.item_name)}" style="max-height:240px;border-radius:12px;margin:12px 0;">` : ''}
            <p class="mt-3">${escapeHtml(req.description)}</p>
            <div class="price-breakdown">
              <div class="price-row"><span>Quantity Needed</span><span>${req.quantity}</span></div>
              <div class="price-row"><span>Required From</span><span>${formatDateTime(req.required_date)}</span></div>
              <div class="price-row"><span>Duration</span><span>${req.duration_value} ${escapeHtml(req.duration_unit)}</span></div>
              <div class="price-row"><span>Campus Pickup</span><span>${escapeHtml(req.pickup_location)}</span></div>
              <div class="price-row total"><span>Target Budget Range</span><span>${req.budget_min != null && req.budget_max != null ? `${formatCurrency(req.budget_min)} – ${formatCurrency(req.budget_max)}` : ((req.additional_notes || '').match(/Budget Range:\s*(₹\d+\s*–\s*₹\d+)/)?.[1] || formatCurrency(req.budget_amount))}</span></div>
            </div>
            ${(is_requester || user.role === 'admin') && ['Open', 'Offers Received'].includes(req.status) ? `
              <div class="flex-gap mt-3">
                <button type="button" id="edit-req-details-btn" class="btn btn-primary btn-sm">${PENCIL_ICON} Edit Request</button>
                <button type="button" id="close-req-btn" class="btn btn-secondary btn-sm">Close Request</button>
                <button type="button" id="delete-req-btn" class="btn btn-danger btn-sm">Delete Request</button>
              </div>
            ` : ''}
          </div>

          <div class="card">
            <h2 class="mb-3">Offers Received (${offers.length})</h2>
            ${offers.length === 0 ? '<p class="text-muted">No offers yet.</p>' : offers.map((o) => `
              <div class="card mb-3" style="background:var(--bg);">
                <div class="flex-between mb-2">
                  <div>
                    <strong>${escapeHtml(o.offered_item_name)}</strong>
                    <div class="text-small text-muted">by ${escapeHtml(o.owner_name)} · ★ ${Number(o.owner_rating || 0).toFixed(1)}</div>
                  </div>
                  <span class="badge ${statusBadgeClass(o.status)}">${escapeHtml(o.status)}</span>
                </div>
                <div class="text-price">${formatCurrency(o.offered_price)} / ${escapeHtml(o.price_unit)} (Deposit: ${formatCurrency(o.deposit_amount)})</div>
                <p class="text-small mt-2">Available: ${formatDateTime(o.available_from)} to ${formatDateTime(o.available_to)}</p>
                ${o.message ? `<p class="text-small">${escapeHtml(o.message)}</p>` : ''}
                ${is_requester && o.status === 'Pending' ? `
                  <div class="flex-gap mt-3">
                    <button type="button" class="btn btn-primary btn-sm offer-action-btn" data-id="${o.id}" data-action="accept">Accept Offer &amp; Book</button>
                    <button type="button" class="btn btn-danger btn-sm offer-action-btn" data-id="${o.id}" data-action="reject">Reject</button>
                  </div>
                ` : ''}
                ${o.booking_id ? `<a href="booking-details.html?id=${o.booking_id}" class="btn btn-secondary btn-sm mt-2">View Booking #${o.booking_id}</a>` : ''}
              </div>
            `).join('')}
          </div>
        </div>

        <aside class="card">
          ${is_requester ? `
            <h3>Manage Your Request</h3>
            <p class="text-small mt-2">Compare offers on the left and click <strong>Accept Offer &amp; Book</strong> to convert the best offer into a booking.</p>
          ` : `
            <h2>Send an Offer</h2>
            ${!['Open', 'Offers Received'].includes(req.status) ? '<div class="alert alert-info mt-3">This request is no longer accepting offers.</div>' : `
              <form id="respond-offer-form" class="mt-3" novalidate>
                <div class="form-group">
                  <label class="form-label" for="offered_item_name">Your Item Name</label>
                  <input class="input" type="text" id="offered_item_name" name="offered_item_name" placeholder="e.g. ESP32-WROOM-32 Kit" required>
                  <div class="field-error" data-error-for="offered_item_name"></div>
                </div>
                <div class="form-row form-row-2">
                  <div class="form-group">
                    <label class="form-label" for="offered_price">Your Price (₹)</label>
                    <input class="input" type="number" id="offered_price" name="offered_price" min="0" required>
                    <div class="field-error" data-error-for="offered_price"></div>
                  </div>
                  <div class="form-group">
                    <label class="form-label" for="price_unit">Per</label>
                    <select class="select" id="price_unit" name="price_unit">
                      <option value="day">Day</option>
                      <option value="hour">Hour</option>
                    </select>
                  </div>
                </div>
                <div class="form-group">
                  <label class="form-label" for="deposit_amount">Security Deposit (₹)</label>
                  <input class="input" type="number" id="deposit_amount" name="deposit_amount" min="0" value="100" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="available_from">Available From</label>
                  <input class="input" type="datetime-local" id="available_from" name="available_from" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="available_to">Available Until</label>
                  <input class="input" type="datetime-local" id="available_to" name="available_to" required>
                  <div class="field-error" data-error-for="available_to"></div>
                </div>
                <div class="form-group">
                  <label class="form-label" for="offer_message">Note to Requester</label>
                  <textarea class="textarea" id="offer_message" name="message" placeholder="Mention accessories or pickup availability."></textarea>
                </div>
                <button type="submit" id="send-offer-btn" class="btn btn-accent btn-full">Send Offer</button>
              </form>
            `}
          `}
        </aside>
      </div>
    `;

    mount.querySelectorAll('.offer-action-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        setButtonLoading(btn, true, 'Processing...');
        try {
          const { data: aRes, error: aErr } = await supabase.rpc('accept_request_offer', {
            p_offer_id: Number(btn.dataset.id),
            p_action: btn.dataset.action,
          });
          if (aErr) throw aErr;
          showToast(aRes.message);
          if (aRes && aRes.booking_id) {
            window.location.href = `checkout.html?booking_id=${aRes.booking_id}`;
          } else {
            initRequestDetails(user);
          }
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    });

    const editDetailsBtn = document.getElementById('edit-req-details-btn');
    if (editDetailsBtn) {
      editDetailsBtn.addEventListener('click', async () => {
        let cats = [];
        try {
          const { data: catData } = await supabase.rpc('get_categories_with_counts');
          cats = catData?.categories || [];
        } catch { /* ignore */ }
        openEditRequestModal({
          req,
          categories: cats,
          user,
          onSaved: () => initRequestDetails(user),
        });
      });
    }

    const closeBtn = document.getElementById('close-req-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', async () => {
        try {
          const { error: cErr } = await supabase
            .from('required_item_requests')
            .update({ status: 'Closed' })
            .eq('id', Number(req.id))
            .eq('requester_id', user.id);
          if (cErr) throw cErr;
          showToast('Request closed.');
          initRequestDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const delBtn = document.getElementById('delete-req-btn');
    if (delBtn) {
      delBtn.addEventListener('click', async () => {
        if (!confirm('Delete this request?')) return;
        try {
          const { error: dErr } = await supabase
            .from('required_item_requests')
            .delete()
            .eq('id', Number(req.id))
            .eq('requester_id', user.id);
          if (dErr) throw dErr;
          showToast('Request deleted.');
          window.location.href = 'required-items.html';
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const offerForm = document.getElementById('respond-offer-form');
    if (offerForm) {
      offerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('send-offer-btn');
        showFieldErrors(offerForm, {});

        const offered_item_name = offerForm.offered_item_name.value.trim();
        const offered_price = offerForm.offered_price.value;
        const price_unit = offerForm.price_unit.value;
        const deposit_amount = offerForm.deposit_amount.value;
        const available_from = offerForm.available_from.value;
        const available_to = offerForm.available_to.value;
        const message = offerForm.message.value.trim();

        const errors = {};
        if (offered_item_name.length < 3) errors.offered_item_name = 'Please enter the item name you are offering.';
        if (offered_price === '' || Number(offered_price) < 0) errors.offered_price = 'Offered price must be 0 or greater.';
        if (!available_from || !available_to || new Date(available_to) <= new Date(available_from)) {
          errors.available_to = 'Available-to time must be after available-from time.';
        }

        if (Object.keys(errors).length > 0) {
          showFieldErrors(offerForm, errors);
          return;
        }

        setButtonLoading(btn, true, 'Sending...');
        try {
          const { data: oRes, error: oErr } = await supabase.rpc('respond_to_request', {
            p_request_id: Number(req.id),
            p_offered_item_name: offered_item_name,
            p_offered_price: Number(offered_price),
            p_price_unit: price_unit,
            p_deposit_amount: Number(deposit_amount || 0),
            p_available_from: new Date(available_from).toISOString(),
            p_available_to: new Date(available_to).toISOString(),
            p_message: message || null,
            p_item_id: null,
          });
          if (oErr) throw oErr;
          showToast(oRes.message);
          initRequestDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          setButtonLoading(btn, false);
        }
      });
    }
  } catch (err) {
    mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }
}
