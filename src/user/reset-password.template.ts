import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
let cachedAssets: { illustration: string; logo: string; favicon: string } | null = null;

function loadPngDataUri(filename: string): string {
  const candidates = [
    path.resolve(process.cwd(), 'assets', 'reset-password', filename),
    path.resolve(currentDir, '..', '..', 'assets', 'reset-password', filename),
  ];
  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      try {
        return `data:image/png;base64,${readFileSync(filePath).toString('base64')}`;
      } catch {
        // try next candidate
      }
    }
  }
  return '';
}

function getAssets(): { illustration: string; logo: string; favicon: string } {
  if (!cachedAssets) {
    cachedAssets = {
      illustration: loadPngDataUri('password-security.png'),
      logo: loadPngDataUri('logo-full-brand.png'),
      favicon: loadPngDataUri('favicon.png'),
    };
  }
  return cachedAssets;
}

const WAVES_SVG = `<svg class="bg-waves" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1728 894" preserveAspectRatio="none" aria-hidden="true">
  <path fill="#cce8df" d="M1250 0H1728V272Q1570 240 1480 125T1250 0M0 636Q140 580 290 755T520 894H0Z"/>
  <path fill="#a7d8c8" opacity=".72" d="M1370 0H1728V163Q1530 160 1370 0M0 716Q100 700 240 800T450 894H0Z"/>
</svg>`;

