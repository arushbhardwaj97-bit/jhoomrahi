/**
 * JhoomRahi — Main Application Controller
 * Global Foundation, Navigation, Accessibility, Mock Auth, and Animations
 *
 * @file main.js
 * @description Manages global UI mechanics including dark/light mode toggle,
 * mobile drawer navigation, simulated authentication guards, toast notifications,
 * intersection-observer counters, smooth scrolling, and Lucide icon rendering.
 */

/* ========================================================================= */
/* 1. THEME & DARK MODE MANAGEMENT                                           */
/* ========================================================================= */

/**
 * Initializes dark mode based on localStorage key `jhoomrahi_theme` or system
 * `prefers-color-scheme`, synchronizes the `dark` class on `document.documentElement`,
 * and binds click listeners to all `[data-theme-toggle]` elements.
 *
 * @function initDarkMode
 * @returns {void}
 */
function initDarkMode() {
  const storedTheme = localStorage.getItem("jhoomrahi_theme");
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  
  if (storedTheme === "dark" || (!storedTheme && prefersDark)) {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }

  // Bind to all theme toggle buttons across desktop nav, mobile nav & drawer
  const toggleButtons = document.querySelectorAll("[data-theme-toggle]");
  toggleButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const isDark = document.documentElement.classList.toggle("dark");
      localStorage.setItem("jhoomrahi_theme", isDark ? "dark" : "light");
      initLucideIcons();
    });
  });
}

/* ========================================================================= */
/* 2. AUTHENTICATION STATE, ROUTE GUARDS & ACTION INTERCEPTORS               */
/* ========================================================================= */

let _cachedAuthUser = null;
let _authStateResolved = false;
let _authFetchPromise = null;
let _authUnreachableError = null;
let _authToastShown = false;

/**
 * Converts an uploaded image File into a compressed Base64 data URL.
 * Resizes images wider than maxDimension so payloads stay compact and fast.
 *
 * @async
 * @function readImageFileAsBase64
 * @param {File} file - Selected image file
 * @param {number} [maxDimension=1080] - Maximum width or height in px
 * @param {number} [quality=0.8] - JPEG compression quality (0-1)
 * @returns {Promise<string>} Base64 data URI
 */
