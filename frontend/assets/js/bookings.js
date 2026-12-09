/**
 * Handles My Bookings, Checkout, and Booking Details (including Handover/Return OTP & Reviews).
 */
import QRCode from 'qrcode';
import {
  supabase,
  escapeHtml,
  formatCurrency,
  formatDateTime,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  initStudentShell,
  renderSkeletonGrid,
  uploadImageToBucket,
  getSignedStorageUrl,
  assetUrl,
  PLACEHOLDER_IMG,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;
  const user = await initStudentShell('bookings');
  if (!user) return;

  if (page === 'bookings') await initMyBookings(user);
  if (page === 'checkout') await initCheckout(user);
  if (page === 'booking-details') await initBookingDetails(user);
});

async function initMyBookings(user) {
  const listEl = document.getElementById('bookings-list');
  const roleSelect = document.getElementById('booking-role-filter');
  let activeTab = 'upcoming';

  const load = async () => {
    listEl.innerHTML = renderSkeletonGrid(4);
    try {
      let query = supabase
        .from('bookings')
        .select(`
          *,
          items(name, pickup_location),
          borrower:users!bookings_borrower_id_fkey(full_name),
          owner:users!bookings_owner_id_fkey(full_name),
          payments(amount, rent_component, deposit_component, status, transaction_ref, payment_mode, refund_status, refund_amount, deduction_amount, refund_ref, paid_at, created_at)
        `)
        .order('created_at', { ascending: false });

      if (roleSelect.value === 'borrower') {
        query = query.eq('borrower_id', user.id);
      } else if (roleSelect.value === 'owner') {
        query = query.eq('owner_id', user.id);
      } else {
        query = query.or(`borrower_id.eq.${user.id},owner_id.eq.${user.id}`);
      }

      if (activeTab === 'upcoming') {
        query = query.in('status', ['Requested', 'Approved', 'Confirmed']);
      } else if (activeTab === 'active') {
        query = query.in('status', ['Active', 'Extension Requested', 'Return Requested']);
      } else if (activeTab === 'completed') {
        query = query.eq('status', 'Completed');
      } else if (activeTab === 'cancelled') {
        query = query.in('status', ['Cancelled', 'Rejected']);
      }

      const { data: rows, error } = await query;
      if (error) throw error;

      if (!rows || rows.length === 0) {
        listEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>No ${activeTab} bookings found.</p><a href="explore.html" class="btn btn-primary btn-sm">Explore Items</a></div>`;
        return;
      }

      listEl.innerHTML = rows.map((b) => {
        const isOwner = Number(b.owner_id) === Number(user.id);
        const itemName = b.items?.name || 'Item';
        const borrowerName = b.borrower?.full_name || 'Borrower';
        const ownerName = b.owner?.full_name || 'Owner';
        const payList = Array.isArray(b.payments) ? b.payments : [];
        const latestPay = payList.length > 0 ? payList[payList.length - 1] : null;
        const canRequestReturn = !isOwner && ['Active', 'Extension Requested'].includes(b.status);
        return `
          <div class="card" style="display:flex;flex-direction:column;gap:8px;">
            <div class="flex-between">
              <span class="badge ${statusBadgeClass(b.status)}">${escapeHtml(b.status)}</span>
              <span class="badge badge-neutral">${isOwner ? 'You are Owner' : 'You are Borrower'}</span>
            </div>
            <h3><a href="booking-details.html?id=${b.id}" style="color:inherit;">${escapeHtml(itemName)}</a></h3>
            <p class="text-small text-muted">${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</p>
            <div class="text-small text-secondary">${isOwner ? `Borrower: ${escapeHtml(borrowerName)}` : `Owner: ${escapeHtml(ownerName)}`}</div>
            <div class="text-small text-muted">Rent: ${formatCurrency(b.rent_amount)} · Deposit: ${formatCurrency(b.deposit_amount)}</div>
            <div class="flex-between">
              <div class="text-price">Total Paid: ${formatCurrency(b.total_amount)}</div>
              ${latestPay ? `<span class="badge ${statusBadgeClass(latestPay.status)}">${escapeHtml(latestPay.status)}</span>` : ''}
            </div>
            ${latestPay?.refund_status ? `
              <div class="flex-between">
                <span class="text-small text-secondary">Refund: ${formatCurrency(latestPay.refund_amount)}${Number(latestPay.deduction_amount) > 0 ? ` (Deducted ${formatCurrency(latestPay.deduction_amount)})` : ''}</span>
                <span class="badge ${statusBadgeClass(latestPay.refund_status)}">${escapeHtml(latestPay.refund_status)}</span>
              </div>
            ` : ''}
            ${latestPay ? `<div class="text-small text-muted">Txn: <code>${escapeHtml(latestPay.transaction_ref)}</code>${latestPay.refund_ref ? ` · Refund Ref: <code>${escapeHtml(latestPay.refund_ref)}</code>` : ''}</div>` : ''}
            <div class="flex-gap mt-2">
              <a href="booking-details.html?id=${b.id}" class="btn btn-secondary btn-sm">View Details</a>
              ${canRequestReturn ? `<button type="button" class="btn btn-accent btn-sm req-return-card-btn" data-id="${b.id}">Return Item</button>` : ''}
            </div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.req-return-card-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          setButtonLoading(btn, true, 'Requesting...');
          try {
            const { data: r, error: rErr } = await supabase.rpc('request_item_return', {
              p_booking_id: Number(btn.dataset.id),
            });
            if (rErr) throw rErr;
            showToast(r.message);
            window.location.href = `booking-details.html?id=${btn.dataset.id}`;
          } catch (err) {
            showToast(err.message, 'error');
            setButtonLoading(btn, false);
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      load();
    });
  });

  roleSelect.addEventListener('change', load);
  await load();
}

async function initCheckout() {
  const mount = document.getElementById('checkout-container');
  const bookingId = new URLSearchParams(window.location.search).get('booking_id');
  if (!bookingId) {
    mount.innerHTML = '<div class="error-state"><p>Missing booking ID.</p></div>';
    return;
  }

  try {
    const { data: det, error: detErr } = await supabase.rpc('get_booking_details', {
      p_booking_id: Number(bookingId),
    });
    if (detErr) throw detErr;
    const b = det.booking;

    const { data: payInit, error: payErr } = await supabase.rpc('init_checkout', {
      p_booking_id: Number(bookingId),
    });
    if (payErr) throw payErr;

    const {
      payment_id,
      transaction_ref,
      status: initStatus,
      owner_upi_id,
      owner_name,
      price_per_day,
      breakdown,
    } = payInit;

    const totalAmount = Number(breakdown.total_amount || 0).toFixed(2);
    const msDiff = Math.max(0, new Date(b.end_time).getTime() - new Date(b.start_time).getTime());
    const daysCount = Math.max(1, Math.ceil(msDiff / (1000 * 60 * 60 * 24)));
    const note = `CampusShare Booking #${b.id}`;
    const upiParams = new URLSearchParams({
      pa: owner_upi_id,
      pn: owner_name || 'CampusShare Owner',
      am: totalAmount,
      cu: 'INR',
      tr: transaction_ref,
      tn: note,
    }).toString();

    const upiUri = `upi://pay?${upiParams}`;
    const phonepeUri = `phonepe://pay?${upiParams}`;
    const gpayUri = `tez://upi/pay?${upiParams}`;
    const itemImg = assetUrl(b.item_image);

    mount.innerHTML = `
      <div class="card">
        <div class="flex-between mb-3">
          <h2 style="margin:0;">CampusShare Payment</h2>
          <span id="checkout-pay-status" class="badge ${statusBadgeClass(initStatus)}">Payment Status: ${escapeHtml(initStatus)}</span>
        </div>

        <div class="flex-gap mb-4" style="align-items:center;">
          <img src="${escapeHtml(itemImg)}" alt="${escapeHtml(b.item_name)}" style="width:76px;height:58px;object-fit:cover;border-radius:10px;border:1px solid var(--border);" onerror="this.src='${PLACEHOLDER_IMG}'">
          <div>
            <h3 style="margin:0;">${escapeHtml(b.item_name)}</h3>
            <div class="text-small text-muted">Owner: ${escapeHtml(owner_name)} · UPI: <code>${escapeHtml(owner_upi_id)}</code></div>
            <div class="text-small text-muted">Campus Pickup: ${escapeHtml(b.pickup_location)}</div>
          </div>
        </div>

        <div class="price-breakdown">
          <div class="price-row"><span>Rental Period</span><span>${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</span></div>
          <div class="price-row"><span>Duration (${daysCount} day${daysCount > 1 ? 's' : ''})</span><span>${formatCurrency(price_per_day)} / day</span></div>
          <div class="price-row"><span>Item Rent</span><span>${formatCurrency(breakdown.rent_amount)}</span></div>
          <div class="price-row"><span>Refundable Security Deposit</span><span>${formatCurrency(breakdown.deposit_amount)}</span></div>
          <div class="price-row"><span>Additional Charges</span><span>${formatCurrency(breakdown.extra_charges)}</span></div>
          <div class="price-row total"><span>Total Amount (UPI Only)</span><span>${formatCurrency(breakdown.total_amount)}</span></div>
        </div>

        <p class="text-small text-muted mb-3">Transaction Ref: <code>${escapeHtml(transaction_ref)}</code> · Payment Method: <strong>UPI Only</strong></p>

        <div class="flex-gap mb-3">
          <button type="button" id="upi-any-btn" class="btn btn-primary">Pay Using Any UPI App</button>
          <button type="button" id="upi-phonepe-btn" class="btn btn-secondary btn-sm">PhonePe</button>
          <button type="button" id="upi-gpay-btn" class="btn btn-secondary btn-sm">Google Pay</button>
        </div>

        <div class="card mb-4" style="text-align:center;background:var(--bg);">
          <p class="text-small text-muted mb-2">OR Scan QR Code with any UPI app</p>
          <div style="display:inline-block;padding:12px;background:#FFFFFF;border-radius:12px;">
            <canvas id="upi-qr-canvas"></canvas>
          </div>
          <div class="mt-3">
            <button type="button" id="download-qr-btn" class="btn btn-secondary btn-sm">Download QR Code</button>
          </div>
        </div>

        <div id="upi-verify-note" class="alert alert-info">
          <div>After completing the transfer in your UPI app, click <strong>I Have Completed Payment</strong>. Your booking will be confirmed once the owner or admin verifies receipt.</div>
        </div>

        <div class="flex-gap">
          <button type="button" id="upi-completed-btn" class="btn btn-accent" ${initStatus === 'Verification Pending' ? 'disabled' : ''}>
            ${initStatus === 'Verification Pending' ? 'Verification Pending' : 'I Have Completed Payment'}
          </button>
          <a href="booking-details.html?id=${bookingId}" class="btn btn-secondary">Back to Booking</a>
        </div>
      </div>
    `;

    const canvas = document.getElementById('upi-qr-canvas');
    if (canvas) {
      await QRCode.toCanvas(canvas, upiUri, { width: 220, margin: 1 });
    }

    const updateStatusBadge = (newStatus) => {
      const badge = document.getElementById('checkout-pay-status');
      if (!badge) return;
      badge.className = `badge ${statusBadgeClass(newStatus)}`;
      badge.textContent = `Payment Status: ${newStatus}`;
    };

    const launchUpiIntent = async (targetUri) => {
      try {
        const { data: res } = await supabase.rpc('mark_upi_payment_initiated', {
          p_payment_id: Number(payment_id),
        });
        if (res?.status) updateStatusBadge(res.status);
      } catch {
        // Non-blocking: still attempt to open UPI app
      }
      window.location.href = targetUri;
    };

    document.getElementById('upi-any-btn').addEventListener('click', () => launchUpiIntent(upiUri));
    document.getElementById('upi-phonepe-btn').addEventListener('click', () => launchUpiIntent(phonepeUri));
    document.getElementById('upi-gpay-btn').addEventListener('click', () => launchUpiIntent(gpayUri));

    document.getElementById('download-qr-btn').addEventListener('click', () => {
      if (!canvas) return;
      const link = document.createElement('a');
      link.download = `campusshare-upi-${transaction_ref}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    });

    const completedBtn = document.getElementById('upi-completed-btn');
    if (completedBtn) {
      completedBtn.addEventListener('click', async () => {
        setButtonLoading(completedBtn, true, 'Submitting...');
        try {
          const { data: subRes, error: subErr } = await supabase.rpc('submit_upi_payment_for_verification', {
            p_payment_id: Number(payment_id),
          });
          if (subErr) throw subErr;
          updateStatusBadge(subRes.status || 'Verification Pending');
          showToast(subRes.message);
          setTimeout(() => {
            window.location.replace(`booking-details.html?id=${bookingId}`);
          }, 800);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(completedBtn, false);
        }
      });
    }
  } catch (err) {
    mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }
}

async function initBookingDetails(user) {
  const mount = document.getElementById('booking-details-container');
  const bookingId = new URLSearchParams(window.location.search).get('id');
  if (!bookingId) {
    mount.innerHTML = '<div class="error-state"><p>No booking specified.</p></div>';
    return;
  }

  try {
    const { data: res, error } = await supabase.rpc('get_booking_details', {
      p_booking_id: Number(bookingId),
    });
    if (error) throw error;

    const { booking: b, payment, handover, condition_photos, is_borrower, is_owner, has_reviewed } = res;

    // Resolve signed URLs for private condition photos
    const signedPhotos = await Promise.all(
      (condition_photos || []).map(async (p) => ({
        ...p,
        signedUrl: await getSignedStorageUrl(p.photo_path).catch(() => null),
      }))
    );

    const steps = ['Requested', 'Approved', 'Confirmed', 'Active', 'Completed'];
    const isCompleted = b.status === 'Completed';
    const isFailed = ['Rejected', 'Cancelled'].includes(b.status);
    const currentIdx = steps.indexOf(['Extension Requested', 'Return Requested'].includes(b.status) ? 'Active' : b.status);

    const getStepState = (idx) => {
      if (isCompleted) return 'done';
      if (b.status === 'Confirmed' && idx <= 2) return 'done';
      if (idx < currentIdx) return 'done';
      if (idx === currentIdx) return 'current';
      return '';
    };

    const otherId = is_borrower ? b.owner_id : b.borrower_id;
    const otherName = is_borrower ? b.owner_name : b.borrower_name;
    const otherPhone = is_borrower ? b.owner_mobile : b.borrower_mobile;

    mount.innerHTML = `
      <div class="section-header">
        <div>
          <h1>Booking #${b.id} — ${escapeHtml(b.item_name)}</h1>
          <span class="badge ${statusBadgeClass(b.status)} mt-2">${escapeHtml(b.status)}</span>
        </div>
        <div class="flex-gap">
          <a href="messages.html?user_id=${otherId}&booking_id=${b.id}" class="btn btn-secondary btn-sm">Chat with ${escapeHtml(otherName)}</a>
          <button type="button" id="report-booking-btn" class="btn btn-danger btn-sm">Report</button>
        </div>
      </div>

      ${currentIdx >= 0 ? `
        <div class="card mb-4">
          <div class="step-tracker">
            ${steps.map((st, idx) => {
              const state = getStepState(idx);
              return `
                <div class="step-item ${state}">
                  <div class="step-dot">${state === 'done' ? '✓' : idx + 1}</div>
                  <span>${st}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : isFailed ? `
        <div class="alert alert-error mb-4">
          <div><strong>Booking ${escapeHtml(b.status)}:</strong> This booking is closed and will not proceed further.</div>
        </div>
      ` : ''}

      <div class="two-col-grid">
        <div>
          <div class="card mb-4">
            <h2 class="mb-3">Rental Summary</h2>
            <p><strong>Pickup:</strong> ${formatDateTime(b.start_time)}</p>
            <p><strong>Return:</strong> ${formatDateTime(b.end_time)}</p>
            <p><strong>Campus Meetup Location:</strong> ${escapeHtml(b.pickup_location)} (No delivery)</p>
            ${otherPhone ? `<div class="alert alert-info mt-3"><strong>${escapeHtml(otherName)}'s Phone:</strong> ${escapeHtml(otherPhone)} (Visible only for approved bookings)</div>` : ''}

            <div class="price-breakdown mt-3">
              <div class="price-row"><span>Rent</span><span>${formatCurrency(b.rent_amount)}</span></div>
              <div class="price-row"><span>Refundable Deposit</span><span>${formatCurrency(b.deposit_amount)}</span></div>
              <div class="price-row"><span>Extra Charges</span><span>${formatCurrency(b.extra_charges)}</span></div>
              <div class="price-row total"><span>Total</span><span>${formatCurrency(b.total_amount)}</span></div>
            </div>

            ${payment ? `<p class="text-small text-muted">Payment: <span class="badge ${statusBadgeClass(payment.status)}">${escapeHtml(payment.status)}</span> · Ref: <code>${escapeHtml(payment.transaction_ref)}</code> (${escapeHtml(payment.payment_mode.toUpperCase())})${payment.paid_at ? ` · Paid ${formatDateTime(payment.paid_at)}` : ''}</p>` : ''}
          </div>

          <div class="card mb-4">
            <h2 class="mb-3">Next Steps</h2>

            ${is_owner && b.status === 'Requested' ? `
              <div class="flex-gap">
                <button type="button" class="btn btn-primary owner-resp-btn" data-action="approve">Approve Booking</button>
                <button type="button" class="btn btn-danger owner-resp-btn" data-action="reject">Reject</button>
              </div>
            ` : ''}

            ${is_borrower && b.status === 'Approved' ? (
              payment && payment.status === 'Verification Pending'
                ? `<div class="alert alert-warning"><div><strong>UPI Payment Verification Pending:</strong> Reference <code>${escapeHtml(payment.transaction_ref)}</code> is awaiting owner/admin confirmation.</div></div>`
                : `<a href="checkout.html?booking_id=${b.id}" class="btn btn-accent">${payment && payment.status === 'Failed' ? 'Retry UPI Payment' : 'Proceed to UPI Payment'}</a>`
            ) : ''}

            ${(is_owner || user.role === 'admin') && b.status === 'Approved' && payment && payment.status === 'Verification Pending' ? `
              <div class="alert alert-info mb-3">
                <div><strong>Verify UPI Payment Received:</strong> ${escapeHtml(b.borrower_name)} submitted UPI payment of <strong>${formatCurrency(payment.amount)}</strong> (Ref: <code>${escapeHtml(payment.transaction_ref)}</code>). Confirm only after checking your UPI app.</div>
              </div>
              <div class="flex-gap mb-3">
                <button type="button" id="confirm-upi-ok-btn" class="btn btn-primary btn-sm" data-pid="${payment.id}">Confirm Payment Received</button>
                <button type="button" id="confirm-upi-fail-btn" class="btn btn-danger btn-sm" data-pid="${payment.id}">Payment Not Received</button>
              </div>
            ` : ''}

            ${['Requested', 'Approved', 'Confirmed'].includes(b.status) ? `
              <button type="button" id="cancel-booking-btn" class="btn btn-danger btn-sm mt-3">Cancel Booking</button>
            ` : ''}

            ${b.status === 'Confirmed' ? `
              <div class="mt-3">
                <h3>Campus Pickup Handover (OTP)</h3>
                ${is_owner ? `
                  <p class="text-small mt-2">Generate a pickup OTP and share it with the borrower when you meet on campus.</p>
                  ${handover && handover.pickup_otp ? `<div class="otp-box mb-3">${escapeHtml(handover.pickup_otp)}</div>` : ''}
                  <button type="button" id="gen-pickup-otp-btn" class="btn btn-primary btn-sm">Generate Pickup OTP</button>
                ` : ''}
                ${is_borrower ? `
                  <form id="confirm-pickup-form" class="mt-3" enctype="multipart/form-data">
                    <div class="form-group">
                      <label class="form-label" for="pickup_otp">Enter Handover OTP from Owner</label>
                      <input class="input" type="text" id="pickup_otp" name="otp" maxlength="6" placeholder="6-digit OTP" required>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="pickup_photo">Pickup Condition Photo (optional)</label>
                      <input class="input" type="file" id="pickup_photo" name="condition_photo" accept="image/jpeg,image/png,image/webp">
                    </div>
                    <button type="submit" class="btn btn-accent">Confirm Pickup &amp; Start Rental</button>
                  </form>
                ` : ''}
              </div>
            ` : ''}

            ${['Active', 'Extension Requested', 'Return Requested'].includes(b.status) && !(handover && handover.return_owner_confirmed) ? `
              <div class="mt-3">
                <h3>Campus Return Handover (OTP)</h3>
                ${is_borrower ? `
                  ${b.status !== 'Return Requested' ? `
                    <button type="button" id="request-return-btn" class="btn btn-accent btn-sm mb-3">Return Item</button>
                  ` : '<div class="alert alert-info mb-3">Return requested. Share the Return OTP below with the owner when handing back the item.</div>'}
                  <p class="text-small mt-2">Generate a return OTP and share it with the owner when returning the item.</p>
                  ${handover && handover.return_otp ? `<div class="otp-box mb-3">${escapeHtml(handover.return_otp)}</div>` : ''}
                  <button type="button" id="gen-return-otp-btn" class="btn btn-primary btn-sm">Generate Return OTP</button>

                  ${b.status === 'Active' ? `
                    <form id="extend-booking-form" class="mt-4">
                      <div class="form-group">
                        <label class="form-label" for="new_end_time">Request Extension Until</label>
                        <input class="input" type="datetime-local" id="new_end_time" name="new_end_time" required>
                      </div>
                      <button type="submit" class="btn btn-secondary btn-sm">Request Extension</button>
                    </form>
                  ` : b.status === 'Extension Requested' ? '<div class="alert alert-warning mt-3">Extension request pending owner approval.</div>' : ''}
                ` : ''}

                ${is_owner ? `
                  ${b.status === 'Extension Requested' ? `
                    <div class="alert alert-warning mb-3">
                      <div>Borrower requested extension until <strong>${formatDateTime(b.requested_end_time)}</strong> (+${formatCurrency(b.extension_rent)}).</div>
                      <div class="flex-gap mt-2">
                        <button type="button" class="btn btn-primary btn-sm owner-resp-btn" data-action="approve_extension">Approve Extension</button>
                        <button type="button" class="btn btn-danger btn-sm owner-resp-btn" data-action="reject_extension">Decline</button>
                      </div>
                    </div>
                  ` : ''}
                  <form id="confirm-return-form" class="mt-3" enctype="multipart/form-data">
                    <div class="form-group">
                      <label class="form-label" for="return_otp">Enter Return OTP from Borrower</label>
                      <input class="input" type="text" id="return_otp" name="otp" maxlength="6" placeholder="6-digit OTP" required>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="condition_ok">Item Condition on Return</label>
                      <select class="select" id="condition_ok" name="condition_ok">
                        <option value="1">Good Condition (Full Deposit Refund)</option>
                        <option value="0">Damaged / Missing Parts (Partial Refund)</option>
                      </select>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="return_notes">Return Inspection Notes</label>
                      <input class="input" type="text" id="return_notes" name="return_notes" placeholder="Optional condition notes">
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="return_photo">Return Condition Photo (optional)</label>
                      <input class="input" type="file" id="return_photo" name="condition_photo" accept="image/jpeg,image/png,image/webp">
                    </div>
                    <button type="submit" class="btn btn-accent">Verify Return OTP &amp; Inspect</button>
                  </form>
                ` : ''}
              </div>
            ` : ''}

            ${b.status === 'Return Requested' && handover && handover.return_owner_confirmed && payment && Number(payment.deposit_component) > 0 ? `
              <div class="mt-3">
                <div class="flex-between mb-2">
                  <h3 style="margin:0;">Security Deposit Refund</h3>
                  ${payment.refund_status ? `<span class="badge ${statusBadgeClass(payment.refund_status)}">${escapeHtml(payment.refund_status)}</span>` : ''}
                </div>
                <p class="text-small text-muted">Deposit Paid: <strong>${formatCurrency(payment.deposit_component)}</strong> · Refundable: <strong>${formatCurrency(payment.refund_amount)}</strong>${Number(payment.deduction_amount) > 0 ? ` · Deduction: <strong>${formatCurrency(payment.deduction_amount)}</strong>` : ''}</p>
                ${payment.deduction_reason ? `<p class="text-small text-secondary">Deduction Reason: ${escapeHtml(payment.deduction_reason)}</p>` : ''}

                ${is_owner && (payment.refund_status === 'Refund Pending' || !payment.refund_status) && !(Number(payment.deduction_amount) > 0 && payment.deduction_accepted === null) ? `
                  <div class="flex-gap mb-3">
                    <button type="button" id="full-refund-btn" class="btn btn-primary btn-sm" data-pid="${payment.id}">Full Refund (${formatCurrency(payment.deposit_component)})</button>
                  </div>
                  <form id="partial-refund-form" class="card" style="background:var(--bg);" enctype="multipart/form-data">
                    <h4 class="mb-2">Or Propose Partial Refund (Damage / Missing Parts)</h4>
                    <div class="form-row form-row-2">
                      <div class="form-group">
                        <label class="form-label" for="deduct_amt">Deduction Amount (₹)</label>
                        <input class="input" type="number" step="0.01" min="1" max="${payment.deposit_component}" id="deduct_amt" name="deduction_amount" required>
                      </div>
                      <div class="form-group">
                        <label class="form-label" for="deduct_photo">Evidence Photo (required)</label>
                        <input class="input" type="file" id="deduct_photo" name="evidence_photo" accept="image/jpeg,image/png,image/webp">
                      </div>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="deduct_reason">Reason for Deduction</label>
                      <input class="input" type="text" id="deduct_reason" name="deduction_reason" placeholder="Describe damage or missing component" required>
                    </div>
                    <button type="submit" class="btn btn-secondary btn-sm">Propose Partial Deduction</button>
                  </form>
                ` : ''}

                ${is_owner && Number(payment.deduction_amount) > 0 && payment.deduction_accepted === null ? `
                  <div class="alert alert-warning"><div>Waiting for renter to accept or dispute the proposed deduction of ${formatCurrency(payment.deduction_amount)}.</div></div>
                ` : ''}

                ${is_borrower && Number(payment.deduction_amount) > 0 && payment.deduction_accepted === null ? `
                  <div class="alert alert-warning mb-3">
                    <div><strong>Partial Deduction Proposed:</strong> Owner proposed deducting <strong>${formatCurrency(payment.deduction_amount)}</strong> (${escapeHtml(payment.deduction_reason || '')}). Remaining refund: <strong>${formatCurrency(payment.refund_amount)}</strong>.</div>
                  </div>
                  <div class="flex-gap mb-3">
                    <button type="button" id="accept-deduct-btn" class="btn btn-primary btn-sm" data-pid="${payment.id}">Accept Deduction</button>
                    <button type="button" id="dispute-deduct-btn" class="btn btn-danger btn-sm" data-pid="${payment.id}">Dispute Deduction</button>
                  </div>
                ` : ''}

                ${is_owner && payment.refund_status === 'Refund Initiated' ? `
                  <div class="card" style="background:var(--bg);">
                    <p class="mb-2">Send <strong>${formatCurrency(payment.refund_amount)}</strong> to renter's UPI ID:</p>
                    <div class="flex-gap mb-3">
                      <code>${escapeHtml(b.borrower_upi_id || 'Renter has not added UPI ID yet')}</code>
                      ${b.borrower_upi_id ? `<button type="button" id="copy-renter-upi-btn" class="btn btn-secondary btn-sm" data-upi="${escapeHtml(b.borrower_upi_id)}">Copy UPI ID</button>` : ''}
                      <button type="button" id="refund-help-btn" class="btn btn-secondary btn-sm">Refund Instructions</button>
                    </div>
                    <form id="submit-refund-ref-form">
                      <div class="form-group">
                        <label class="form-label" for="refund_tx_ref">UPI Refund Transaction Reference</label>
                        <input class="input" type="text" id="refund_tx_ref" name="refund_ref" placeholder="Enter UPI Ref / UTR number" required>
                      </div>
                      <button type="submit" class="btn btn-accent btn-sm">Submit Refund Reference</button>
                    </form>
                  </div>
                ` : ''}

                ${payment.refund_status === 'Refund Verification Pending' ? `
                  <div class="alert alert-info mb-3">
                    <div>Owner submitted refund transfer of <strong>${formatCurrency(payment.refund_amount)}</strong> (Ref: <code>${escapeHtml(payment.refund_ref || '')}</code>).</div>
                  </div>
                  ${is_borrower ? `
                    <div class="flex-gap">
                      <button type="button" id="confirm-refund-ok-btn" class="btn btn-primary btn-sm" data-pid="${payment.id}">Confirm Refund Received</button>
                      <button type="button" id="confirm-refund-no-btn" class="btn btn-danger btn-sm" data-pid="${payment.id}">Not Received (Dispute)</button>
                    </div>
                  ` : '<p class="text-small text-muted">Waiting for renter to confirm receipt in their UPI app.</p>'}
                ` : ''}

                ${payment.refund_status === 'Refund Disputed' ? `
                  <div class="alert alert-error">
                    <div><strong>Refund Disputed:</strong> An administrator can review this disputed deposit transaction.</div>
                  </div>
                  ${user.role === 'admin' ? `
                    <button type="button" id="admin-resolve-refund-btn" class="btn btn-primary btn-sm" data-pid="${payment.id}">Admin: Mark Refund Completed</button>
                  ` : ''}
                ` : ''}
              </div>
            ` : ''}

            ${b.status === 'Completed' ? `
              <div class="alert alert-success" style="margin-bottom:12px;">
                <div><strong>Booking Completed:</strong> This rental has been returned and finalized. Thank you for using CampusShare!</div>
              </div>
              <div class="flex-gap">
                <a href="explore.html" class="btn btn-primary btn-sm">Browse More Items</a>
                <a href="my-bookings.html" class="btn btn-secondary btn-sm">Back to My Bookings</a>
              </div>
            ` : ''}

            ${isFailed ? `
              <div class="flex-gap">
                <a href="explore.html" class="btn btn-primary btn-sm">Browse Other Items</a>
                <a href="my-bookings.html" class="btn btn-secondary btn-sm">Back to My Bookings</a>
              </div>
            ` : ''}
          </div>

          ${signedPhotos.filter((p) => p.signedUrl).length > 0 ? `
            <div class="card mb-4">
              <h3 class="mb-3">Condition Photos</h3>
              <div class="preview-grid">
                ${signedPhotos.filter((p) => p.signedUrl).map((p) => `
                  <a href="${escapeHtml(p.signedUrl)}" target="_blank" rel="noopener noreferrer" class="preview-thumb">
                    <img src="${escapeHtml(p.signedUrl)}" alt="${escapeHtml(p.stage)} photo">
                  </a>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>

        <aside>
          ${b.status === 'Completed' && !has_reviewed ? `
            <div class="card">
              <h2 class="mb-3">Rate &amp; Review</h2>
              <form id="review-form">
                <div class="form-group">
                  <label class="form-label" for="item_quality_rating">Item Quality (1-5)</label>
                  <select class="select" id="item_quality_rating" name="item_quality_rating">
                    <option value="5">5 - Excellent</option><option value="4">4 - Good</option><option value="3">3 - Okay</option><option value="2">2 - Poor</option><option value="1">1 - Bad</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="behaviour_rating">${is_borrower ? 'Owner Behaviour' : 'Borrower Responsibility'} (1-5)</label>
                  <select class="select" id="behaviour_rating" name="behaviour_rating">
                    <option value="5">5 - Excellent</option><option value="4">4 - Good</option><option value="3">3 - Okay</option><option value="2">2 - Poor</option><option value="1">1 - Bad</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="timeliness_rating">Timely Pickup/Return (1-5)</label>
                  <select class="select" id="timeliness_rating" name="timeliness_rating">
                    <option value="5">5 - On Time</option><option value="4">4 - Good</option><option value="3">3 - Okay</option><option value="2">2 - Late</option><option value="1">1 - Very Late</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="overall_rating">Overall Experience (1-5)</label>
                  <select class="select" id="overall_rating" name="overall_rating">
                    <option value="5">5 ★</option><option value="4">4 ★</option><option value="3">3 ★</option><option value="2">2 ★</option><option value="1">1 ★</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="comment">Comment</label>
                  <textarea class="textarea" id="comment" name="comment" placeholder="Share your campus rental experience..."></textarea>
                </div>
                <button type="submit" class="btn btn-primary btn-full">Submit Verified Review</button>
              </form>
            </div>
          ` : has_reviewed ? '<div class="card"><div class="alert alert-success" style="margin-bottom:0;">You have already reviewed this completed rental.</div></div>' : ''}
        </aside>
      </div>
    `;

    const reqReturnBtn = document.getElementById('request-return-btn');
    if (reqReturnBtn) {
      reqReturnBtn.addEventListener('click', async () => {
        setButtonLoading(reqReturnBtn, true, 'Requesting...');
        try {
          const { data: r, error: rErr } = await supabase.rpc('request_item_return', {
            p_booking_id: Number(b.id),
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(reqReturnBtn, false);
        }
      });
    }

    const fullRefundBtn = document.getElementById('full-refund-btn');
    if (fullRefundBtn) {
      fullRefundBtn.addEventListener('click', async () => {
        setButtonLoading(fullRefundBtn, true, 'Updating...');
        try {
          const { data: r, error: rErr } = await supabase.rpc('propose_deposit_refund', {
            p_payment_id: Number(fullRefundBtn.dataset.pid),
            p_refund_type: 'full',
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(fullRefundBtn, false);
        }
      });
    }

    const partialForm = document.getElementById('partial-refund-form');
    if (partialForm) {
      partialForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = partialForm.querySelector('button[type="submit"]');
        setButtonLoading(btn, true, 'Submitting...');
        try {
          const file = partialForm.evidence_photo.files?.[0];
          const photoPath = file ? await uploadImageToBucket('condition-photos', user.auth_user_id, file) : null;
          const { data: r, error: rErr } = await supabase.rpc('propose_deposit_refund', {
            p_payment_id: Number(payment.id),
            p_refund_type: 'partial',
            p_deduction_amount: Number(partialForm.deduction_amount.value),
            p_deduction_reason: partialForm.deduction_reason.value.trim(),
            p_evidence_photo_path: photoPath,
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    }

    const respondDeduct = async (btn, accept) => {
      setButtonLoading(btn, true, 'Updating...');
      try {
        const { data: r, error: rErr } = await supabase.rpc('respond_to_deduction', {
          p_payment_id: Number(btn.dataset.pid),
          p_accept: accept,
        });
        if (rErr) throw rErr;
        showToast(r.message);
        initBookingDetails(user);
      } catch (err) {
        showToast(err.message, 'error');
        setButtonLoading(btn, false);
      }
    };
    const acceptDeductBtn = document.getElementById('accept-deduct-btn');
    if (acceptDeductBtn) acceptDeductBtn.addEventListener('click', () => respondDeduct(acceptDeductBtn, true));
    const disputeDeductBtn = document.getElementById('dispute-deduct-btn');
    if (disputeDeductBtn) disputeDeductBtn.addEventListener('click', () => respondDeduct(disputeDeductBtn, false));

    const copyUpiBtn = document.getElementById('copy-renter-upi-btn');
    if (copyUpiBtn) {
      copyUpiBtn.addEventListener('click', async () => {
        await navigator.clipboard.writeText(copyUpiBtn.dataset.upi);
        showToast('Renter UPI ID copied!');
      });
    }

    const refundHelpBtn = document.getElementById('refund-help-btn');
    if (refundHelpBtn) {
      refundHelpBtn.addEventListener('click', () => {
        alert('1. Open your UPI app (GPay/PhonePe/Paytm).\n2. Send the exact refundable deposit to the renter\'s UPI ID.\n3. Copy the UPI Reference / UTR number and paste it below.');
      });
    }

    const submitRefundForm = document.getElementById('submit-refund-ref-form');
    if (submitRefundForm) {
      submitRefundForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = submitRefundForm.querySelector('button[type="submit"]');
        setButtonLoading(btn, true, 'Submitting...');
        try {
          const { data: r, error: rErr } = await supabase.rpc('submit_upi_refund', {
            p_payment_id: Number(payment.id),
            p_refund_ref: submitRefundForm.refund_ref.value.trim(),
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    }

    const confirmRefund = async (btn, received) => {
      setButtonLoading(btn, true, 'Updating...');
      try {
        const { data: r, error: rErr } = await supabase.rpc('confirm_upi_refund_received', {
          p_payment_id: Number(btn.dataset.pid),
          p_received: received,
        });
        if (rErr) throw rErr;
        showToast(r.message);
        initBookingDetails(user);
      } catch (err) {
        showToast(err.message, 'error');
        setButtonLoading(btn, false);
      }
    };
    const refundOkBtn = document.getElementById('confirm-refund-ok-btn');
    if (refundOkBtn) refundOkBtn.addEventListener('click', () => confirmRefund(refundOkBtn, true));
    const refundNoBtn = document.getElementById('confirm-refund-no-btn');
    if (refundNoBtn) refundNoBtn.addEventListener('click', () => confirmRefund(refundNoBtn, false));
    const adminResolveRefundBtn = document.getElementById('admin-resolve-refund-btn');
    if (adminResolveRefundBtn) adminResolveRefundBtn.addEventListener('click', () => confirmRefund(adminResolveRefundBtn, true));

    const verifyUpiHandler = async (btn, approved) => {
      setButtonLoading(btn, true, approved ? 'Confirming...' : 'Updating...');
      try {
        const { data: vRes, error: vErr } = await supabase.rpc('confirm_upi_payment_received', {
          p_payment_id: Number(btn.dataset.pid),
          p_approved: approved,
        });
        if (vErr) throw vErr;
        if (vRes.conflict) {
          throw new Error(vRes.message);
        }
        showToast(vRes.message);
        initBookingDetails(user);
      } catch (err) {
        showToast(err.message, 'error');
        setButtonLoading(btn, false);
      }
    };

    const upiOkBtn = document.getElementById('confirm-upi-ok-btn');
    if (upiOkBtn) upiOkBtn.addEventListener('click', () => verifyUpiHandler(upiOkBtn, true));

    const upiFailBtn = document.getElementById('confirm-upi-fail-btn');
    if (upiFailBtn) upiFailBtn.addEventListener('click', () => verifyUpiHandler(upiFailBtn, false));

    mount.querySelectorAll('.owner-resp-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        setButtonLoading(btn, true, 'Updating...');
        try {
          const { data: r, error: rErr } = await supabase.rpc('respond_booking', {
            p_booking_id: Number(b.id),
            p_action: btn.dataset.action,
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    });

    const cancelBtn = document.getElementById('cancel-booking-btn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', async () => {
        const reason = prompt('Reason for cancelling (optional):') || 'Cancelled by user';
        setButtonLoading(cancelBtn, true, 'Cancelling...');
        try {
          const { data: r, error: rErr } = await supabase.rpc('cancel_booking', {
            p_booking_id: Number(b.id),
            p_reason: reason,
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(cancelBtn, false);
        }
      });
    }

    const genPickupBtn = document.getElementById('gen-pickup-otp-btn');
    if (genPickupBtn) {
      genPickupBtn.addEventListener('click', async () => {
        setButtonLoading(genPickupBtn, true, 'Generating...');
        try {
          const { error: oErr } = await supabase.rpc('generate_handover_otp', {
            p_booking_id: Number(b.id),
            p_stage: 'pickup',
          });
          if (oErr) throw oErr;
          showToast('Pickup OTP generated.');
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(genPickupBtn, false);
        }
      });
    }

    const genReturnBtn = document.getElementById('gen-return-otp-btn');
    if (genReturnBtn) {
      genReturnBtn.addEventListener('click', async () => {
        setButtonLoading(genReturnBtn, true, 'Generating...');
        try {
          const { error: oErr } = await supabase.rpc('generate_handover_otp', {
            p_booking_id: Number(b.id),
            p_stage: 'return',
          });
          if (oErr) throw oErr;
          showToast('Return OTP generated.');
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(genReturnBtn, false);
        }
      });
    }

    const pickupForm = document.getElementById('confirm-pickup-form');
    if (pickupForm) {
      pickupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = pickupForm.querySelector('button[type="submit"]');
        setButtonLoading(btn, true, 'Confirming...');
        try {
          const file = pickupForm.condition_photo.files?.[0];
          const photoPath = file ? await uploadImageToBucket('condition-photos', user.auth_user_id, file) : null;
          const { data: r, error: pErr } = await supabase.rpc('confirm_pickup', {
            p_booking_id: Number(b.id),
            p_otp: pickupForm.otp.value.trim(),
            p_photo_path: photoPath,
          });
          if (pErr) throw pErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    }

    const returnForm = document.getElementById('confirm-return-form');
    if (returnForm) {
      returnForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = returnForm.querySelector('button[type="submit"]');
        setButtonLoading(btn, true, 'Completing...');
        try {
          const file = returnForm.condition_photo.files?.[0];
          const photoPath = file ? await uploadImageToBucket('condition-photos', user.auth_user_id, file) : null;
          const { data: r, error: retErr } = await supabase.rpc('confirm_return', {
            p_booking_id: Number(b.id),
            p_otp: returnForm.otp.value.trim(),
            p_condition_ok: returnForm.condition_ok.value === '1',
            p_return_notes: returnForm.return_notes.value.trim(),
            p_photo_path: photoPath,
          });
          if (retErr) throw retErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    }

    const extendForm = document.getElementById('extend-booking-form');
    if (extendForm) {
      extendForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = extendForm.querySelector('button[type="submit"]');
        setButtonLoading(btn, true, 'Submitting...');
        try {
          const { data: r, error: exErr } = await supabase.rpc('extend_booking', {
            p_booking_id: Number(b.id),
            p_new_end_time: new Date(extendForm.new_end_time.value).toISOString(),
          });
          if (exErr) throw exErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    }

    const revForm = document.getElementById('review-form');
    if (revForm) {
      revForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = revForm.querySelector('button[type="submit"]');
        setButtonLoading(btn, true, 'Submitting...');
        try {
          const { data: r, error: revErr } = await supabase.rpc('submit_review', {
            p_booking_id: Number(b.id),
            p_item_quality: Number(revForm.item_quality_rating.value),
            p_behaviour: Number(revForm.behaviour_rating.value),
            p_timeliness: Number(revForm.timeliness_rating.value),
            p_overall: Number(revForm.overall_rating.value),
            p_comment: revForm.comment.value.trim(),
          });
          if (revErr) throw revErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    }

    const repBtn = document.getElementById('report-booking-btn');
    if (repBtn) {
      repBtn.addEventListener('click', async () => {
        const reason = prompt('Reason for reporting this booking:');
        if (!reason || reason.trim().length < 3) return;
        const details = prompt('Details:') || reason;
        try {
          const { error: repErr } = await supabase.from('reports').insert({
            reporter_id: user.id,
            target_type: 'booking',
            target_id: Number(b.id),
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
}