const SHARED_CSS = `
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --hrms-green-900: #064e2b;
    --hrms-green-800: #1b4332;
    --hrms-green-700: #0b6e3b;
    --hrms-green-600: #15803d;
    --hrms-mint-bg: #eef7f3;
    --hrms-mint-panel: #eaf5ef;
    --hrms-border: #d5e5dc;
    --hrms-text: #0f172a;
    --hrms-muted: #52606d;
  }
  html, body {
    min-height: 100%;
    font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: var(--hrms-text);
    background: linear-gradient(135deg, #f5fbf8 0%, #e7f4ee 52%, #eff8f4 100%);
    -webkit-font-smoothing: antialiased;
  }
  body {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px 20px;
    position: relative;
    overflow-x: hidden;
  }
  .bg-waves {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 0;
  }
  .card {
    position: relative;
    z-index: 1;
    width: 100%;
    max-width: 1000px;
    background: #ffffff;
    border-radius: 28px;
    border: 1px solid rgba(206, 230, 218, 0.9);
    box-shadow: 0 24px 60px -15px rgba(11, 110, 59, 0.14), 0 4px 16px rgba(15, 23, 42, 0.04);
    display: grid;
    grid-template-columns: 33% 1px 1fr;
    overflow: hidden;
  }
  .left-col {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 22px;
    background: linear-gradient(180deg, #fbfefd 0%, #f5fbf8 100%);
  }
  .illustration {
    width: 100%;
    max-width: 230px;
    height: auto;
    display: block;
    object-fit: contain;
    user-select: none;
  }
  .divider {
    width: 1px;
    background: #e6efe9;
    margin: 24px 0;
  }
  .right-col {
    padding: 28px 42px 28px;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .brand-row {
    display: flex;
    align-items: center;
    margin-bottom: 14px;
  }
  .brand-logo {
    height: 34px;
    width: auto;
    max-width: 220px;
    object-fit: contain;
    display: block;
  }
  .brand-fallback {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 21px;
    font-weight: 800;
    color: var(--hrms-green-800);
    letter-spacing: -0.02em;
  }
  .title {
    font-size: 25px;
    font-weight: 800;
    color: var(--hrms-text);
    letter-spacing: -0.025em;
    line-height: 1.2;
    margin-bottom: 4px;
  }
  .subtitle {
    font-size: 14px;
    color: var(--hrms-muted);
    line-height: 1.45;
    margin-bottom: 16px;
  }
  .alert-error {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #991b1b;
    border-radius: 12px;
    padding: 10px 12px;
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 14px;
    line-height: 1.4;
  }
  .alert-error.hidden { display: none; }
  .field-group { margin-bottom: 12px; }
  .field-label {
    display: block;
    font-size: 13px;
    font-weight: 700;
    color: #1e293b;
    margin-bottom: 5px;
  }
  .input-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .input-icon {
    position: absolute;
    left: 14px;
    width: 18px;
    height: 18px;
    color: #64748b;
    pointer-events: none;
    transition: color 0.18s ease;
  }
  .input-field {
    width: 100%;
    height: 42px;
    padding: 0 44px 0 42px;
    font-family: inherit;
    font-size: 14px;
    font-weight: 500;
    color: var(--hrms-text);
    background: #ffffff;
    border: 1.5px solid #cbd5e1;
    border-radius: 12px;
    outline: none;
    transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease;
  }
  .input-field::placeholder { color: #94a3b8; }
  .input-field:hover { border-color: #94a3b8; }
  .input-field:focus {
    border-color: var(--hrms-green-700);
    box-shadow: 0 0 0 4px rgba(11, 110, 59, 0.12);
  }
  .input-wrap:focus-within .input-icon { color: var(--hrms-green-700); }
  .toggle-btn {
    position: absolute;
    right: 8px;
    width: 34px;
    height: 34px;
    border: 0;
    background: transparent;
    color: #64748b;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .toggle-btn:hover { background: #f1f5f9; color: #0f172a; }
  .toggle-btn svg { width: 18px; height: 18px; }
  .req-box {
    background: var(--hrms-mint-panel);
    border: 1px solid #d5eadf;
    border-radius: 14px;
    padding: 11px 14px;
    margin: 4px 0 14px;
  }
  .req-header {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 700;
    color: var(--hrms-green-800);
    margin-bottom: 6px;
  }
  .req-header svg { width: 17px; height: 17px; color: var(--hrms-green-700); flex-shrink: 0; }
  .req-list {
    list-style: none;
    display: grid;
    gap: 4px;
  }
  .req-item {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 500;
    color: #475569;
    transition: color 0.18s ease;
  }
  .req-item svg {
    width: 15px;
    height: 15px;
    color: #94a3b8;
    flex-shrink: 0;
    transition: color 0.18s ease, transform 0.18s ease;
  }
  .req-item.met {
    color: var(--hrms-green-800);
    font-weight: 600;
  }
  .req-item.met svg {
    color: var(--hrms-green-700);
    transform: scale(1.06);
  }
  .req-item.error {
    color: #b91c1c;
  }
  .req-item.error svg {
    color: #dc2626;
  }
  .submit-btn {
    width: 100%;
    height: 44px;
    border: 0;
    border-radius: 12px;
    background: linear-gradient(135deg, #0b6e3b 0%, #064e2b 100%);
    color: #ffffff;
    font-family: inherit;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.01em;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 9px;
    cursor: pointer;
    box-shadow: 0 10px 24px -6px rgba(6, 78, 43, 0.42);
    transition: transform 0.15s ease, box-shadow 0.18s ease, filter 0.18s ease, opacity 0.18s ease;
  }
  .submit-btn:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: 0 14px 28px -6px rgba(6, 78, 43, 0.5);
    filter: brightness(1.04);
  }
  .submit-btn:active:not(:disabled) { transform: translateY(0); }
  .submit-btn:disabled { opacity: 0.72; cursor: wait; }
  .submit-btn svg { width: 17px; height: 17px; flex-shrink: 0; }
  .spinner {
    width: 16px;
    height: 16px;
    border: 2.2px solid rgba(255, 255, 255, 0.35);
    border-top-color: #ffffff;
    border-radius: 50%;
    animation: spin 0.7s linear infinite;
    display: none;
  }
  .submit-btn.loading .spinner { display: inline-block; }
  .submit-btn.loading .btn-icon { display: none; }
  @keyframes spin { to { transform: rotate(360deg); } }

  .success-wrap {
    padding: 8px 0;
  }
  .success-badge {
    width: 56px;
    height: 56px;
    border-radius: 16px;
    background: var(--hrms-mint-panel);
    border: 1px solid #bfe3cf;
    color: var(--hrms-green-700);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 18px;
  }
  .success-badge svg { width: 28px; height: 28px; }
  .success-note {
    margin-top: 16px;
    padding: 13px 15px;
    border-radius: 12px;
    background: var(--hrms-mint-panel);
    border: 1px solid #d5eadf;
    color: var(--hrms-green-800);
    font-size: 13.5px;
    font-weight: 600;
  }

  @media (max-width: 900px) {
    .card { grid-template-columns: 38% 1px 1fr; }
    .right-col { padding: 34px 30px; }
  }
  @media (max-width: 720px) {
    body { padding: 16px 12px; }
    .card {
      grid-template-columns: 1fr;
      border-radius: 22px;
    }
    .left-col {
      padding: 24px 20px 16px;
      border-bottom: 1px solid #e6efe9;
    }
    .illustration { max-width: 170px; }
    .divider { display: none; }
    .right-col { padding: 26px 22px 28px; }
    .title { font-size: 24px; }
  }
`;