function readImageFileAsBase64(file, maxDimension = 1080, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error("No file provided."));
      return;
    }
    if (!file.type || !file.type.startsWith("image/")) {
      reject(new Error("Please select a valid image file (PNG, JPG, WEBP)."));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      reject(new Error("Image must be smaller than 10MB."));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read selected image file."));
    reader.onload = () => {
      const rawDataUrl = reader.result;
      // Keep small PNG/GIF/WebP files intact if already under 250KB
      if (file.size <= 250 * 1024) {
        resolve(rawDataUrl);
        return;
      }

      const img = new Image();
      img.onerror = () => resolve(rawDataUrl);
      img.onload = () => {
        try {
          let { width, height } = img;
          if (width > maxDimension || height > maxDimension) {
            if (width >= height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(rawDataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL("image/jpeg", quality);
          resolve(compressed || rawDataUrl);
        } catch (err) {
          resolve(rawDataUrl);
        }
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}
window.readImageFileAsBase64 = readImageFileAsBase64;

/**
 * Escapes HTML special characters for safe template insertion.
 *
 * @function escapeHtml
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Formats a full name into a compact navbar display label (e.g. "Aarav S.").
 *
 * @function formatShortName
 * @param {string} fullName
 * @returns {string}
 */
function formatShortName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Member";
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[1].charAt(0).toUpperCase()}.`;
}

/**
 * Converts backend UserRole enum into a human-readable label.
 *
 * @function formatRoleLabel
 * @param {string} role
 * @returns {string}
 */
function formatRoleLabel(role) {
  switch (String(role || "").toUpperCase()) {
    case "STUDENT":
      return "Student";
    case "PROFESSIONAL":
      return "Professional";
    case "OWNER":
      return "Property Owner";
    case "ADMIN":
    case "SUPERADMIN":
      return "Member";
    default:
      return "Member";
  }
}

/**
 * Fetches and caches the current authenticated user via `getCurrentUser()` from api.js.
 * Deduplicates concurrent calls during initial page load.
 * Only clears auth state on explicit 401 Unauthorized; preserves state and notifies
 * on network or 5xx errors without redirecting to login.
 *
 * @async
 * @function fetchCurrentAuthUser
 * @param {boolean} [forceRefresh=false] - Bypass cached state and re-query /auth/me
 * @returns {Promise<Object|null>}
 */
async function fetchCurrentAuthUser(forceRefresh = false) {
  if (!forceRefresh && _authStateResolved) {
    return _cachedAuthUser;
  }
  if (!forceRefresh && _authFetchPromise) {
    return _authFetchPromise;
  }
  if (forceRefresh) {
    _authToastShown = false;
  }
  if (typeof getCurrentUser !== "function") {
    _cachedAuthUser = null;
    _authUnreachableError = null;
    _authStateResolved = true;
    return null;
  }

  _authFetchPromise = getCurrentUser()
    .then((user) => {
      _cachedAuthUser = user || null;
      _authUnreachableError = null;
      _authStateResolved = true;
      window.__currentUser = _cachedAuthUser;
      return _cachedAuthUser;
    })
    .catch((err) => {
      if (err && err.status === 401) {
        _cachedAuthUser = null;
        _authUnreachableError = null;
        _authStateResolved = true;
        window.__currentUser = null;
        return null;
      }

      // Network error (e.g. ERR_CONNECTION_REFUSED, timeout) or 5xx:
      // Do NOT clear auth state or redirect to login.
      _authUnreachableError = err || new Error("Server unreachable");
      _authStateResolved = true;
      if (!_authToastShown && typeof showToast === "function") {
        _authToastShown = true;
        showToast("Server is unreachable. Please check your connection.", "error");
      }
      return _cachedAuthUser;
    })
    .finally(() => {
      _authFetchPromise = null;
    });

  return _authFetchPromise;
}
window.fetchCurrentAuthUser = fetchCurrentAuthUser;
window.formatRoleLabel = formatRoleLabel;

/**
 * Checks whether the current user is authenticated based on the verified backend session.
 *
 * @function isLoggedIn
 * @returns {boolean} True if logged in, false in guest mode
 */
function isLoggedIn() {
  return Boolean(_cachedAuthUser);
}
window.isLoggedIn = isLoggedIn;
window.isAuthenticated = isLoggedIn;

/**
 * Calculates relative path to login.html based on current URL path depth.
 *
 * @function getLoginUrl
 * @returns {string} Relative URL to login.html
 */
function getLoginUrl() {
  const path = window.location.pathname.toLowerCase().replace(/\\/g, "/");
  const isSubdir = path.includes("/stay/") || path.includes("/travel/") || path.includes("/discover/");
  return isSubdir ? "../login.html" : "login.html";
}
window.getLoginUrl = getLoginUrl;

/**
 * Calculates relative path to profile.html based on current URL path depth.
 *
 * @function getProfileUrl
 * @returns {string} Relative URL to profile.html
 */
function getProfileUrl() {
  const path = window.location.pathname.toLowerCase().replace(/\\/g, "/");
  const isSubdir = path.includes("/stay/") || path.includes("/travel/") || path.includes("/discover/");
  return isSubdir ? "../profile.html" : "profile.html";
}
window.getProfileUrl = getProfileUrl;

/**
 * Calculates relative path to dashboard.html based on current URL path depth.
 *
 * @function getDashboardUrl
 * @returns {string} Relative URL to dashboard.html
 */
function getDashboardUrl() {
  const path = window.location.pathname.toLowerCase().replace(/\\/g, "/");
  const isSubdir = path.includes("/stay/") || path.includes("/travel/") || path.includes("/discover/");
  return isSubdir ? "../dashboard.html" : "dashboard.html";
}
window.getDashboardUrl = getDashboardUrl;

/**
 * Redirects an unauthenticated user to login.html with a warning toast.
 *
 * @function redirectUnauthenticatedToLogin
 * @returns {void}
 */
function redirectUnauthenticatedToLogin() {
  if (typeof showToast === "function") {
    showToast("Please log in to continue", "warning");
  }
  try {
    sessionStorage.setItem("auth_redirect_toast", "Please log in to continue");
  } catch (e) {}
  const target = getLoginUrl();
  setTimeout(() => {
    window.location.href = target;
  }, 400);
}

/**
 * Guard function for restricted user actions.
 * If user is authenticated, executes callback (if provided) and returns true.
 * If user is a guest, shows toast notification: "Please log in to continue",
 * sets a pending toast message in sessionStorage, redirects to login.html, and returns false.
 *
 * @function requireLogin
 * @param {string|Function} [actionOrCallback] - Action name string or callback function
 * @returns {boolean} True if logged in, false if guest (triggers redirect)
 */
function requireLogin(actionOrCallback) {
  if (!_authStateResolved) {
    fetchCurrentAuthUser().then((user) => {
      if (!user) {
        if (_authUnreachableError) {
          if (typeof showToast === "function") {
            showToast("Server is unreachable. Please check your connection.", "error");
          }
          return;
        }
        redirectUnauthenticatedToLogin();
      } else if (typeof actionOrCallback === "function") {
        actionOrCallback();
      }
    });
    return false;
  }

  if (!isLoggedIn()) {
    if (_authUnreachableError) {
      if (typeof showToast === "function") {
        showToast("Server is unreachable. Please check your connection.", "error");
      }
      return false;
    }
    redirectUnauthenticatedToLogin();
    return false;
  }
  if (typeof actionOrCallback === "function") {
    return actionOrCallback();
  }
  return true;
}
window.requireLogin = requireLogin;
window.requireAuth = requireLogin;

/**
 * Enforces route protection on restricted views using `getCurrentUser()` from api.js.
 * Guest users attempting to access `dashboard.html`, `profile.html`, `chat.html`,
 * or `post.html` creator routes are redirected to `login.html` when `getCurrentUser()`
 * returns null.
 * Public browsing routes (index.html, stay/browse.html, travel/calendar.html, discover/*, community.html)
 * are accessible without logging in.
 *
 * @async
 * @function protectPage
 * @returns {Promise<boolean>} True if route permitted, false if redirecting
 */
async function protectPage() {
  const path = window.location.pathname.toLowerCase().replace(/\\/g, "/");
  const isProtectedPage = 
    path.includes("dashboard.html") || 
    path.includes("profile.html") || 
    path.includes("chat.html") ||
    path.includes("post.html") ||
    path.endsWith("/dashboard") ||
    path.endsWith("/profile") ||
    path.endsWith("/chat") ||
    path.endsWith("/post");

  const user = await fetchCurrentAuthUser();

  if (isProtectedPage && !user && !_authUnreachableError) {
    try {
      sessionStorage.setItem("auth_redirect_toast", "Please log in to continue");
    } catch (e) {}
    const target = getLoginUrl();
    window.location.replace(target);
    return false;
  }
  return true;
}
window.protectPage = protectPage;
window.initAuth = protectPage;

// Execute immediate route guard on script load
protectPage();

/**
 * Logs the current user out via `logoutUser()` from api.js to clear HttpOnly cookies
 * on the backend, clears local session state, displays a toast alert, and redirects
 * to `login.html` using `window.location.replace`.
 *
 * @async
 * @function logout
 * @returns {Promise<void>}
 */
async function logout() {
  try {
    if (typeof logoutUser === "function") {
      await logoutUser();
    }
  } catch (e) {
    // Continue clearing client state and redirecting even if network fails
  }

  _cachedAuthUser = null;
  _authUnreachableError = null;
  _authToastShown = false;
  _authStateResolved = true;
  window.__currentUser = null;
  try {
    localStorage.removeItem("jhoomrahi_isLoggedIn");
    localStorage.removeItem("isLoggedIn");
  } catch (e) {}
  sessionStorage.clear();

  if (typeof showToast === "function") {
    showToast("Logged out successfully. Redirecting to login...", "info");
  }
  setTimeout(() => {
    const target = getLoginUrl();
    window.location.replace(target);
  }, 500);
}
window.logout = logout;

/**
 * Builds the navbar profile pill markup for an authenticated user.
 *
 * @function buildNavProfilePillHtml
 * @param {Object} user - Authenticated user object from /auth/me
 * @param {string} profileUrl - Relative URL to profile.html
 * @returns {string} HTML string for the profile pill
 */
function buildNavProfilePillHtml(user, profileUrl) {
  const fullName = user.name || user.email || "JhoomRahi Member";
  const shortName = formatShortName(fullName);
  const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName)}&background=6366f1&color=fff`;
  const avatarUrl = user.avatar || fallbackAvatar;
  const subtitle = user.city || formatRoleLabel(user.role);
  const verifiedBadge = user.isVerified
    ? `<svg class="w-3 h-3 text-indigo-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>`
    : "";

  return `
    <a href="${profileUrl}" class="flex items-center gap-2.5 p-1.5 pr-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors" data-nav-profile-pill aria-label="User Profile">
      <img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(fullName)}" class="w-8 h-8 rounded-xl object-cover shrink-0" onerror="this.onerror=null;this.src='${escapeHtml(fallbackAvatar)}';" loading="lazy" decoding="async">
      <div class="text-left text-xs leading-tight hidden sm:block">
        <p class="font-bold text-slate-900 dark:text-white flex items-center gap-1">
          <span>${escapeHtml(shortName)}</span>
          ${verifiedBadge}
        </p>
        <p class="text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(subtitle)}</p>
      </div>
    </a>
  `;
}

/**
 * Synchronizes navbar and drawer UI elements with the real authenticated user
 * fetched via `getCurrentUser()`.
 * - If unauthenticated (`user === null`): shows a "Log In" button in the navbar.
 * - If authenticated: populates the navbar and mobile drawer with the user's
 *   real name, avatar, verification status, and city/role.
 *
 * @async
 * @function initNavbarAuth
 * @returns {Promise<void>}
 */
async function initNavbarAuth() {
  const user = await fetchCurrentAuthUser();
  const loggedIn = Boolean(user);
  const loginUrl = getLoginUrl();
  const profileUrl = getProfileUrl();

  // Desktop Navbar Auth Container ([data-nav-auth-slot])
  const navAuthSlots = document.querySelectorAll("[data-nav-auth-slot]");
  navAuthSlots.forEach((slot) => {
    if (loggedIn) {
      slot.innerHTML = buildNavProfilePillHtml(user, profileUrl);
    } else {
      slot.innerHTML = `
        <a href="${loginUrl}" class="btn btn-primary text-xs sm:text-sm py-2 px-4 rounded-xl font-semibold shadow-sm flex items-center gap-1.5" data-nav-auth-btn aria-label="Log In">
          <span>Log In</span>
        </a>
      `;
    }
  });

  // Dynamic Fallback: Check all existing Profile Avatar elements in navbar
  const existingProfilePills = document.querySelectorAll(
    'header#navbar a[aria-label="User Profile"], header#navbar a[aria-label="Current User Profile"], header#navbar [data-nav-profile-pill]'
  );
  existingProfilePills.forEach((pill) => {
    if (pill.closest("[data-nav-auth-slot]")) return;
    if (!loggedIn) {
      const loginBtn = document.createElement("a");
      loginBtn.href = loginUrl;
      loginBtn.className = "btn btn-primary text-xs sm:text-sm py-2 px-4 rounded-xl font-semibold shadow-sm flex items-center gap-1.5";
      loginBtn.setAttribute("data-nav-auth-btn", "true");
      loginBtn.setAttribute("aria-label", "Log In");
      loginBtn.innerHTML = "<span>Log In</span>";
      pill.replaceWith(loginBtn);
    } else {
      pill.outerHTML = buildNavProfilePillHtml(user, profileUrl);
    }
  });

  if (!loggedIn) {
    const publicDashboardBtns = document.querySelectorAll(
      'header#navbar nav + div a[href*="dashboard.html"].btn-primary, header#navbar .hidden.md\\:flex a[href*="dashboard.html"].btn-primary'
    );
    publicDashboardBtns.forEach((btn) => {
      if (btn.closest("[data-nav-auth-slot]")) return;
      btn.href = loginUrl;
      btn.innerHTML = "<span>Log In</span>";
      btn.setAttribute("data-nav-auth-btn", "true");
      btn.setAttribute("aria-label", "Log In");
    });
  } else {
    // If logged in, swap any standalone static login buttons to Profile Avatar
    const staticLoginBtns = document.querySelectorAll(
      'header#navbar nav + div a[href*="login.html"].btn-primary, header#navbar .hidden.md\\:flex a[href*="login.html"].btn-primary'
    );
    staticLoginBtns.forEach((btn) => {
      if (btn.closest("[data-nav-auth-slot]")) return;
      btn.outerHTML = buildNavProfilePillHtml(user, profileUrl);
    });
  }

  // Update slide-out mobile drawer (#mobile-drawer) if present
  const mobileDrawer = document.getElementById("mobile-drawer");
  if (mobileDrawer) {
    const drawerHeader = mobileDrawer.querySelector(".p-4.bg-slate-50, [data-drawer-user-header]");
    if (drawerHeader) {
      if (!loggedIn) {
        drawerHeader.innerHTML = `
          <div class="flex items-center justify-between w-full gap-3">
            <div class="flex items-center gap-3">
              <div class="w-10 h-10 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center font-bold text-sm shrink-0">
                <i data-lucide="user" class="w-5 h-5"></i>
              </div>
              <div class="min-w-0">
                <p class="text-xs font-bold text-slate-900 dark:text-white truncate">Guest User</p>
                <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Welcome to JhoomRahi</p>
              </div>
            </div>
            <a href="${loginUrl}" class="btn btn-primary text-xs py-1.5 px-3 rounded-xl font-semibold shrink-0">Log In</a>
          </div>
        `;
      } else {
        const fullName = user.name || user.email || "JhoomRahi Member";
        const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName)}&background=6366f1&color=fff`;
        const avatarUrl = user.avatar || fallbackAvatar;
        const metaLine = [formatRoleLabel(user.role), user.city].filter(Boolean).join(" • ") || user.email;
        const verifiedIcon = user.isVerified
          ? `<i data-lucide="check-circle" class="w-3.5 h-3.5 text-indigo-500 shrink-0"></i>`
          : "";

        drawerHeader.innerHTML = `
          <div class="flex items-center gap-3 w-full">
            <img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(fullName)}" class="w-10 h-10 rounded-xl object-cover shrink-0 shadow-xs" onerror="this.onerror=null;this.src='${escapeHtml(fallbackAvatar)}';" loading="lazy" decoding="async">
            <div class="min-w-0 flex-1">
              <p class="text-xs font-bold text-slate-900 dark:text-white truncate flex items-center gap-1">
                <span>${escapeHtml(fullName)}</span>
                ${verifiedIcon}
              </p>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(metaLine)}</p>
            </div>
          </div>
        `;
      }
    }

    const drawerLogoutBtn = mobileDrawer.querySelector('button[onclick*="logout"], [data-drawer-logout]');
    if (drawerLogoutBtn) {
      if (!loggedIn) {
        const drawerLoginLink = document.createElement("a");
        drawerLoginLink.href = loginUrl;
        drawerLoginLink.className = "w-full btn btn-primary flex items-center justify-center gap-2 p-2.5 rounded-xl text-sm font-semibold text-center";
        drawerLoginLink.innerHTML = `<i data-lucide="log-in" class="w-4 h-4 shrink-0"></i><span>Log In / Sign Up</span>`;
        drawerLogoutBtn.replaceWith(drawerLoginLink);
      }
    }
  }

  // Update Alpine drawers in stay/browse.html, travel/calendar.html, discover/city.html
  const alpineDrawerAuthSlots = document.querySelectorAll("[data-mobile-drawer-auth]");
  alpineDrawerAuthSlots.forEach((slot) => {
    if (loggedIn) {
      slot.innerHTML = `
        <button type="button" onclick="logout()" class="w-full btn bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 text-xs py-2.5 rounded-xl text-center block font-semibold cursor-pointer">
          Log Out
        </button>
      `;
    } else {
      slot.innerHTML = `
        <a href="${loginUrl}" class="w-full btn btn-primary text-xs py-2.5 rounded-xl text-center block">
          Log in / Sign up
        </a>
      `;
    }
  });

  initLucideIcons();
  if (typeof initNotificationsBell === "function") {
    initNotificationsBell(user);
  }
}
window.initNavbarAuth = initNavbarAuth;

/**
 * Initializes global click interceptors for guest mode.
 * Catches user interactions on restricted actions (Chat with Host, Send Request,
 * Join Trip, Save PG, Post a Listing, Join Community, Create Post, In-App Chat),
 * shows the alert toast, and redirects to login.html.
 *
 * @function initActionInterceptors
 * @returns {void}
 */
function initActionInterceptors() {
  document.addEventListener("click", (e) => {
    if (isAuthenticated()) return;

    const target = e.target;
    if (!target || !target.closest) return;

    // 1. Intercept links to protected routes: chat.html, dashboard.html, profile.html, post.html
    const link = target.closest("a");
    if (link) {
      const href = (link.getAttribute("href") || "").toLowerCase().trim();
      const isProtectedLink = 
        href.includes("chat.html") || 
        href.includes("dashboard.html") || 
        href.includes("profile.html") ||
        href.includes("post.html");

      // Exception: already a link to login.html
      if (isProtectedLink && !href.includes("login.html") && !href.includes("signup.html")) {
        e.preventDefault();
        e.stopPropagation();
        requireAuth();
        return;
      }
    }

    // 2. Intercept buttons or clickable elements invoking restricted actions
    const actionBtn = target.closest(
      'button, a, [role="button"], input[type="submit"], [data-require-auth]'
    );
    if (actionBtn) {
      // Check explicit data-require-auth attribute
      if (actionBtn.hasAttribute("data-require-auth")) {
        e.preventDefault();
        e.stopPropagation();
        requireAuth();
        return;
      }

      // Check inline onclick or Alpine @click attributes
      const onclickAttr = actionBtn.getAttribute("onclick") || "";
      const alpineClick = actionBtn.getAttribute("@click") || actionBtn.getAttribute("x-on:click") || "";
      const allHandlers = (onclickAttr + " " + alpineClick).toLowerCase();

      const isRestrictedHandler = 
        allHandlers.includes("togglesavepg") ||
        allHandlers.includes("openhostchatmodal") ||
        allHandlers.includes("openconnectmodal") ||
        allHandlers.includes("sendconnectionrequest") ||
        allHandlers.includes("openjointripmodal") ||
        allHandlers.includes("submitjointrip") ||
        allHandlers.includes("togglemembership") ||
        allHandlers.includes("submitpost");

      if (isRestrictedHandler) {
        e.preventDefault();
        e.stopPropagation();
        requireAuth();
        return;
      }

      // Check text content or aria-label for restricted actions
      const text = (actionBtn.textContent || "").trim().toLowerCase();
      const aria = (actionBtn.getAttribute("aria-label") || "").toLowerCase();
      const title = (actionBtn.getAttribute("title") || "").toLowerCase();
      const combinedText = `${text} ${aria} ${title}`;

      const isRestrictedText = 
        combinedText.includes("chat with host") ||
        combinedText.includes("send request") ||
        combinedText.includes("join trip") ||
        combinedText.includes("join this squad") ||
        combinedText.includes("join travel squad") ||
        combinedText.includes("save pg") ||
        combinedText.includes("post a listing") ||
        combinedText.includes("post listing") ||
        combinedText.includes("plan a trip") ||
        combinedText.includes("join community") ||
        combinedText.includes("joined tribe") ||
        combinedText.includes("create post") ||
        combinedText.includes("post to feed") ||
        combinedText.includes("chat messages") ||
        combinedText.includes("direct chat");

      if (isRestrictedText) {
        // Exclude system controls (theme toggle, drawer dismiss, modal close)
        const isSystemControl = 
          actionBtn.hasAttribute("data-theme-toggle") ||
          actionBtn.hasAttribute("data-mobile-drawer-close") ||
          actionBtn.hasAttribute("data-mobile-drawer-toggle");

        if (!isSystemControl) {
          e.preventDefault();
          e.stopPropagation();
          requireAuth();
          return;
        }
      }
    }

    // 3. Intercept direct focus/click on community post creator input
    const postInput = target.closest('#community-post-input, [x-model="newPostContent"]');
    if (postInput) {
      e.preventDefault();
      e.stopPropagation();
      postInput.blur();
      requireAuth();
      return;
    }
  }, true); // Capture phase ensures immediate interception
}

/**
 * Checks for pending auth toast saved during redirect in sessionStorage.
 *
 * @function checkPendingAuthToast
 * @returns {void}
 */
function checkPendingAuthToast() {
  const pendingToast = sessionStorage.getItem("auth_redirect_toast");
  if (pendingToast) {
    sessionStorage.removeItem("auth_redirect_toast");
    setTimeout(() => {
      showToast(pendingToast, "warning");
    }, 250);
  }
}

/* ========================================================================= */
/* 3. MOBILE SLIDE-OUT DRAWER NAVIGATION                                     */
/* ========================================================================= */

/**
 * Initializes the mobile slide-out navigation drawer.
 * Binds click events to open triggers (`[data-mobile-drawer-toggle]`),
 * close buttons (`[data-mobile-drawer-close]`), and dark backdrop overlay.
 * Also handles keyboard ESC dismiss for accessibility.
 *
 * @function initMobileDrawer
 * @returns {void}
 */
function initMobileDrawer() {
  const toggleBtns = document.querySelectorAll("[data-mobile-drawer-toggle]");
  const closeBtns = document.querySelectorAll("[data-mobile-drawer-close]");
  const backdrop = document.getElementById("mobile-drawer-backdrop");
  const drawer = document.getElementById("mobile-drawer");

  /**
   * Opens the slide-out navigation drawer and locks body scroll
   */
  function openDrawer() {
    if (drawer) drawer.classList.add("active");
    if (backdrop) backdrop.classList.add("active");
    document.body.classList.add("overflow-hidden");
    initLucideIcons();
  }

  /**
   * Closes the slide-out navigation drawer and restores body scroll
   */
  function closeDrawer() {
    if (drawer) drawer.classList.remove("active");
    if (backdrop) backdrop.classList.remove("active");
    document.body.classList.remove("overflow-hidden");
  }

  toggleBtns.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openDrawer();
    });
  });

  closeBtns.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeDrawer();
    });
  });

  if (backdrop) {
    backdrop.addEventListener("click", closeDrawer);
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeDrawer();
    }
  });
}

/* ========================================================================= */
/* 4. TYPEWRITER ANIMATION                                                   */
/* ========================================================================= */

/**
 * Executes a looping typewriter animation across a list of phrases.
 *
 * @function startTypewriter
 * @param {string[]} [lines] - Array of strings to cycle through
 * @param {string} [elementId="typewriter-text"] - DOM container ID
 * @returns {void}
 */
function startTypewriter(lines, elementId = "typewriter-text") {
  const fallbackLines = [
    "PGs, Flatmates & Verified Co-Living",
    "Weekend Treks, Roadtrips & Spiti Drives",
    "Midnight Chai, Hidden Cafes & Study Spots",
    "College & City Tech Communities"
  ];
  const activeLines = (lines && lines.length > 0) ? lines : (typeof TYPEWRITER_LINES !== "undefined" ? TYPEWRITER_LINES : fallbackLines);
  const el = document.getElementById(elementId);
  if (!el || !activeLines || activeLines.length === 0) return;

  let lineIndex = 0;
  let charIndex = 0;
  let isDeleting = false;
  let typeSpeed = 50;

  function tick() {
    const currentLine = activeLines[lineIndex];

    if (isDeleting) {
      charIndex--;
      el.textContent = currentLine.substring(0, charIndex);
      typeSpeed = 25;
    } else {
      charIndex++;
      el.textContent = currentLine.substring(0, charIndex);
      typeSpeed = 50 + Math.random() * 30; // Natural human rhythm
    }

    if (!isDeleting && charIndex === currentLine.length) {
      // Pause at full sentence
      typeSpeed = 2400;
      isDeleting = true;
    } else if (isDeleting && charIndex === 0) {
      isDeleting = false;
      lineIndex = (lineIndex + 1) % activeLines.length;
      typeSpeed = 400;
    }

    setTimeout(tick, typeSpeed);
  }

  tick();
}

/* ========================================================================= */
/* 5. METRIC COUNT-UP STATISTICAL OBSERVER                                   */
/* ========================================================================= */

/**
 * Easing equation (easeOutCubic) for natural statistical count-up transitions.
 *
 * @function easeOutCubic
 * @param {number} t - Progress normalized between 0 and 1
 * @returns {number} Eased progress
 */
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Observes elements with `[data-counter]` and executes an ease-out count-up
 * animation when they intersect the visible viewport.
 *
 * @function initCounters
 * @returns {void}
 */
function initCounters() {
  const counterElements = document.querySelectorAll("[data-counter]");
  if (!counterElements.length) return;

  const observer = new IntersectionObserver((entries, obs) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        const el = entry.target;
        const target = parseFloat(el.getAttribute("data-target")) || 0;
        const prefix = el.getAttribute("data-prefix") || "";
        const suffix = el.getAttribute("data-suffix") || "";
        const duration = 1800; // ms
        const startTime = performance.now();

        function animate(now) {
          const elapsed = now - startTime;
          const progress = Math.min(elapsed / duration, 1);
          const currentVal = Math.floor(easeOutCubic(progress) * target);

          // Indian numbering formatting
          el.textContent = `${prefix}${currentVal.toLocaleString("en-IN")}${suffix}`;

          if (progress < 1) {
            requestAnimationFrame(animate);
          } else {
            el.textContent = `${prefix}${target.toLocaleString("en-IN")}${suffix}`;
          }
        }

        requestAnimationFrame(animate);
        obs.unobserve(el);
      }
    });
  }, { threshold: 0.35 });

  counterElements.forEach((el) => observer.observe(el));
}

/* ========================================================================= */
/* 6. TOAST NOTIFICATIONS                                                    */
/* ========================================================================= */

/**
 * Dismisses floating toasts matching a key or text substring.
 *
 * @function dismissToast
 * @param {string} [key] - Optional data-toast-key identifier
 * @param {string} [textMatch] - Optional case-insensitive text substring to match
 * @returns {void}
 */
function dismissToast(key, textMatch) {
  const toastContainer = document.getElementById("toast-container");
  if (!toastContainer) return;

  Array.from(toastContainer.children).forEach((el) => {
    const matchesKey = key && el.dataset && el.dataset.toastKey === key;
    const matchesText =
      textMatch &&
      (el.textContent || "").toLowerCase().includes(String(textMatch).toLowerCase());
    if (matchesKey || matchesText) {
      el.remove();
    }
  });
}

/**
 * Renders an accessible floating toast notification at bottom-right.
 *
 * @function showToast
 * @param {string} msg - Message copy to display
 * @param {"info" | "success" | "warning" | "error"} [type="info"] - Visual tone category
 * @param {{ key?: string, persist?: boolean, duration?: number }} [options={}] - Optional toast behavior
 * @returns {HTMLElement}
 */
function showToast(msg, type = "info", options = {}) {
  let toastContainer = document.getElementById("toast-container");
  if (!toastContainer) {
    toastContainer = document.createElement("div");
    toastContainer.id = "toast-container";
    toastContainer.className = "fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none";
    document.body.appendChild(toastContainer);
  }

  if (options && options.key) {
    dismissToast(options.key);
  }

  const toast = document.createElement("div");
  toast.className = "toast show pointer-events-auto flex items-center gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 px-4 py-3 rounded-2xl shadow-xl text-sm font-medium transition-all duration-300";
  if (options && options.key) {
    toast.dataset.toastKey = options.key;
  }
  
  let iconHtml = `<svg class="w-5 h-5 text-indigo-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>`;
  if (type === "success") {
    iconHtml = `<svg class="w-5 h-5 text-lime-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>`;
  } else if (type === "warning") {
    iconHtml = `<svg class="w-5 h-5 text-amber-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>`;
  } else if (type === "error") {
    iconHtml = `<svg class="w-5 h-5 text-rose-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>`;
  }

  const iconSpan = document.createElement("span");
  iconSpan.innerHTML = iconHtml;
  const msgSpan = document.createElement("span");
  msgSpan.textContent = String(msg || "");
  
  toast.appendChild(iconSpan);
  toast.appendChild(msgSpan);
  toastContainer.appendChild(toast);

  if (!options?.persist) {
    const duration = typeof options?.duration === "number" ? options.duration : 3200;
    setTimeout(() => {
      if (!toast.isConnected) return;
      toast.classList.remove("show");
      toast.classList.add("opacity-0", "translate-y-4");
      setTimeout(() => toast.remove(), 350);
    }, duration);
  }

  return toast;
}

// Expose globally
window.showToast = showToast;
window.dismissToast = dismissToast;

/* ========================================================================= */
/* 7. SCROLL & NAVIGATION UTILITIES                                          */
/* ========================================================================= */

/**
 * Configures smooth native anchor scrolling for in-page section links (`href="#..."`).
 *
 * @function initSmoothScroll
 * @returns {void}
 */
function initSmoothScroll() {
  document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener("click", function (e) {
      const targetId = this.getAttribute("href");
      if (targetId === "#" || targetId === "") return;
      
      const targetEl = document.querySelector(targetId);
      if (targetEl) {
        e.preventDefault();
        targetEl.scrollIntoView({
          behavior: "smooth",
          block: "start"
        });
      }
    });
  });
}

