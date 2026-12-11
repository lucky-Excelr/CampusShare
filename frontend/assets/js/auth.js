/**
 * Handles student login, registration (with private ID card upload),
 * and forgot/reset password flows via Supabase Auth.
 */
import {
  supabase,
  APP_BASE,
  escapeHtml,
  showToast,
  setButtonLoading,
  showFieldErrors,
  uploadImageToBucket,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const loginForm = document.getElementById('login-form');
  const forgotPanel = document.getElementById('forgot-password-panel');
  const resetPanel = document.getElementById('reset-password-panel');
  const showForgotBtn = document.getElementById('show-forgot-btn');
  const backToLoginBtn = document.getElementById('back-to-login-btn');
  const forgotForm = document.getElementById('forgot-password-form');
  const resetForm = document.getElementById('reset-password-form');

  // Detect password recovery redirect from Supabase Auth
  const isRecoveryUrl =
    window.location.hash.includes('type=recovery') ||
    window.location.search.includes('type=recovery');

  if (isRecoveryUrl && loginForm && resetPanel) {
    loginForm.classList.add('hidden');
    if (forgotPanel) forgotPanel.classList.add('hidden');
    resetPanel.classList.remove('hidden');
  }

  supabase.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY' && loginForm && resetPanel) {
      loginForm.classList.add('hidden');
      if (forgotPanel) forgotPanel.classList.add('hidden');
      resetPanel.classList.remove('hidden');
    }
  });

  if (showForgotBtn && loginForm && forgotPanel) {
    showForgotBtn.addEventListener('click', () => {
      loginForm.classList.add('hidden');
      forgotPanel.classList.remove('hidden');
      const alertBox = document.getElementById('login-alert');
      if (alertBox) alertBox.innerHTML = '';
    });
  }

  if (backToLoginBtn && loginForm && forgotPanel) {
    backToLoginBtn.addEventListener('click', () => {
      forgotPanel.classList.add('hidden');
      loginForm.classList.remove('hidden');
      const alertBox = document.getElementById('login-alert');
      if (alertBox) alertBox.innerHTML = '';
    });
  }

  if (forgotForm) {
    forgotForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('forgot-submit');
      const alertBox = document.getElementById('login-alert');
      alertBox.innerHTML = '';
      const email = forgotForm.forgot_email.value.trim().toLowerCase();

      if (!email) {
        alertBox.innerHTML = '<div class="alert alert-error">Please enter your college email.</div>';
        return;
      }

      setButtonLoading(btn, true, 'Sending reset link...');
      try {
        const redirectTo = `${window.location.origin}${APP_BASE}/frontend/pages/login.html`;
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) throw error;
        alertBox.innerHTML = '<div class="alert alert-success">Password reset link sent! Check your college email inbox.</div>';
        forgotForm.reset();
      } catch (err) {
        alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  if (resetForm) {
    resetForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('reset-submit');
      const alertBox = document.getElementById('login-alert');
      alertBox.innerHTML = '';
      const newPassword = resetForm.new_password.value;

      if (newPassword.length < 8) {
        alertBox.innerHTML = '<div class="alert alert-error">Password must be at least 8 characters.</div>';
        return;
      }

      setButtonLoading(btn, true, 'Updating...');
      try {
        const { error } = await supabase.auth.updateUser({ password: newPassword });
        if (error) throw error;
        showToast('Password updated! Please log in.');
        await supabase.auth.signOut();
        window.location.replace('login.html');
      } catch (err) {
        alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('login-submit');
      const alertBox = document.getElementById('login-alert');
      alertBox.innerHTML = '';
      showFieldErrors(loginForm, {});

      const email = loginForm.email.value.trim().toLowerCase();
      const password = loginForm.password.value;

      if (!email || !password) {
        alertBox.innerHTML = '<div class="alert alert-error">Please enter your email and password.</div>';
        return;
      }

      setButtonLoading(btn, true, 'Logging in...');
      try {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw new Error(error.message || 'Invalid email or password.');

        const { data: sessData, error: profErr } = await supabase.rpc('get_my_session_data');
        if (profErr || !sessData?.user) {
          await supabase.auth.signOut();
          throw new Error('Account profile not found. Please contact campus admin.');
        }

        if (sessData.user.is_blocked) {
          await supabase.auth.signOut();
          throw new Error('Your account has been blocked by the administrator.');
        }

        showToast('Welcome back!');
        if (sessData.user.role === 'admin') {
          window.location.href = `${APP_BASE}/admin/dashboard.html`;
        } else {
          window.location.href = 'dashboard.html';
        }
      } catch (err) {
        alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const registerForm = document.getElementById('register-form');
  if (registerForm) {
    const validateUsn = (rawUsn) => {
      const normalized = String(rawUsn || '').trim().toUpperCase();
      if (!normalized.startsWith('2BU')) {
        return 'Invalid USN. Your USN must start with 2BU.';
      }
      if (!/^2BU[0-9]{2}[A-Z]{2,4}[0-9]{3}$/.test(normalized)) {
        return 'Invalid USN. Expected format: 2BU followed by year, branch, and roll number (e.g. 2BU23CS001).';
      }
      return null;
    };

    if (registerForm.usn) {
      registerForm.usn.addEventListener('input', () => {
        const pos = registerForm.usn.selectionStart;
        registerForm.usn.value = registerForm.usn.value.toUpperCase();
        if (typeof pos === 'number') {
          registerForm.usn.setSelectionRange(pos, pos);
        }
      });
      registerForm.usn.addEventListener('blur', () => {
        const val = registerForm.usn.value.trim().toUpperCase();
        registerForm.usn.value = val;
        const usnErrEl = registerForm.querySelector('[data-error-for="usn"]');
        if (usnErrEl) {
          usnErrEl.textContent = val ? (validateUsn(val) || '') : '';
        }
      });
    }

    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('register-submit');
      const alertBox = document.getElementById('register-alert');
      alertBox.innerHTML = '';
      showFieldErrors(registerForm, {});

      const full_name = registerForm.full_name.value.trim();
      const usn = registerForm.usn.value.trim().toUpperCase();
      registerForm.usn.value = usn;
      const email = registerForm.email.value.trim().toLowerCase();
      const mobile = registerForm.mobile.value.trim();
      const department = registerForm.department.value.trim();
      const semester = Number(registerForm.semester.value || 0);
      const upi_id = registerForm.upi_id ? registerForm.upi_id.value.trim().toLowerCase() : '';
      const password = registerForm.password.value;
      const idCardFile = registerForm.id_card.files?.[0];

      const errors = {};
      if (full_name.length < 2) errors.full_name = 'Please enter your full name.';
      const usnError = validateUsn(usn);
      if (usnError) errors.usn = usnError;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Please enter a valid college email address.';
      if (!/^[0-9]{10}$/.test(mobile)) errors.mobile = 'Please enter a valid 10-digit mobile number.';
      if (department.length < 2) errors.department = 'Please enter your department.';
      if (semester < 1 || semester > 10) errors.semester = 'Semester must be between 1 and 10.';
      if (upi_id && !/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(upi_id)) {
        errors.upi_id = 'Enter a valid UPI ID (e.g. student@okaxis or username@ybl).';
      }
      if (password.length < 8) errors.password = 'Password must be at least 8 characters.';
      if (!idCardFile) {
        errors.id_card = 'Please upload your college ID card photo.';
      } else if (idCardFile.size > 2 * 1024 * 1024) {
        errors.id_card = 'Image size must be 2 MB or less.';
      } else if (!['image/jpeg', 'image/png', 'image/webp'].includes(idCardFile.type)) {
        errors.id_card = 'Only JPG, PNG, and WEBP images are allowed.';
      }

      if (Object.keys(errors).length > 0) {
        showFieldErrors(registerForm, errors);
        alertBox.innerHTML = '<div class="alert alert-error">Please fix the highlighted fields.</div>';
        return;
      }

      setButtonLoading(btn, true, 'Submitting...');
      try {
        // Clear any stale local session so pending ID-card upload runs as anon
        // (matching id_cards_insert_pending_anon) instead of failing RLS as authenticated.
        const { data: { session: existingSession } } = await supabase.auth.getSession();
        if (existingSession) {
          await supabase.auth.signOut({ scope: 'local' });
        }

        const { data: avail, error: availErr } = await supabase.rpc('check_registration_available', {
          p_email: email,
          p_usn: usn,
        });
        if (availErr) throw availErr;

        if (avail?.email_taken || avail?.usn_taken) {
          const dupErrors = {};
          if (avail.email_taken) dupErrors.email = 'This email is already registered.';
          if (avail.usn_taken) dupErrors.usn = 'This USN is already registered.';
          showFieldErrors(registerForm, dupErrors);
          throw new Error('An account with these details already exists.');
        }

        // 1. Upload ID card BEFORE signUp so handle_new_auth_user() atomically creates
        //    both public.users and public.student_verifications in one transaction.
        const pendingFolder = `pending/${crypto.randomUUID()}`;
        const idCardPath = await uploadImageToBucket('id-cards', pendingFolder, idCardFile);

        const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${window.location.origin}${APP_BASE}/frontend/pages/login.html`,
            data: {
              full_name,
              usn,
              mobile,
              department,
              semester,
              upi_id: upi_id || null,
              id_card_path: idCardPath,
            },
          },
        });

        if (signUpErr) throw signUpErr;
        if (!signUpData.user) throw new Error('Registration failed. Please try again.');

        // Idempotent fallback in case the trigger did not attach the verification row
        const { error: verErr } = await supabase.rpc('attach_student_verification', {
          p_auth_user_id: signUpData.user.id,
          p_id_card_path: idCardPath,
        });
        if (verErr) throw verErr;

        // If email confirmation is off, sign out so user logs in cleanly via the auth flow
        if (signUpData.session) {
          await supabase.auth.signOut();
        }

        alertBox.innerHTML = '<div class="alert alert-success">Registration successful! Your college ID is pending admin verification. <a href="login.html">Go to Login</a></div>';
        registerForm.reset();
        showToast('Registration submitted!');
      } catch (err) {
        alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }
});