export function renderResetPasswordForm(
  token: string,
  error: string,
  escapeHtml: (value: string) => string,
): string {
  const { illustration, logo, favicon } = getAssets();
  const safeToken = escapeHtml(token);
  const safeError = error ? escapeHtml(error) : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Choose a New Password &bull; MyOwn HRMS</title>
  ${favicon ? `<link rel="icon" type="image/png" href="${favicon}" />` : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>${SHARED_CSS}</style>
</head>
<body>
  ${WAVES_SVG}
  <main class="card">
    <section class="left-col" aria-hidden="true">
      ${illustration
      ? `<img class="illustration" src="${illustration}" alt="Password Security" />`
      : ''
    }
    </section>
    <div class="divider" aria-hidden="true"></div>
    <section class="right-col">
      <div class="brand-row">
        ${logo
      ? `<img class="brand-logo" src="${logo}" alt="MyOwn HRMS" />`
      : `<span class="brand-fallback">MyOwn HRMS</span>`
    }
      </div>
      <h1 class="title">Choose a New Password</h1>
      <p class="subtitle">Enter the password you want to use for this account.</p>

      <div id="formError" class="alert-error ${safeError ? '' : 'hidden'}" role="alert">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        <span id="formErrorText">${safeError}</span>
      </div>

      <form id="resetForm" method="post" action="/api/users/reset-password" enctype="multipart/form-data" novalidate>
        <input type="hidden" name="token" value="${safeToken}" />

        <div class="field-group">
          <label class="field-label" for="passwordInput">New Password</label>
          <div class="input-wrap">
            <svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
            <input
              id="passwordInput"
              class="input-field"
              name="password"
              type="password"
              required
              minlength="6"
              autocomplete="new-password"
              placeholder="Enter new password"
            />
            <button type="button" class="toggle-btn" data-target="passwordInput" aria-label="Show password">
              <svg class="eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
              <svg class="eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
            </button>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="confirmPasswordInput">Confirm Password</label>
          <div class="input-wrap">
            <svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
            <input
              id="confirmPasswordInput"
              class="input-field"
              name="confirmPassword"
              type="password"
              required
              minlength="6"
              autocomplete="new-password"
              placeholder="Confirm new password"
            />
            <button type="button" class="toggle-btn" data-target="confirmPasswordInput" aria-label="Show confirm password">
              <svg class="eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
              <svg class="eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
            </button>
          </div>
        </div>

        <div class="req-box">
          <div class="req-header">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6Z"/><path d="m8 12 3 3 5-6"/></svg>
            <span>Password requirements:</span>
          </div>
          <ul class="req-list">
            <li id="reqLength" class="req-item">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>
              <span>At least 6 characters (required)</span>
            </li>
            <li id="reqMatch" class="req-item">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>
              <span>Passwords must match (required)</span>
            </li>
            <li id="reqStrength" class="req-item">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>
              <span>Recommended: mix of uppercase, number &amp; symbol</span>
            </li>
          </ul>
        </div>

        <button id="submitBtn" class="submit-btn" type="submit">
          <span class="spinner" aria-hidden="true"></span>
          <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="16" cy="8" r="5"/><path d="m12 12-9 9v-4l3-3h3v-3"/></svg>
          <span id="submitBtnText">Save Password</span>
        </button>
      </form>
    </section>
  </main>

  <script>
    (function () {
      var form = document.getElementById('resetForm');
      var pwInput = document.getElementById('passwordInput');
      var confirmInput = document.getElementById('confirmPasswordInput');
      var reqLength = document.getElementById('reqLength');
      var reqMatch = document.getElementById('reqMatch');
      var reqStrength = document.getElementById('reqStrength');
      var errorBox = document.getElementById('formError');
      var errorText = document.getElementById('formErrorText');
      var submitBtn = document.getElementById('submitBtn');
      var submitBtnText = document.getElementById('submitBtnText');

      document.querySelectorAll('.toggle-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var target = document.getElementById(btn.getAttribute('data-target'));
          if (!target) return;
          var showing = target.type === 'text';
          target.type = showing ? 'password' : 'text';
          var openEye = btn.querySelector('.eye-open');
          var closedEye = btn.querySelector('.eye-closed');
          if (openEye) openEye.style.display = showing ? 'block' : 'none';
          if (closedEye) closedEye.style.display = showing ? 'none' : 'block';
          btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
        });
      });

      function updateRequirements() {
        var pw = pwInput.value || '';
        var cpw = confirmInput.value || '';
        reqLength.className = 'req-item' + (pw.length >= 6 ? ' met' : '');
        if (cpw.length > 0 && pw !== cpw) {
          reqMatch.className = 'req-item error';
        } else if (cpw.length > 0 && pw === cpw) {
          reqMatch.className = 'req-item met';
        } else {
          reqMatch.className = 'req-item';
        }
        var strong = pw.length >= 8 && /[A-Z]/.test(pw) && /[0-9]/.test(pw) && /[^A-Za-z0-9]/.test(pw);
        reqStrength.className = 'req-item' + (strong ? ' met' : '');
      }

      pwInput.addEventListener('input', updateRequirements);
      confirmInput.addEventListener('input', updateRequirements);

      form.addEventListener('submit', function (e) {
        var pw = pwInput.value || '';
        var cpw = confirmInput.value || '';
        if (pw.length < 6) {
          e.preventDefault();
          errorText.textContent = 'Password must be at least 6 characters.';
          errorBox.classList.remove('hidden');
          pwInput.focus();
          return;
        }
        if (pw !== cpw) {
          e.preventDefault();
          errorText.textContent = 'Passwords do not match.';
          errorBox.classList.remove('hidden');
          confirmInput.focus();
          return;
        }
        errorBox.classList.add('hidden');
        submitBtn.disabled = true;
        submitBtn.classList.add('loading');
        submitBtnText.textContent = 'Saving Password...';
      });
    })();
  </script>