/**
 * Binds confetti celebration burst to interactive elements with `[data-confetti]`.
 *
 * @function initConfetti
 * @returns {void}
 */
function initConfetti() {
  const confettiTriggers = document.querySelectorAll("[data-confetti]");
  confettiTriggers.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (typeof confetti === "function") {
        confetti({
          particleCount: 80,
          spread: 70,
          origin: { y: 0.65 },
          colors: ["#6366f1", "#a3e635", "#fb7185", "#f59e0b"]
        });
      }
    });
  });
}

/**
 * Updates primary navigation header glass elevation and border density on window scroll.
 * Navbar remains ALWAYS sticky.
 *
 * @function initNavScroll
 * @returns {void}
 */
function initNavScroll() {
  const nav = document.getElementById("navbar") || document.querySelector("header.sticky") || document.querySelector("header");
  if (!nav) return;

  function checkScroll() {
    if (window.scrollY > 20) {
      nav.classList.add("shadow-md", "border-b", "border-slate-200/90", "dark:border-slate-800/90");
    } else {
      nav.classList.remove("shadow-md", "border-b", "border-slate-200/90", "dark:border-slate-800/90");
    }
  }

  window.addEventListener("scroll", checkScroll, { passive: true });
  checkScroll();
}

/* ========================================================================= */
/* 8. CONNECTION SYSTEM HELPERS (BACKEND-BACKED, NO LOCALSTORAGE)            */
/* ========================================================================= */

function getConnectionsData() {
  return {
    connections: [],
    receivedRequests: [],
    sentRequests: []
  };
}

function saveConnectionsData() {
  // Connections are persisted via /api/v1/connections endpoints
}

window.getConnectionsData = getConnectionsData;
window.saveConnectionsData = saveConnectionsData;

/**
 * Injects current year dynamically into copyright footers (`#current-year`).
 *
 * @function initFooterYear
 * @returns {void}
 */
function initFooterYear() {
  const yearEl = document.getElementById("current-year");
  if (yearEl) {
    yearEl.textContent = new Date().getFullYear();
  }
}

/**
 * Safely invokes Lucide icon SVG generation across the document DOM.
 *
 * @function initLucideIcons
 * @returns {void}
 */
function initLucideIcons() {
  if (typeof lucide !== "undefined" && typeof lucide.createIcons === "function") {
    lucide.createIcons();
  }
}

// Expose globally
window.initLucideIcons = initLucideIcons;

/* ========================================================================= */
/* 8b. SHARED OTP INPUT & COUNTDOWN HELPERS                                  */
/* ========================================================================= */

/**
 * Shared 6-digit OTP box input, paste, keyboard navigation, and resend timer helpers
 * used by Alpine.js auth controllers in signup.html and login.html.
 */