</body>
</html>`;
}

function getLoginUrl(): string {
  const raw = (
    process.env.FRONTEND_URL ||
    process.env.APP_URL ||
    process.env.CLIENT_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const isProd = Boolean(
    process.env.RAILWAY_ENVIRONMENT ||
      process.env.RAILWAY_PUBLIC_DOMAIN ||
      process.env.NODE_ENV === 'production',
  );
  const isLocalRaw = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(raw);
  const base =
    raw && !(isProd && isLocalRaw)
      ? raw
      : isProd
        ? 'https://hrms-software-frontend.vercel.app'
        : 'http://localhost:3000';
  return `${base}/login`;
}

export function renderResetPasswordSuccess(): string {
  const { illustration, logo, favicon } = getAssets();
  const loginUrl = getLoginUrl();
  const safeLoginUrl = loginUrl.replace(/"/g, '&quot;');
  const jsLoginUrl = JSON.stringify(loginUrl);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="refresh" content="1;url=${safeLoginUrl}" />
  <title>Password Saved &bull; MyOwn HRMS</title>
  ${favicon ? `<link rel="icon" type="image/png" href="${favicon}" />` : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>${SHARED_CSS}</style>
</head>
<body>
  ${WAVES_SVG}
  <main class="card">
    <section class="left-col" aria-hidden="true">
      ${illustration
      ? `<img class="illustration" src="${illustration}" alt="Password Security" />`
      : ''
    }
    </section>
    <div class="divider" aria-hidden="true"></div>
    <section class="right-col">
      <div class="brand-row">
        ${logo
      ? `<img class="brand-logo" src="${logo}" alt="MyOwn HRMS" />`
      : `<span class="brand-fallback">MyOwn HRMS</span>`
    }
      </div>
      <div class="success-wrap">
        <div class="success-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6Z"/><path d="m8 12 3 3 5-6"/></svg>
        </div>
        <h1 class="title">Password Saved</h1>
        <p class="subtitle">Your password has been updated successfully. Redirecting you to the login page...</p>
        <a href="${safeLoginUrl}" class="submit-btn" style="text-decoration:none;margin-top:8px;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
          <span>Go to Login</span>
        </a>
      </div>
    </section>
  </main>
  <script>
    setTimeout(function () {
      window.location.replace(${jsLoginUrl});
    }, 800);
  </script>
</body>
</html>`;
}