const JhoomRahiOtp = {
  isValidEmail(val) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val || "").trim());
  },

  focusBox(index, prefix = "otp-digit-") {
    setTimeout(() => {
      const el = document.getElementById(`${prefix}${index}`);
      if (el) {
        el.focus();
        if (typeof el.select === "function") el.select();
      }
    }, 20);
  },

  handleInput(ctx, index, event, prefix = "otp-digit-") {
    ctx.errorMessage = "";
    const raw = String(event.target.value || "").replace(/\D/g, "");

    if (!raw) {
      ctx.otpDigits[index] = "";
      event.target.value = "";
      return;
    }

    // Handle multi-digit browser/OS autofill into a single box
    if (raw.length > 1) {
      const chars = raw.slice(0, 6 - index).split("");
      chars.forEach((ch, offset) => {
        ctx.otpDigits[index + offset] = ch;
        const targetEl = document.getElementById(`${prefix}${index + offset}`);
        if (targetEl) targetEl.value = ch;
      });
      const nextIdx = Math.min(index + chars.length, 5);
      this.focusBox(nextIdx, prefix);
      return;
    }

    ctx.otpDigits[index] = raw;
    event.target.value = raw;
    if (index < 5) {
      this.focusBox(index + 1, prefix);
    }
  },

  handleKeydown(ctx, index, event, prefix = "otp-digit-") {
    if (event.key === "Backspace") {
      if (!ctx.otpDigits[index] && index > 0) {
        event.preventDefault();
        ctx.otpDigits[index - 1] = "";
        const prevEl = document.getElementById(`${prefix}${index - 1}`);
        if (prevEl) {
          prevEl.value = "";
          prevEl.focus();
        }
      }
      return;
    }

    if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      this.focusBox(index - 1, prefix);
    } else if (event.key === "ArrowRight" && index < 5) {
      event.preventDefault();
      this.focusBox(index + 1, prefix);
    }
  },

  handlePaste(ctx, event, prefix = "otp-digit-") {
    const pasted = (event.clipboardData || window.clipboardData)?.getData("text") || "";
    const digits = pasted.replace(/\D/g, "").slice(0, 6);
    if (!digits) return;

    event.preventDefault();
    ctx.errorMessage = "";
    for (let i = 0; i < 6; i++) {
      const ch = digits[i] || "";
      ctx.otpDigits[i] = ch;
      const box = document.getElementById(`${prefix}${i}`);
      if (box) box.value = ch;
    }
    this.focusBox(Math.min(digits.length, 6) - 1, prefix);
  },

  clearDigits(ctx, prefix = "otp-digit-") {
    ctx.otpDigits = ["", "", "", "", "", ""];
    for (let i = 0; i < 6; i++) {
      const box = document.getElementById(`${prefix}${i}`);
      if (box) box.value = "";
    }
  },

  startCountdown(ctx, seconds = 60) {
    this.stopCountdown(ctx);
    ctx.resendCountdown = seconds;
    ctx._resendTimer = setInterval(() => {
      if (ctx.resendCountdown > 1) {
        ctx.resendCountdown -= 1;
      } else {
        this.stopCountdown(ctx);
      }
    }, 1000);
  },

  stopCountdown(ctx) {
    if (ctx._resendTimer) {
      clearInterval(ctx._resendTimer);
      ctx._resendTimer = null;
    }
    ctx.resendCountdown = 0;
  }
};

window.JhoomRahiOtp = JhoomRahiOtp;

/* ========================================================================= */
/* 8. GLOBAL DOM INITIALIZATION                                              */
/* ========================================================================= */

document.addEventListener("DOMContentLoaded", () => {
  initDarkMode();
  protectPage();
  initNavbarAuth();
  initActionInterceptors();
  checkPendingAuthToast();
  initMobileDrawer();
  startTypewriter();
  initCounters();
  initSmoothScroll();
  initConfetti();
  initNavScroll();
  initFooterYear();
  initLucideIcons();
  if (typeof initAmbientAurora === "function") initAmbientAurora();
  if (typeof initFluxCards === "function") initFluxCards();
  if (typeof initMagneticButtons === "function") initMagneticButtons();
});

// Guaranteed secondary rendering when CDN resources finish loading
window.addEventListener("load", () => {
  initLucideIcons();
  if (typeof initFluxCards === "function") initFluxCards();
  if (typeof initMagneticButtons === "function") initMagneticButtons();
});

/* ========================================================================= */
/* 9. PHASE 3: NOTIFICATIONS BELL + PANEL, OPTIMISTIC UI & SKELETON HELPERS  */
/* ========================================================================= */

const _notifState = {
  open: false,
  loading: false,
  loaded: false,
  items: [],
  unreadCount: 0,
  panels: [],
  badges: [],
  userId: null,
};

function formatRelativeTimeShort(dateInput) {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  const sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (sec < 60) return "Just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 7 * 86400) return `${Math.floor(sec / 86400)}d ago`;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function getAppRelativeHref(rawLink) {
  if (!rawLink || typeof rawLink !== "string") return "";
  const trimmed = rawLink.trim();
  if (/^https?:\/\//i.test(trimmed)) return "";
  const clean = trimmed.replace(/^\/+/, "");
  const path = window.location.pathname.toLowerCase().replace(/\\/g, "/");
  const isSubdir = path.includes("/stay/") || path.includes("/travel/") || path.includes("/discover/");
  return isSubdir ? `../${clean}` : clean;
}

function syncNotifBadges() {
  const count = Math.max(0, Number(_notifState.unreadCount) || 0);
  _notifState.badges.forEach((badge) => {
    if (count > 0) {
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  });
}

function renderNotifPanelBody(panel) {
  const listEl = panel.querySelector("[data-notif-list]");
  const markAllBtn = panel.querySelector("[data-notif-mark-all]");
  if (!listEl) return;

  if (markAllBtn) {
    markAllBtn.disabled = _notifState.unreadCount <= 0;
  }

  if (_notifState.loading && !_notifState.loaded) {
    listEl.innerHTML = Array.from({ length: 3 })
      .map(
        () => `
        <div class="p-3.5 border-b border-slate-100 dark:border-slate-800 flex items-start gap-3">
          <div class="w-2.5 h-2.5 rounded-full skeleton mt-1.5 shrink-0"></div>
          <div class="flex-1 space-y-2">
            <div class="jr-skeleton-line skeleton w-2/3"></div>
            <div class="jr-skeleton-line skeleton w-full"></div>
          </div>
        </div>`
      )
      .join("");
    return;
  }

  if (!_notifState.items.length) {
    listEl.innerHTML = `
      <div class="p-8 text-center space-y-2">
        <div class="w-11 h-11 mx-auto rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center text-lg">🔔</div>
        <p class="font-heading font-bold text-sm text-slate-900 dark:text-white">All caught up</p>
        <p class="text-xs text-slate-500 dark:text-slate-400">Connection requests, trip joins, and safety alerts appear here.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = _notifState.items
    .map((n) => {
      const isUnread = !n.isRead;
      const timeLabel = formatRelativeTimeShort(n.createdAt);
      const isConnReq = n.type === "CONNECTION_REQUEST";
      const connId = n.connectionId || (n.metadata && n.metadata.connectionId) || "";
      const connStatus = n.connectionStatus || (isConnReq && connId ? "PENDING" : "");
      const senderId = (n.sender && n.sender.id) || (n.metadata && n.metadata.senderId) || "";
      const senderName = (n.sender && n.sender.name) || (n.metadata && n.metadata.senderName) || "Member";
      const senderAvatar =
        (n.sender && n.sender.avatar) ||
        (n.metadata && n.metadata.senderAvatar) ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(senderName)}&background=6366f1&color=fff`;
      const profileHref = senderId ? getAppRelativeHref(`/user.html?id=${encodeURIComponent(senderId)}`) : "";

      const typeEmoji =
        n.type === "CONNECTION_REQUEST"
          ? "🤝"
          : n.type === "CONNECTION_ACCEPTED"
          ? "✅"
          : n.type === "TRIP_JOINED"
          ? "🧭"
          : n.type === "SAFETY_WARNING"
          ? "🛡️"
          : n.type === "MODERATION_APPROVED"
          ? "🎉"
          : n.type === "MODERATION_REJECTED"
          ? "⚠️"
          : n.type === "VERIFICATION_GRANTED"
          ? "✓"
          : "🔔";

      const actionHtml =
        isConnReq && connId && connStatus === "PENDING"
          ? `
            <div class="flex items-center gap-2 mt-2" data-notif-actions>
              <button type="button" class="jr-notif-action-btn is-accept" data-notif-conn-action="ACCEPTED" data-conn-id="${escapeHtml(connId)}" data-notif-id="${escapeHtml(n.id)}">Accept</button>
              <button type="button" class="jr-notif-action-btn is-decline" data-notif-conn-action="DECLINED" data-conn-id="${escapeHtml(connId)}" data-notif-id="${escapeHtml(n.id)}">Decline</button>
              ${profileHref ? `<a href="${escapeHtml(profileHref)}" class="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline ml-auto">Profile</a>` : ""}
            </div>`
          : isConnReq && connStatus === "ACCEPTED"
          ? `<p class="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 mt-1.5">Accepted ✓${profileHref ? ` · <a href="${escapeHtml(profileHref)}" class="underline">View Profile</a>` : ""}</p>`
          : isConnReq && connStatus === "DECLINED"
          ? `<p class="text-[10px] font-semibold text-slate-400 mt-1.5">Declined</p>`
          : "";

      const avatarHtml = senderId
        ? `<a href="${escapeHtml(profileHref)}" class="shrink-0 mt-0.5" title="View ${escapeHtml(senderName)} profile">
             <img src="${escapeHtml(senderAvatar)}" alt="${escapeHtml(senderName)}" class="w-9 h-9 rounded-full object-cover ring-1 ring-slate-200 dark:ring-slate-700" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=Member&background=6366f1&color=fff';">
           </a>`
        : `<span class="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-sm shrink-0 mt-0.5" aria-hidden="true">${typeEmoji}</span>`;

      return `
        <div class="jr-notif-item ${isUnread ? "unread" : ""}" data-notif-row="${escapeHtml(n.id)}">
          <span class="jr-notif-dot" style="opacity:${isUnread ? "1" : "0"};"></span>
          ${avatarHtml}
          <div class="min-w-0 flex-1">
            <button type="button" class="w-full text-left cursor-pointer" data-notif-id="${escapeHtml(n.id)}" data-notif-link="${escapeHtml(n.link || "")}">
              <div class="flex items-start justify-between gap-2">
                <p class="text-xs font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(n.title || "Notification")}</p>
                <span class="text-[10px] text-slate-400 shrink-0 tabular-nums">${escapeHtml(timeLabel)}</span>
              </div>
              <p class="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">${escapeHtml(n.message || "")}</p>
            </button>
            ${actionHtml}
          </div>
        </div>
      `;
    })
    .join("");
}

function renderAllNotifPanels() {
  syncNotifBadges();
  _notifState.panels.forEach((p) => {
    p.hidden = !_notifState.open;
    renderNotifPanelBody(p);
  });
}

async function fetchNotificationsState() {
  if (typeof getNotifications !== "function" || !_notifState.userId) return;
  _notifState.loading = true;
  renderAllNotifPanels();
  try {
    const data = await getNotifications(false);
    _notifState.items = Array.isArray(data?.notifications) ? data.notifications : [];
    _notifState.unreadCount =
      typeof data?.unreadCount === "number"
        ? data.unreadCount
        : _notifState.items.filter((x) => !x.isRead).length;
    _notifState.loaded = true;
  } catch {
    _notifState.loaded = true;
  } finally {
    _notifState.loading = false;
    renderAllNotifPanels();
  }
}

async function optimisticMarkNotifRead(notifId, rawLink) {
  const item = _notifState.items.find((n) => n.id === notifId);
  const wasUnread = item && !item.isRead;
  const prevUnreadCount = _notifState.unreadCount;

  if (wasUnread) {
    item.isRead = true;
    _notifState.unreadCount = Math.max(0, _notifState.unreadCount - 1);
    renderAllNotifPanels();
  }

  const targetHref = getAppRelativeHref(rawLink);
  try {
    if (wasUnread && typeof markNotificationRead === "function") {
      await markNotificationRead(notifId);
    }
    if (targetHref) {
      window.location.href = targetHref;
    }
  } catch {
    if (wasUnread && item) {
      item.isRead = false;
      _notifState.unreadCount = prevUnreadCount;
      renderAllNotifPanels();
    }
    if (typeof showToast === "function") {
      showToast("Could not update notification. Please retry.", "error");
    }
  }
}

async function optimisticMarkAllNotifsRead() {
  if (_notifState.unreadCount <= 0) return;
  const prevSnapshot = _notifState.items.map((n) => ({ id: n.id, isRead: n.isRead }));
  const prevUnread = _notifState.unreadCount;

  _notifState.items.forEach((n) => {
    n.isRead = true;
  });
  _notifState.unreadCount = 0;
  renderAllNotifPanels();

  try {
    if (typeof markAllNotificationsRead === "function") {
      await markAllNotificationsRead();
    }
    if (typeof showToast === "function") {
      showToast("All notifications marked as read.", "success");
    }
  } catch {
    _notifState.items.forEach((n) => {
      const prev = prevSnapshot.find((p) => p.id === n.id);
      if (prev) n.isRead = prev.isRead;
    });
    _notifState.unreadCount = prevUnread;
    renderAllNotifPanels();
    if (typeof showToast === "function") {
      showToast("Failed to mark notifications as read.", "error");
    }
  }
}

async function optimisticRespondFromNotif(notifId, connId, status) {
  const item = _notifState.items.find((n) => n.id === notifId);
  const prevStatus = item ? item.connectionStatus : "PENDING";
  const prevRead = item ? item.isRead : false;
  const prevUnread = _notifState.unreadCount;

  // Optimistic update
  if (item) {
    item.connectionStatus = status;
    if (!item.isRead) {
      item.isRead = true;
      _notifState.unreadCount = Math.max(0, _notifState.unreadCount - 1);
    }
  }
  renderAllNotifPanels();

  try {
    if (typeof respondToConnection !== "function") {
      throw new Error("Connections API unavailable.");
    }
    await respondToConnection(connId, status);
    if (typeof markNotificationRead === "function" && !prevRead && notifId) {
      markNotificationRead(notifId).catch(() => {});
    }
    window.dispatchEvent(new CustomEvent("jr:connections-updated"));
    if (typeof showToast === "function") {
      showToast(
        status === "ACCEPTED" ? "Connection accepted!" : "Connection request declined.",
        status === "ACCEPTED" ? "success" : "info"
      );
    }
  } catch (err) {
    // Rollback on failure
    if (item) {
      item.connectionStatus = prevStatus;
      item.isRead = prevRead;
      _notifState.unreadCount = prevUnread;
    }
    renderAllNotifPanels();
    if (typeof showToast === "function") {
      showToast(err?.message || "Could not update request. Reverted.", "error");
    }
  }
}

function createNotifWidget(isCompact = false) {
  const wrapper = document.createElement("div");
  wrapper.className = "jr-notif-wrapper";
  wrapper.setAttribute("data-jr-notif-mounted", "true");
  wrapper.innerHTML = `
    <button type="button" class="jr-notif-btn ${isCompact ? "is-compact" : ""}" data-notif-toggle aria-label="Notifications" aria-expanded="false" aria-haspopup="true">
      <svg class="${isCompact ? "w-4 h-4" : "w-4 h-4 sm:w-[18px] sm:h-[18px]"}" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
      </svg>
      <span class="jr-notif-badge" data-notif-badge hidden>0</span>
    </button>
    <div class="jr-notif-panel" data-notif-panel role="dialog" aria-label="Notifications Panel" hidden>
      <div class="jr-notif-header">
        <div class="min-w-0">
          <p class="font-heading font-bold text-sm text-slate-900 dark:text-white leading-none">Notifications</p>
          <p class="text-[10px] text-slate-500 dark:text-slate-400 mt-1">Requests, trips, communities & safety</p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button type="button" data-notif-mark-all class="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-40 cursor-pointer">
            Mark all read
          </button>
          <button type="button" data-notif-close class="sm:hidden p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer" aria-label="Close notifications">✕</button>
        </div>
      </div>
      <div class="jr-notif-list" data-notif-list></div>
      <div class="p-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 text-center">
        <a href="${escapeHtml(getAppRelativeHref('/profile.html?tab=connections'))}" class="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline">Manage All Connections →</a>
      </div>
    </div>
  `;

  const toggleBtn = wrapper.querySelector("[data-notif-toggle]");
  const panel = wrapper.querySelector("[data-notif-panel]");
  const badge = wrapper.querySelector("[data-notif-badge]");
  const markAllBtn = wrapper.querySelector("[data-notif-mark-all]");
  const closeBtn = wrapper.querySelector("[data-notif-close]");
  const listEl = wrapper.querySelector("[data-notif-list]");

  _notifState.panels.push(panel);
  _notifState.badges.push(badge);

  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    _notifState.open = !_notifState.open;
    toggleBtn.setAttribute("aria-expanded", String(_notifState.open));
    renderAllNotifPanels();
    if (_notifState.open) {
      fetchNotificationsState();
    }
  });

  if (closeBtn) {
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      _notifState.open = false;
      toggleBtn.setAttribute("aria-expanded", "false");
      renderAllNotifPanels();
    });
  }

  markAllBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    optimisticMarkAllNotifsRead();
  });

  listEl.addEventListener("click", (e) => {
    const connBtn = e.target.closest("[data-notif-conn-action]");
    if (connBtn) {
      e.stopPropagation();
      optimisticRespondFromNotif(
        connBtn.getAttribute("data-notif-id"),
        connBtn.getAttribute("data-conn-id"),
        connBtn.getAttribute("data-notif-conn-action")
      );
      return;
    }
    if (e.target.closest("a")) {
      return;
    }
    const btn = e.target.closest("[data-notif-id]");
    if (!btn) return;
    e.stopPropagation();
    optimisticMarkNotifRead(btn.getAttribute("data-notif-id"), btn.getAttribute("data-notif-link"));
  });

  return wrapper;
}

function initNotificationsBell(user) {
  if (!user || !user.id) {
    document.querySelectorAll("[data-jr-notif-mounted]").forEach((el) => el.remove());
    _notifState.panels = [];
    _notifState.badges = [];
    _notifState.userId = null;
    _notifState.open = false;
    return;
  }

  // Avoid mounting on login/signup/forgot-password pages
  const path = window.location.pathname.toLowerCase();
  if (/(?:login|signup|forgot-password|admin)\.html$/i.test(path)) return;

  _notifState.userId = user.id;

  // Mount beside desktop auth slot
  document.querySelectorAll("[data-nav-auth-slot]").forEach((slot) => {
    const parent = slot.parentElement;
    if (!parent || parent.querySelector("[data-jr-notif-mounted]")) return;
    const widget = createNotifWidget(false);
    parent.insertBefore(widget, slot);
  });

  // Mount inside compact mobile app header right controls
  document.querySelectorAll("header.mobile-app-header").forEach((hdr) => {
    if (hdr.querySelector("[data-jr-notif-mounted]")) return;
    const rightGroup = hdr.lastElementChild;
    if (rightGroup && rightGroup.tagName === "DIV") {
      const widget = createNotifWidget(true);
      rightGroup.insertBefore(widget, rightGroup.firstChild);
    }
  });

  if (!_notifState._globalBound) {
    _notifState._globalBound = true;
    document.addEventListener("click", (e) => {
      if (_notifState.open && !e.target.closest("[data-jr-notif-mounted]")) {
        _notifState.open = false;
        document.querySelectorAll("[data-notif-toggle]").forEach((b) => b.setAttribute("aria-expanded", "false"));
        renderAllNotifPanels();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && _notifState.open) {
        _notifState.open = false;
        renderAllNotifPanels();
      }
    });
    window.addEventListener("jr:notifications-refresh", () => {
      if (_notifState.userId) fetchNotificationsState();
    });
    window.addEventListener("focus", () => {
      if (_notifState.userId && _notifState.loaded) fetchNotificationsState();
    });
  }

  fetchNotificationsState();
}
window.initNotificationsBell = initNotificationsBell;

/**
 * Reusable Optimistic UI helper: applies change instantly, rolls back & shows toast on failure.
 */
async function runOptimisticAction({ apply, commit, rollback, successMessage, errorMessage }) {
  if (typeof apply === "function") apply();
  try {
    const result = await commit();
    if (successMessage && typeof showToast === "function") {
      showToast(successMessage, "success");
    }
    return result;
  } catch (err) {
    if (typeof rollback === "function") rollback(err);
    if (typeof showToast === "function") {
      showToast(errorMessage || err?.message || "Action failed. Changes reverted.", "error");
    }
    throw err;
  }
}
window.runOptimisticAction = runOptimisticAction;

/**
 * Reusable skeleton card grid markup generator (prevents blank screens & CLS).
 */
function renderCardSkeletons(count = 3) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="jr-skeleton-card" aria-hidden="true">
        <div class="jr-skeleton-media skeleton"></div>
        <div class="jr-skeleton-body">
          <div class="jr-skeleton-line skeleton w-2/5"></div>
          <div class="jr-skeleton-line skeleton w-4/5" style="height:0.95rem;"></div>
          <div class="jr-skeleton-line skeleton w-3/5"></div>
          <div class="flex items-center justify-between pt-2">
            <div class="jr-skeleton-line skeleton w-20"></div>
            <div class="jr-skeleton-line skeleton w-16" style="height:1.75rem;border-radius:0.75rem;"></div>
          </div>
        </div>
      </div>`
    )
    .join("");
}
window.renderCardSkeletons = renderCardSkeletons;

/**
 * Reusable empty state component with clear CTA.
 */
function renderEmptyState({
  icon = "🔍",
  title = "No results found",
  message = "Try adjusting your filters or exploring another city.",
  primaryLabel = "",
  primaryHref = "",
  primaryOnclick = "",
} = {}) {
  const ctaHtml = primaryLabel
    ? primaryHref
      ? `<a href="${escapeHtml(primaryHref)}" class="btn btn-primary text-xs py-2.5 px-5 rounded-xl mt-1">${escapeHtml(primaryLabel)}</a>`
      : `<button type="button" ${primaryOnclick ? `onclick="${escapeHtml(primaryOnclick)}"` : ""} class="btn btn-primary text-xs py-2.5 px-5 rounded-xl mt-1">${escapeHtml(primaryLabel)}</button>`
    : "";
  return `
    <div class="jr-empty-state col-span-full">
      <div class="jr-empty-state-icon">${escapeHtml(icon)}</div>
      <h4 class="font-heading font-bold text-base sm:text-lg text-slate-900 dark:text-white">${escapeHtml(title)}</h4>
      <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md">${escapeHtml(message)}</p>
      ${ctaHtml}
    </div>
  `;
}
window.renderEmptyState = renderEmptyState;
