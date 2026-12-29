/**
 * JhoomRahi — Real REST API Client & Backend Integration Layer
 * @file api.js
 * @description Provides the asynchronous API client connecting the frontend
 * to the JhoomRahi Express + Prisma + PostgreSQL backend using HttpOnly cookie
 * authentication (`credentials: 'include'`).
 */

const USE_MOCK = false;
const API_BASE_URL =
  (typeof window !== "undefined" && window.JHOOMRAHI_API_BASE) ||
  "https://jhoomrahi-backend.onrender.com/api/v1";
const SOCKET_BASE_URL =
  (typeof window !== "undefined" && window.JHOOMRAHI_SOCKET_BASE) ||
  "https://jhoomrahi-backend.onrender.com";
const MOCK_LATENCY_MS = 60;

/**
 * Creates a configured Socket.io client connected to SOCKET_BASE_URL with
 * cross-origin HttpOnly cookies and automatic reconnection enabled.
 *
 * @function createChatSocket
 * @param {Object} [options={}] - Optional Socket.io client overrides
 * @returns {import('socket.io-client').Socket|null}
 */
function createChatSocket(options = {}) {
  if (typeof io !== "function") return null;
  return io(SOCKET_BASE_URL, {
    withCredentials: true,
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    ...options,
  });
}
let _csrfToken = null;
function setCsrfToken(token) {
  if (typeof token === "string" && token.trim()) {
    _csrfToken = token.trim();
    if (typeof window !== "undefined") window.__csrfToken = _csrfToken;
  }
}

function getCsrfToken() {
  if (_csrfToken) return _csrfToken;
  if (typeof window !== "undefined" && window.__csrfToken) return window.__csrfToken;
  if (typeof document !== "undefined" && document.cookie) {
    const match = document.cookie.match(/(?:^|;\s*)csrfToken=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return null;
}

/**
 * Debounced + AbortController-backed search helper to prevent stale request races.
 * @param {(signal: AbortSignal, ...args: any[]) => Promise<any>} fn
 * @param {number} [delayMs=300]
 */
function createDebouncedAbortableSearch(fn, delayMs = 300) {
  let timer = null;
  let controller = null;
  const run = (...args) => {
    if (timer) clearTimeout(timer);
    if (controller) {
      controller.abort();
      controller = null;
    }
    timer = setTimeout(() => {
      controller = typeof AbortController === "function" ? new AbortController() : null;
      const signal = controller ? controller.signal : undefined;
      Promise.resolve(fn(signal, ...args)).catch((err) => {
        if (err && (err.name === "AbortError" || err.isAborted)) return;
      });
    }, delayMs);
  };
  run.cancel = () => {
    if (timer) clearTimeout(timer);
    if (controller) {
      controller.abort();
      controller = null;
    }
  };
  return run;
}

window.SOCKET_BASE_URL = SOCKET_BASE_URL;
window.createChatSocket = createChatSocket;
window.trySilentRefresh = trySilentRefresh;
window.createDebouncedAbortableSearch = createDebouncedAbortableSearch;

/**
 * Simulates network request latency before resolving provided mock payload.
 * Retained for optional offline/mock fallback when USE_MOCK is toggled to true.
 *
 * @template T
 * @function mockFetch
 * @param {T} data - Data to resolve
 * @param {number} [latency=MOCK_LATENCY_MS] - Milliseconds delay
 * @returns {Promise<T>}
 */
function mockFetch(data, latency = MOCK_LATENCY_MS) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(data), latency);
  });
}

/* ========================================================================= */
/* 0. CORE FETCH WRAPPER, QUERY BUILDER & ERROR HANDLING                     */
/* ========================================================================= */

/**
 * Displays a user-friendly error toast if `showToast` is loaded.
 *
 * @function notifyApiError
 * @param {string} message - Toast text
 * @returns {void}
 */
function notifyApiError(message) {
  if (typeof showToast === "function") {
    showToast(message || "Failed to load data. Please try again.", "error");
  }
}

/**
 * Serializes a flat filter object into a URL query string, omitting empty,
 * undefined, null, or "all" sentinel values.
 *
 * @function buildQueryString
 * @param {Object} [params={}] - Key-value query parameters
 * @returns {string} Query string prefixed with '?' or empty string
 */
function buildQueryString(params = {}) {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    const str = String(value).trim();
    if (!str || str.toLowerCase() === "all") return;
    searchParams.set(key, str);
  });
  const qs = searchParams.toString();
  return qs ? `?${qs}` : "";
}

let refreshPromise = null;

/**
 * Attempts to silently refresh the HttpOnly accessToken cookie once.
 * Deduplicates concurrent refresh calls.
 *
 * @async
 * @function trySilentRefresh
 * @returns {Promise<boolean>} True if refresh succeeded
 */
let _isRedirectingToLogin = false;

function handleUnauthorizedSessionRedirect(endpoint, hadSession) {
  if (typeof window === "undefined") return;
  const path = window.location.pathname || "";
  const isAuthPage = /(?:login|signup|forgot-password)\.html$/i.test(path);
  const isProtectedPage = /(?:dashboard|chat|profile)\.html$/i.test(path) || /\/(?:stay|travel)\/post\.html$/i.test(path);

  // Never redirect from auth pages or passive /auth/me guest probes
  if (isAuthPage || endpoint === "/auth/me") return;
  if (!hadSession && !isProtectedPage) return;
  if (_isRedirectingToLogin) return;

  _isRedirectingToLogin = true;
  window.__currentUser = null;
  const loginPath = /\/(?:stay|travel|discover)\//.test(path) ? "../login.html" : "login.html";
  const redirectTarget = `${path}${window.location.search || ""}`;
  window.location.href = `${loginPath}?redirect=${encodeURIComponent(redirectTarget)}`;
}

async function trySilentRefresh() {
  if (!refreshPromise) {
    refreshPromise = fetch(`${API_BASE_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: {
        "X-Requested-With": "JhoomRahi",
        ...(getCsrfToken() ? { "X-CSRF-Token": getCsrfToken() } : {}),
      },
    })
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.data?.csrfToken) setCsrfToken(data.data.csrfToken);
        }
        return res.ok;
      })
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

/**
 * Central HTTP client wrapper around `fetch`.
 * Always sends `credentials: 'include'` so HttpOnly auth cookies are included.
 * Handles JSON parsing, automatic 401 token refresh, and clean error toasts.
 *
 * @async
 * @function apiRequest
 * @param {string} endpoint - API path relative to API_BASE_URL (e.g. '/pgs')
 * @param {Object} [options={}] - Fetch options plus custom flags
 * @param {boolean} [options.silent=false] - Suppress toast notification on error
 * @param {string} [options.fallbackToast] - Custom fallback error toast message
 * @param {boolean} [options._retried=false] - Internal flag preventing refresh loops
 * @returns {Promise<any>} Parsed JSON response body
 */
/**
 * Generates a unique idempotency key for safe retry/double-click protection.
 * @returns {string}
 */
function createIdempotencyKey(prefix = "jr") {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}
window.createIdempotencyKey = createIdempotencyKey;

async function apiRequest(endpoint, options = {}) {
  const {
    silent = false,
    fallbackToast = "Failed to load data. Please try again.",
    _retried = false,
    idempotencyKey = null,
    idempotent = false,
    headers: customHeaders = {},
    body,
    ...fetchOptions
  } = options;

  const headers = { ...customHeaders };
  const methodUpper = String(fetchOptions.method || "GET").toUpperCase();
  const isStateChanging = ["POST", "PUT", "PATCH", "DELETE"].includes(methodUpper);
  if (isStateChanging) {
    if (!headers["X-Requested-With"]) {
      headers["X-Requested-With"] = "JhoomRahi";
    }
    const csrfToken = getCsrfToken();
    if (csrfToken && !headers["X-CSRF-Token"]) {
      headers["X-CSRF-Token"] = csrfToken;
    }
    if (idempotencyKey && !headers["Idempotency-Key"]) {
      headers["Idempotency-Key"] = String(idempotencyKey);
    } else if (idempotent && !headers["Idempotency-Key"]) {
      headers["Idempotency-Key"] = createIdempotencyKey(methodUpper.toLowerCase());
    }
  }
  if (body !== undefined && !(body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...fetchOptions,
      headers,
      body,
      credentials: "include",
    });
  } catch (networkErr) {
    if (networkErr && networkErr.name === "AbortError") {
      const abortErr = new Error("Request aborted.");
      abortErr.name = "AbortError";
      abortErr.isAborted = true;
      throw abortErr;
    }
    const err = new Error(fallbackToast);
    err.cause = networkErr;
    err.isNetworkError = true;
    if (!silent) {
      notifyApiError(fallbackToast);
    }
    throw err;
  }

  // Attempt one silent token refresh on 401 for non-auth-mutation endpoints
  const isAuthEndpoint =
    endpoint.startsWith("/auth/login") ||
    endpoint.startsWith("/auth/register") ||
    endpoint.startsWith("/auth/forgot-password") ||
    endpoint.startsWith("/auth/refresh") ||
    endpoint.startsWith("/auth/logout");

  const hadSession = typeof window !== "undefined" && Boolean(window.__currentUser);

  if (response.status === 401 && !isAuthEndpoint && !_retried) {
    const refreshed = await trySilentRefresh();
    if (refreshed) {
      return apiRequest(endpoint, { ...options, _retried: true });
    }
    handleUnauthorizedSessionRedirect(endpoint, hadSession);
  } else if (response.status === 401 && !isAuthEndpoint && _retried) {
    handleUnauthorizedSessionRedirect(endpoint, hadSession);
  }

  const payload = await response.json().catch(() => null);

  if (payload?.data?.csrfToken) {
    setCsrfToken(payload.data.csrfToken);
  }

  if (!response.ok) {
    const serverMessage =
      payload?.errors?.[0]?.message ||
      payload?.message ||
      fallbackToast;

    const err = new Error(serverMessage);
    err.status = response.status;
    err.data = payload;

    if (!silent) {
      // Use server message for 4xx validation/auth errors; clean fallback for 5xx
      const toastMsg = response.status >= 500 ? fallbackToast : serverMessage;
      notifyApiError(toastMsg);
    }
    throw err;
  }

  return payload;
}

/* ========================================================================= */
/* 1. AUTHENTICATION APIS                                                    */
/* ========================================================================= */

/**
 * Authenticates a user with email and password via HttpOnly cookies.
 * Route: POST /api/v1/auth/login
 *
 * @async
 * @function loginUser
 * @param {string} email
 * @param {string} password
 * @returns {Promise<{success: boolean, message: string, data: {user: Object}}>}
 */
async function loginUser(email, password) {
  return apiRequest("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
    silent: true,
    fallbackToast: "Unable to sign in. Please check your connection.",
  });
}

/**
 * Registers a new user account and sets HttpOnly auth cookies.
 * Route: POST /api/v1/auth/register
 *
 * @async
 * @function registerUser
 * @param {Object} userData - { name, email, password, role?, city?, avatar?, securityQuestion1, securityAnswer1, securityQuestion2, securityAnswer2 }
 * @returns {Promise<{success: boolean, message: string, data: {user: Object}}>}
 */
async function registerUser(userData) {
  return apiRequest("/auth/register", {
    method: "POST",
    body: JSON.stringify(userData),
    silent: true,
    fallbackToast: "Unable to create account. Please try again.",
  });
}

/**
 * Step 1 of Forgot Password: Fetches security questions for a registered email.
 * Route: POST /api/v1/auth/forgot-password/questions
 *
 * @async
 * @function getForgotPasswordQuestions
 * @param {string} email
 * @returns {Promise<{success: boolean, data: {email: string, securityQuestion1: string, securityQuestion2: string}}>}
 */
async function getForgotPasswordQuestions(email) {
  return apiRequest("/auth/forgot-password/questions", {
    method: "POST",
    body: JSON.stringify({ email }),
    silent: true,
    fallbackToast: "Unable to look up account. Please try again.",
  });
}

/**
 * Step 2 of Forgot Password: Verifies both security answers and returns a resetToken.
 * Route: POST /api/v1/auth/forgot-password/verify
 *
 * @async
 * @function verifyForgotPasswordAnswers
 * @param {string} email
 * @param {string} securityAnswer1
 * @param {string} securityAnswer2
 * @returns {Promise<{success: boolean, data: {resetToken: string}}>}
 */
async function verifyForgotPasswordAnswers(email, securityAnswer1, securityAnswer2) {
  return apiRequest("/auth/forgot-password/verify", {
    method: "POST",
    body: JSON.stringify({ email, securityAnswer1, securityAnswer2 }),
    silent: true,
    fallbackToast: "Unable to verify security answers. Please try again.",
  });
}

/**
 * Step 3 of Forgot Password: Sets a new password using a verified resetToken.
 * Route: POST /api/v1/auth/forgot-password/reset
 *
 * @async
 * @function resetForgotPassword
 * @param {string} resetToken
 * @param {string} newPassword
 * @returns {Promise<{success: boolean, message: string}>}
 */
async function resetForgotPassword(resetToken, newPassword) {
  return apiRequest("/auth/forgot-password/reset", {
    method: "POST",
    body: JSON.stringify({ resetToken, newPassword }),
    silent: true,
    fallbackToast: "Unable to reset password. Please try again.",
  });
}

/**
 * Fetches the currently authenticated user's profile from HttpOnly cookie session.
 * Route: GET /api/v1/auth/me
 * Returns null ONLY when unauthenticated (401); rethrows network/5xx errors.
 *
 * @async
 * @function getCurrentUser
 * @returns {Promise<Object|null>}
 */
async function getCurrentUser() {
  try {
    const res = await apiRequest("/auth/me", {
      method: "GET",
      silent: true,
    });
    return res?.data?.user || null;
  } catch (err) {
    if (err && err.status === 401) {
      return null;
    }
    throw err;
  }
}

/**
 * Refreshes the user's access and refresh tokens using HttpOnly cookies.
 * Route: POST /api/v1/auth/refresh
 *
 * @async
 * @function refreshSession
 * @returns {Promise<Object|null>}
 */
async function refreshSession() {
  const res = await apiRequest("/auth/refresh", {
    method: "POST",
    silent: true,
  });
  return res?.data?.user || null;
}

/**
 * Logs out the current user and clears server HttpOnly cookies.
 * Route: POST /api/v1/auth/logout
 *
 * @async
 * @function logoutUser
 * @returns {Promise<Object>}
 */
async function logoutUser() {
  return apiRequest("/auth/logout", {
    method: "POST",
    silent: true,
  });
}

/* ========================================================================= */
/* 2. PLATFORM METRICS & LANDING HIGHLIGHTS                                  */
/* ========================================================================= */

/**
 * Fetches platform macro statistics.
 * Route: GET /api/v1/stats
 *
 * @async
 * @function getStats
 * @returns {Promise<Array>}
 */
async function getStats() {
  if (USE_MOCK) return mockFetch(typeof STATS !== "undefined" ? STATS : []);
  const res = await apiRequest("/stats", { method: "GET" });
  return res?.data?.stats || res?.data || res || [];
}

/**
 * Fetches community member testimonials.
 * Route: GET /api/v1/testimonials
 *
 * @async
 * @function getTestimonials
 * @returns {Promise<Array>}
 */
async function getTestimonials() {
  if (USE_MOCK) return mockFetch(typeof TESTIMONIALS !== "undefined" ? TESTIMONIALS : []);
  const res = await apiRequest("/testimonials", { method: "GET" });
  return res?.data?.testimonials || res?.data || res || [];
}

/**
 * Fetches top-rated PG accommodations for featured sections.
 * Route: GET /api/v1/pgs?limit=6&sortBy=rating
 *
 * @async
 * @function getFeaturedPGs
 * @returns {Promise<Array>}
 */
async function getFeaturedPGs() {
  if (USE_MOCK) return mockFetch(typeof FEATURED_PGS !== "undefined" ? FEATURED_PGS : []);
  const res = await apiRequest("/pgs?limit=6&sortBy=rating", { method: "GET" });
  return res?.data?.pgs || [];
}

/**
 * Fetches soonest upcoming trips for featured sections.
 * Route: GET /api/v1/trips?limit=6&sortBy=soonest
 *
 * @async
 * @function getUpcomingTrips
 * @returns {Promise<Array>}
 */
async function getUpcomingTrips() {
  if (USE_MOCK) return mockFetch(typeof UPCOMING_TRIPS !== "undefined" ? UPCOMING_TRIPS : []);
  const res = await apiRequest("/trips?limit=6&sortBy=soonest", { method: "GET" });
  return res?.data?.trips || [];
}

/**
 * Normalizes a Place object from the backend API so `img` and `gallery`
 * are always populated alongside `images`.
 *
 * @function normalizePlace
 * @param {Object} place
 * @returns {Object}
 */
function normalizePlace(place) {
  if (!place || typeof place !== "object") return place;
  const images = Array.isArray(place.images)
    ? place.images.filter(Boolean)
    : place.img
      ? [place.img]
      : [];
  const fallbackImg = "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800";
  return {
    ...place,
    images,
    img: place.img || images[0] || fallbackImg,
    gallery: Array.isArray(place.gallery) && place.gallery.length > 0 ? place.gallery : images,
  };
}

/**
 * Fetches trending spots across food, places, and fun.
 * Route: GET /api/v1/discover/trending
 *
 * @async
 * @function getTrendingPlaces
 * @returns {Promise<Array>}
 */
async function getTrendingPlaces() {
  const res = await apiRequest("/discover/trending", { method: "GET" });
  const places = res?.data?.places || [];
  return Array.isArray(places) ? places.map(normalizePlace) : [];
}

/* ========================================================================= */
/* 3. STAY & ROOMMATE APIS                                                   */
/* ========================================================================= */

/**
 * Lists PG / flat accommodations with optional search and filters.
 * Route: GET /api/v1/pgs
 *
 * @async
 * @function getPGs
 * @param {Object} [filters={}] - { search, city, area, type, gender, minRent, maxRent, amenity, verifiedOnly, sortBy, page, limit }
 * @returns {Promise<Array>} Array of PG objects
 */
async function getPGs(filters = {}, requestOptions = {}) {
  if (USE_MOCK) return mockFetch(typeof PGS !== "undefined" ? PGS : []);

  const normalized = { ...filters };
  if (normalized.gender && String(normalized.gender).toLowerCase() !== "all") {
    normalized.gender = String(normalized.gender).toUpperCase();
  } else {
    delete normalized.gender;
  }

  const qs = buildQueryString(normalized);
  try {
    const res = await apiRequest(`/pgs${qs}`, { method: "GET", silent: true, ...requestOptions });
    return res?.data?.pgs || [];
  } catch (firstErr) {
    if (firstErr?.name === "AbortError" || firstErr?.isAborted) throw firstErr;
    // Retry once silently for Render cold-start / transient 502-504 blips
    const retryable = firstErr?.isNetworkError || [502, 503, 504].includes(firstErr?.status);
    if (retryable) {
      await new Promise((r) => setTimeout(r, 1200));
      const res = await apiRequest(`/pgs${qs}`, {
        method: "GET",
        silent: true,
        fallbackToast: "Failed to load stays. Please try again.",
        ...requestOptions,
      });
      return res?.data?.pgs || [];
    }
    throw firstErr;
  }
}

/**
 * Fetches a single PG listing by UUID.
 * Route: GET /api/v1/pgs/:id
 *
 * @async
 * @function getPGById
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
async function getPGById(id) {
  if (!id) return null;
  if (USE_MOCK) {
    return mockFetch((typeof PGS !== "undefined" ? PGS : []).find((p) => p.id === id) || null);
  }
  const res = await apiRequest(`/pgs/${encodeURIComponent(id)}`, { method: "GET" });
  return res?.data?.pg || null;
}

/**
 * Creates a new PG listing (requires authenticated session).
 * Route: POST /api/v1/pgs
 *
 * @async
 * @function createPG
 * @param {Object} pgData
 * @returns {Promise<Object>}
 */
async function createPG(pgData) {
  const res = await apiRequest("/pgs", {
    method: "POST",
    idempotent: true,
    body: JSON.stringify(pgData),
    fallbackToast: "Failed to publish listing. Please try again.",
  });
  return res?.data?.pg || res?.data;
}

/**
 * Updates an existing PG listing owned by the current user.
 * Route: PUT /api/v1/pgs/:id
 *
 * @async
 * @function updatePG
 * @param {string} id
 * @param {Object} pgData
 * @returns {Promise<Object>}
 */
async function updatePG(id, pgData) {
  const res = await apiRequest(`/pgs/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(pgData),
    fallbackToast: "Failed to update listing. Please try again.",
  });
  return res?.data?.pg || res?.data;
}

/**
 * Lists PGs saved/shortlisted by the authenticated user.
 * Route: GET /api/v1/pgs/saved
 *
 * @async
 * @function getSavedPGs
 * @returns {Promise<Array>}
 */
async function getSavedPGs() {
  const res = await apiRequest("/pgs/saved", { method: "GET", silent: true });
  return res?.data?.pgs || [];
}

/**
 * Saves/shortlists a PG listing.
 * Route: POST /api/v1/pgs/:id/save
 *
 * @async
 * @function savePG
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function savePG(id) {
  const res = await apiRequest(`/pgs/${encodeURIComponent(id)}/save`, {
    method: "POST",
    idempotent: true,
    fallbackToast: "Failed to save listing. Please try again.",
  });
  return res?.data;
}

/**
 * Removes a PG listing from shortlist.
 * Route: DELETE /api/v1/pgs/:id/save
 *
 * @async
 * @function unsavePG
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function unsavePG(id) {
  const res = await apiRequest(`/pgs/${encodeURIComponent(id)}/save`, {
    method: "DELETE",
    fallbackToast: "Failed to remove saved listing. Please try again.",
  });
  return res?.data;
}

/**
 * Deletes a PG listing owned by the current user.
 * Route: DELETE /api/v1/pgs/:id
 *
 * @async
 * @function deletePG
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function deletePG(id) {
  return apiRequest(`/pgs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallbackToast: "Failed to delete listing. Please try again.",
  });
}

/**
 * Lists roommate profiles with optional gender and lifestyle filters.
 * Route: GET /api/v1/roommates
 *
 * @async
 * @function getRoommates
 * @param {string} [gender="all"] - "all" | "male" | "female" | "co-ed" | "UNISEX" | "MALE" | "FEMALE"
 * @param {Object} [filters={}] - { search, city, minBudget, maxBudget, sleepHabit, foodHabit, cleanliness, hasFlat, sortBy, page, limit }
 * @returns {Promise<Array>}
 */
async function getRoommates(gender = "all", filters = {}, requestOptions = {}) {
  if (USE_MOCK) return mockFetch(typeof ROOMMATES !== "undefined" ? ROOMMATES : []);

  const normalized = { ...filters };
  if (gender && String(gender).toLowerCase() !== "all" && !normalized.seekingGender) {
    const g = String(gender).toLowerCase();
    normalized.seekingGender = g === "co-ed" || g === "unisex" ? "UNISEX" : g.toUpperCase();
  }

  const qs = buildQueryString(normalized);
  const res = await apiRequest(`/roommates${qs}`, { method: "GET", ...requestOptions });
  return res?.data?.roommates || [];
}

/**
 * Fetches the authenticated user's own roommate profile.
 * Route: GET /api/v1/roommates/me
 *
 * @async
 * @function getMyRoommateProfile
 * @returns {Promise<Object|null>}
 */
async function getMyRoommateProfile() {
  try {
    const res = await apiRequest("/roommates/me", { method: "GET", silent: true });
    return res?.data?.roommate || null;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/**
 * Fetches a single roommate profile by UUID.
 * Route: GET /api/v1/roommates/:id
 *
 * @async
 * @function getRoommateById
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
async function getRoommateById(id) {
  if (!id) return null;
  const res = await apiRequest(`/roommates/${encodeURIComponent(id)}`, { method: "GET" });
  return res?.data?.roommate || null;
}

/**
 * Creates the authenticated user's roommate profile.
 * Route: POST /api/v1/roommates
 *
 * @async
 * @function createRoommateProfile
 * @param {Object} data
 * @returns {Promise<Object>}
 */
async function createRoommateProfile(data) {
  const res = await apiRequest("/roommates", {
    method: "POST",
    body: JSON.stringify(data),
    fallbackToast: "Failed to save roommate profile. Please try again.",
  });
  return res?.data?.roommate || res?.data;
}

/**
 * Updates a roommate profile by ID.
 * Route: PUT /api/v1/roommates/:id
 *
 * @async
 * @function updateRoommateProfile
 * @param {string} id
 * @param {Object} data
 * @returns {Promise<Object>}
 */
async function updateRoommateProfile(id, data) {
  const res = await apiRequest(`/roommates/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(data),
    fallbackToast: "Failed to update roommate profile. Please try again.",
  });
  return res?.data?.roommate || res?.data;
}

/**
 * Deletes a roommate profile by ID.
 * Route: DELETE /api/v1/roommates/:id
 *
 * @async
 * @function deleteRoommateProfile
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function deleteRoommateProfile(id) {
  return apiRequest(`/roommates/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallbackToast: "Failed to delete roommate profile. Please try again.",
  });
}

/* ========================================================================= */
/* 4. TRAVEL SQUADS & CALENDAR APIS                                          */
/* ========================================================================= */

/**
 * Lists travel squads with optional filters.
 * Route: GET /api/v1/trips
 *
 * @async
 * @function getTrips
 * @param {Object} [filters={}] - { search, destination, originCity, vibe, maxBudget, startAfter, sortBy, page, limit }
 * @returns {Promise<Array>}
 */
async function getTrips(filters = {}) {
  if (USE_MOCK) return mockFetch(typeof TRIPS !== "undefined" ? TRIPS : []);

  const qs = buildQueryString(filters);
  const res = await apiRequest(`/trips${qs}`, { method: "GET" });
  return res?.data?.trips || [];
}

/**
 * Lists trips joined or hosted by the authenticated user.
 * Route: GET /api/v1/trips/joined
 *
 * @async
 * @function getJoinedTrips
 * @returns {Promise<Array>}
 */
async function getJoinedTrips() {
  const res = await apiRequest("/trips/joined", { method: "GET", silent: true });
  return res?.data?.trips || [];
}

/**
 * Fetches a single trip with host and participant squad details.
 * Route: GET /api/v1/trips/:id
 *
 * @async
 * @function getTripById
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
async function getTripById(id) {
  if (!id) return null;
  if (USE_MOCK) {
    return mockFetch((typeof TRIPS !== "undefined" ? TRIPS : []).find((t) => t.id === id) || null);
  }
  const res = await apiRequest(`/trips/${encodeURIComponent(id)}`, { method: "GET" });
  return res?.data?.trip || null;
}

/**
 * Creates a new travel squad trip.
 * Route: POST /api/v1/trips
 *
 * @async
 * @function createTrip
 * @param {Object} tripData
 * @returns {Promise<Object>}
 */
async function createTrip(tripData) {
  const res = await apiRequest("/trips", {
    method: "POST",
    idempotent: true,
    body: JSON.stringify(tripData),
    fallbackToast: "Failed to create trip. Please try again.",
  });
  return res?.data?.trip || res?.data;
}

/**
 * Updates an existing trip owned by the authenticated host.
 * Route: PUT /api/v1/trips/:id
 *
 * @async
 * @function updateTrip
 * @param {string} id
 * @param {Object} tripData
 * @returns {Promise<Object>}
 */
async function updateTrip(id, tripData) {
  const res = await apiRequest(`/trips/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(tripData),
    fallbackToast: "Failed to update trip. Please try again.",
  });
  return res?.data?.trip || res?.data;
}

/**
 * Deletes a trip owned by the authenticated host.
 * Route: DELETE /api/v1/trips/:id
 *
 * @async
 * @function deleteTrip
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function deleteTrip(id) {
  return apiRequest(`/trips/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallbackToast: "Failed to delete trip. Please try again.",
  });
}

/**
 * Joins a trip squad.
 * Route: POST /api/v1/trips/:id/join
 *
 * @async
 * @function joinTrip
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function joinTrip(id) {
  const res = await apiRequest(`/trips/${encodeURIComponent(id)}/join`, {
    method: "POST",
    idempotent: true,
    fallbackToast: "Failed to join trip squad. Please try again.",
  });
  return res?.data?.trip || res?.data;
}

/**
 * Leaves a trip squad.
 * Route: DELETE /api/v1/trips/:id/leave
 *
 * @async
 * @function leaveTrip
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function leaveTrip(id) {
  const res = await apiRequest(`/trips/${encodeURIComponent(id)}/leave`, {
    method: "DELETE",
    fallbackToast: "Failed to leave trip squad. Please try again.",
  });
  return res?.data?.trip || res?.data;
}

/* ========================================================================= */
/* 5. DISCOVER VERTICAL APIS                                                 */
/* ========================================================================= */

/**
 * Lists curated city spots across food, places, and fun.
 * Route: GET /api/v1/discover/places
 *
 * @async
 * @function getPlaces
 * @param {string} [category="all"]
 * @param {string} [city="all"]
 * @param {Object} [filters={}] - { search, priceLevel, tag, sortBy, page, limit }
 * @returns {Promise<Array>}
 */
async function getPlaces(category = "all", city = "all", filters = {}, requestOptions = {}) {
  const params = {
    category,
    city,
    limit: 50,
    ...filters,
  };
  const qs = buildQueryString(params);
  const res = await apiRequest(`/discover/places${qs}`, { method: "GET", ...requestOptions });
  const places = res?.data?.places || [];
  return Array.isArray(places) ? places.map(normalizePlace) : [];
}

/**
 * Fetches a single discover spot by ID.
 * Route: GET /api/v1/discover/places/:id
 * Returns null when the place is not found (404); rethrows network/server errors.
 *
 * @async
 * @function getPlaceById
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
async function getPlaceById(id) {
  if (!id) return null;
  try {
    const res = await apiRequest(`/discover/places/${encodeURIComponent(id)}`, {
      method: "GET",
      silent: true,
    });
    return res?.data?.place ? normalizePlace(res.data.place) : null;
  } catch (err) {
    if (err && err.status === 404) {
      return null;
    }
    notifyApiError(err?.message || "Failed to load spot details. Please try again.");
    throw err;
  }
}

/**
 * Casts, toggles, or switches an upvote/downvote on a Discover place.
 * Route: POST /api/v1/discover/places/:id/vote
 *
 * @async
 * @function votePlace
 * @param {string} id
 * @param {"up" | "down"} voteType
 * @param {"up" | "down" | null} [previousVote=null]
 * @returns {Promise<{place: Object|null, userVote: "up" | "down" | null}>}
 */
async function votePlace(id, voteType, previousVote = null) {
  const res = await apiRequest(`/discover/places/${encodeURIComponent(id)}/vote`, {
    method: "POST",
    body: JSON.stringify({ voteType, previousVote }),
    fallbackToast: "Failed to record your vote. Please try again.",
  });
  const place = res?.data?.place ? normalizePlace(res.data.place) : null;
  return {
    place,
    userVote: res?.data?.userVote ?? place?.userVote ?? null,
  };
}

/* ========================================================================= */
/* 6. MESSAGING, CHAT & COMMUNITIES APIS                                     */
/* ========================================================================= */

/**
 * Lists all chat threads for the authenticated user.
 * Route: GET /api/v1/chats
 *
 * @async
 * @function getChats
 * @param {Object} [filters={}] - { search, page, limit }
 * @returns {Promise<Array>}
 */
async function getChats(filters = {}) {
  if (USE_MOCK) return mockFetch(typeof CHATS !== "undefined" ? CHATS : []);

  const qs = buildQueryString(filters);
  const res = await apiRequest(`/chats${qs}`, { method: "GET" });
  return res?.data?.chats || [];
}

/**
 * Fetches a single chat thread with its paginated message history.
 * Route: GET /api/v1/chats/:id
 *
 * @async
 * @function getChatById
 * @param {string} id - Chat UUID
 * @param {Object} [query={}] - { page, limit }
 * @returns {Promise<Object|null>} Chat object enriched with `.messages` array
 */
async function getChatById(id, query = {}) {
  if (!id) return null;
  if (USE_MOCK) {
    return mockFetch((typeof CHATS !== "undefined" ? CHATS : []).find((c) => c.id === id) || null);
  }

  const qs = buildQueryString(query);
  const res = await apiRequest(`/chats/${encodeURIComponent(id)}${qs}`, { method: "GET" });
  const chat = res?.data?.chat || null;
  if (!chat) return null;
  return {
    ...chat,
    messages: res?.data?.messages || [],
    pagination: res?.pagination || null,
  };
}

/**
 * Searches registered users by name (excluding the current user).
 * Route: GET /api/v1/users/search?q=...
 *
 * @async
 * @function searchUsers
 * @param {string} [query=""] - Search substring for user name
 * @returns {Promise<Array<{id: string, name: string, avatar: string|null, role: string}>>}
 */
async function searchUsers(query = "") {
  const qs = buildQueryString({ q: query });
  const res = await apiRequest(`/users/search${qs}`, {
    method: "GET",
    fallbackToast: "Failed to search users. Please try again.",
  });
  return res?.data?.users || [];
}

/**
 * Creates (or retrieves an existing 1-on-1) chat thread.
 * Route: POST /api/v1/chats
 *
 * @async
 * @function createChat
 * @param {Object} payload - { participantId?: string, participantIds?: string[], name?: string, contextTag?: string, isGroup?: boolean }
 * @returns {Promise<Object>}
 */
async function createChat(payload) {
  const res = await apiRequest("/chats", {
    method: "POST",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to start conversation. Please try again.",
  });
  return res?.data?.chat || res?.data;
}

/**
 * Persists a chat message via REST fallback (real-time path uses Socket.io `send_message`).
 * Route: POST /api/v1/chats/:id/messages
 *
 * @async
 * @function sendChatMessage
 * @param {string} chatId
 * @param {Object} messageObj - { text, type? }
 * @returns {Promise<Object>}
 */
async function sendChatMessage(chatId, messageObj) {
  const normalizedType = (
    messageObj?.type || (messageObj?.gif ? "GIF" : "TEXT")
  ).toUpperCase();

  const res = await apiRequest(`/chats/${encodeURIComponent(chatId)}/messages`, {
    method: "POST",
    body: JSON.stringify({
      text: messageObj?.text || "",
      type: normalizedType,
    }),
    fallbackToast: "Failed to send message. Please try again.",
  });
  return res?.data?.message || res?.data;
}

/**
 * Deletes a chat thread.
 * Route: DELETE /api/v1/chats/:id
 *
 * @async
 * @function deleteChat
 * @param {string} chatId
 * @returns {Promise<Object>}
 */
async function deleteChat(chatId) {
  return apiRequest(`/chats/${encodeURIComponent(chatId)}`, {
    method: "DELETE",
    fallbackToast: "Failed to delete chat. Please try again.",
  });
}

/**
 * Lists communities with optional city/category/search filters.
 * Route: GET /api/v1/communities
 *
 * @async
 * @function getCommunities
 * @param {Object} [filters={}] - { search, city, category, sortBy, page, limit }
 * @returns {Promise<Array>}
 */
async function getCommunities(filters = {}) {
  if (USE_MOCK) return mockFetch(typeof COMMUNITIES !== "undefined" ? COMMUNITIES : []);

  const qs = buildQueryString(filters);
  const res = await apiRequest(`/communities${qs}`, { method: "GET" });
  return res?.data?.communities || [];
}

/**
 * Fetches a single community by UUID.
 * Route: GET /api/v1/communities/:id
 *
 * @async
 * @function getCommunityById
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
async function getCommunityById(id) {
  if (!id) return null;
  const res = await apiRequest(`/communities/${encodeURIComponent(id)}`, { method: "GET" });
  return res?.data?.community || null;
}

/**
 * Creates a new community.
 * Route: POST /api/v1/communities
 *
 * @async
 * @function createCommunity
 * @param {Object} data
 * @returns {Promise<Object>}
 */
async function createCommunity(data) {
  const res = await apiRequest("/communities", {
    method: "POST",
    body: JSON.stringify(data),
    fallbackToast: "Failed to create community. Please try again.",
  });
  return res?.data?.community || res?.data;
}

/**
 * Joins a community.
 * Route: POST /api/v1/communities/:id/join
 *
 * @async
 * @function joinCommunity
 * @param {string} communityId
 * @returns {Promise<Object>}
 */
async function joinCommunity(communityId) {
  const res = await apiRequest(`/communities/${encodeURIComponent(communityId)}/join`, {
    method: "POST",
    idempotent: true,
    fallbackToast: "Failed to join community. Please try again.",
  });
  return res?.data?.community || res?.data;
}

/**
 * Leaves a community.
 * Route: DELETE /api/v1/communities/:id/leave
 *
 * @async
 * @function leaveCommunity
 * @param {string} communityId
 * @returns {Promise<Object>}
 */
async function leaveCommunity(communityId) {
  const res = await apiRequest(`/communities/${encodeURIComponent(communityId)}/leave`, {
    method: "DELETE",
    fallbackToast: "Failed to leave community. Please try again.",
  });
  return res?.data?.community || res?.data;
}

/**
 * Toggles community membership by calling join or leave endpoint.
 *
 * @async
 * @function toggleCommunityJoin
 * @param {string} communityId
 * @param {boolean} [isCurrentlyJoined=false]
 * @returns {Promise<Object>}
 */
async function toggleCommunityJoin(communityId, isCurrentlyJoined = false) {
  return isCurrentlyJoined
    ? leaveCommunity(communityId)
    : joinCommunity(communityId);
}

/**
 * Creates a post inside a community feed.
 * Route: POST /api/v1/communities/:id/posts
 *
 * @async
 * @function createCommunityPost
 * @param {string} communityId
 * @param {Object} postObj
 * @returns {Promise<Object>}
 */
async function createCommunityPost(communityId, postObj) {
  const res = await apiRequest(`/communities/${encodeURIComponent(communityId)}/posts`, {
    method: "POST",
    idempotent: true,
    body: JSON.stringify(postObj),
    fallbackToast: "Failed to publish post. Please try again.",
  });
  return res?.data?.post || res?.data || res;
}

/**
 * Likes or unlikes a post inside a community feed.
 * Route: POST /api/v1/communities/:id/posts/:postId/like
 *
 * @async
 * @function toggleCommunityPostLike
 * @param {string} communityId
 * @param {string} postId
 * @param {"like"|"unlike"} [action="like"]
 * @returns {Promise<Object>}
 */
async function toggleCommunityPostLike(communityId, postId, action = "like") {
  const res = await apiRequest(
    `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}/like`,
    {
      method: "POST",
      body: JSON.stringify({ action }),
      silent: true,
    }
  );
  return res?.data?.post || res?.data;
}

/**
 * Updates the authenticated user's profile.
 * Route: PUT /api/v1/users/me
 *
 * @async
 * @function updateMyProfile
 * @param {Object} profileData
 * @returns {Promise<Object>}
 */
async function updateMyProfile(profileData) {
  const res = await apiRequest("/users/me", {
    method: "PUT",
    body: JSON.stringify(profileData),
    fallbackToast: "Failed to update profile. Please try again.",
  });
  return res?.data?.user || res?.data;
}

/* ========================================================================= */
/* 6B. MULTI-DEVICE SESSION MANAGEMENT APIS                                  */
/* ========================================================================= */

/**
 * Lists all active device sessions for the authenticated user.
 * Route: GET /api/v1/users/sessions
 *
 * @async
 * @function getActiveSessions
 * @returns {Promise<{sessions: Array, currentSessionId: string|null}>}
 */
async function getActiveSessions() {
  const res = await apiRequest("/users/sessions", {
    method: "GET",
    fallbackToast: "Failed to load active devices. Please try again.",
  });
  return {
    sessions: res?.data?.sessions || [],
    currentSessionId: res?.data?.currentSessionId || null,
  };
}

/**
 * Revokes a specific active device session by ID.
 * Route: DELETE /api/v1/users/sessions/:id
 *
 * @async
 * @function revokeSession
 * @param {string} id - Session UUID
 * @returns {Promise<Object>}
 */
async function revokeSession(id) {
  const res = await apiRequest(`/users/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallbackToast: "Failed to log out of device. Please try again.",
  });
  return res?.data || res;
}

/**
 * Revokes all active device sessions except the current one.
 * Route: DELETE /api/v1/users/sessions
 *
 * @async
 * @function revokeOtherSessions
 * @returns {Promise<Object>}
 */
async function revokeOtherSessions() {
  const res = await apiRequest("/users/sessions", {
    method: "DELETE",
    fallbackToast: "Failed to log out of other devices. Please try again.",
  });
  return res?.data || res;
}

/* ========================================================================= */
/* 7. CONNECTIONS APIS                                                       */
/* ========================================================================= */

/**
 * Lists the authenticated user's connections and pending requests.
 * Route: GET /api/v1/connections
 *
 * @async
 * @function getConnections
 * @param {Object} [filters={}] - { status, direction, page, limit }
 * @returns {Promise<Array>}
 */
async function getConnections(filters = {}) {
  const qs = buildQueryString(filters);
  const res = await apiRequest(`/connections${qs}`, { method: "GET" });
  return res?.data?.connections || [];
}

/**
 * Lists connections with full counts and pagination metadata.
 * Route: GET /api/v1/connections
 *
 * @async
 * @function getConnectionsWithMeta
 * @param {Object} [filters={}] - { status, direction, page, limit }
 * @returns {Promise<{connections: Array, counts: Object, pagination: Object|null}>}
 */
async function getConnectionsWithMeta(filters = {}) {
  const qs = buildQueryString(filters);
  const res = await apiRequest(`/connections${qs}`, { method: "GET", silent: true });
  return {
    connections: res?.data?.connections || [],
    counts: res?.data?.counts || {
      accepted: 0,
      pendingReceived: 0,
      pendingSent: 0,
      declined: 0,
      total: 0,
    },
    pagination: res?.pagination || null,
  };
}

/**
 * Sends a roommate/travel connection request.
 * Route: POST /api/v1/connections
 *
 * @async
 * @function sendConnectionRequest
 * @param {string} receiverId
 * @returns {Promise<Object>}
 */
async function sendConnectionRequest(receiverId) {
  const res = await apiRequest("/connections", {
    method: "POST",
    idempotent: true,
    body: JSON.stringify({ receiverId }),
    fallbackToast: "Failed to send connection request. Please try again.",
  });
  return res?.data?.connection || res?.data;
}

/**
 * Accepts or declines an incoming connection request.
 * Route: PATCH /api/v1/connections/:id
 *
 * @async
 * @function respondToConnection
 * @param {string} connectionId
 * @param {"ACCEPTED"|"DECLINED"} status
 * @returns {Promise<Object>}
 */
async function respondToConnection(connectionId, status) {
  const res = await apiRequest(`/connections/${encodeURIComponent(connectionId)}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
    fallbackToast: "Failed to update connection request. Please try again.",
  });
  return res?.data?.connection || res?.data;
}

/**
 * Removes or cancels a connection.
 * Route: DELETE /api/v1/connections/:id
 *
 * @async
 * @function deleteConnection
 * @param {string} connectionId
 * @returns {Promise<Object>}
 */
async function deleteConnection(connectionId) {
  return apiRequest(`/connections/${encodeURIComponent(connectionId)}`, {
    method: "DELETE",
    fallbackToast: "Failed to remove connection. Please try again.",
  });
}

/* ========================================================================= */
/* 10. PUBLIC PROFILES, BLOCKING, REPORTING & NOTIFICATIONS                  */
/* ========================================================================= */

async function getPublicUserProfile(userId) {
  const res = await apiRequest(`/users/${encodeURIComponent(userId)}`, {
    method: "GET",
    fallbackToast: "Unable to load user profile.",
  });
  return res?.data || null;
}

/**
 * Records a deduplicated daily profile visit for the authenticated viewer.
 * Route: POST /api/v1/users/:id/visit
 */
async function recordProfileVisit(userId) {
  if (!userId) return null;
  try {
    const res = await apiRequest(`/users/${encodeURIComponent(userId)}/visit`, {
      method: "POST",
      silent: true,
    });
    return res?.data || null;
  } catch {
    return null;
  }
}

/**
 * Lists profile views and recent non-private, non-blocked visitors for current user.
 * Route: GET /api/v1/users/me/visits
 */
async function getMyProfileVisits(filters = {}) {
  const qs = buildQueryString(filters);
  const res = await apiRequest(`/users/me/visits${qs}`, {
    method: "GET",
    silent: true,
  });
  return {
    totalVisits: res?.data?.totalVisits ?? 0,
    uniqueViewers: res?.data?.uniqueViewers ?? 0,
    hiddenPrivateViews: res?.data?.hiddenPrivateViews ?? 0,
    recentVisitors: res?.data?.recentVisitors || [],
    pagination: res?.pagination || null,
  };
}

async function blockUser(userId, reason = "") {
  return apiRequest(`/users/${encodeURIComponent(userId)}/block`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
    fallbackToast: "Failed to block user.",
  });
}

async function unblockUser(userId) {
  return apiRequest(`/users/${encodeURIComponent(userId)}/block`, {
    method: "DELETE",
    fallbackToast: "Failed to unblock user.",
  });
}

async function getBlockedUsers() {
  const res = await apiRequest("/users/blocked", {
    method: "GET",
    silent: true,
  });
  return res?.data?.blockedUsers || [];
}

async function submitReport(payload) {
  return apiRequest("/reports", {
    method: "POST",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to submit report. Please try again.",
  });
}

async function getNotifications(unreadOnly = false) {
  const qs = unreadOnly ? "?unreadOnly=true" : "";
  const res = await apiRequest(`/notifications${qs}`, {
    method: "GET",
    silent: true,
  });
  return res?.data || { notifications: [], unreadCount: 0 };
}

async function markNotificationRead(id) {
  return apiRequest(`/notifications/${encodeURIComponent(id)}/read`, {
    method: "PATCH",
    silent: true,
  });
}

async function markAllNotificationsRead() {
  return apiRequest("/notifications/read-all", {
    method: "PATCH",
    silent: true,
  });
}

async function getMyPGs() {
  const res = await apiRequest("/pgs/mine", {
    method: "GET",
    silent: true,
  });
  return res?.data?.pgs || [];
}

/* ========================================================================= */
/* 11. DISCOVER CITIES, COLLEGES & COMMUNITY POST CRUD                       */
/* ========================================================================= */

async function getDiscoverCities() {
  const res = await apiRequest("/discover/cities", {
    method: "GET",
    silent: true,
  });
  return res?.data || { cities: [], meta: {} };
}

async function getCityBySlug(slug) {
  const res = await apiRequest(`/discover/cities/${encodeURIComponent(slug)}`, {
    method: "GET",
    silent: true,
  });
  return res?.data || null;
}

async function updateCommunityPost(communityId, postId, payload) {
  const res = await apiRequest(
    `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      fallbackToast: "Failed to update post.",
    }
  );
  return res?.data?.post || res?.data;
}

async function deleteCommunityPost(communityId, postId) {
  return apiRequest(
    `/communities/${encodeURIComponent(communityId)}/posts/${encodeURIComponent(postId)}`,
    {
      method: "DELETE",
      fallbackToast: "Failed to delete post.",
    }
  );
}

/* ========================================================================= */
/* 12. ADMIN & MODERATION PANEL                                              */
/* ========================================================================= */

async function getAdminStats() {
  const res = await apiRequest("/admin/stats", { method: "GET", silent: true });
  return res?.data?.stats || null;
}

async function getAdminModerationQueue(status = "") {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await apiRequest(`/admin/moderation${qs}`, { method: "GET", silent: true });
  return res?.data || { pgs: [], trips: [], posts: [], reports: [], safetyEvents: [] };
}

async function moderatePG(pgId, payload) {
  return apiRequest(`/admin/pgs/${encodeURIComponent(pgId)}/moderate`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to moderate PG listing.",
  });
}

async function moderateTrip(tripId, payload) {
  return apiRequest(`/admin/trips/${encodeURIComponent(tripId)}/moderate`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to moderate trip.",
  });
}

async function moderatePost(postId, payload) {
  return apiRequest(`/admin/posts/${encodeURIComponent(postId)}/moderate`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to moderate post.",
  });
}

async function updateAdminReport(reportId, payload) {
  return apiRequest(`/admin/reports/${encodeURIComponent(reportId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to update report.",
  });
}

async function getAdminUsers(q = "") {
  const qs = q ? `?q=${encodeURIComponent(q)}` : "";
  const res = await apiRequest(`/admin/users${qs}`, { method: "GET", silent: true });
  return res?.data?.users || [];
}

/**
 * Global full-text + fuzzy trigram search across Users, PGs, Roommates, Trips & Communities.
 * Accepts an AbortSignal to cancel stale autocomplete requests.
 *
 * @async
 * @function globalSearchApi
 * @param {{ q: string, type?: string, page?: number, limit?: number }} params
 * @param {{ signal?: AbortSignal }} [options={}]
 * @returns {Promise<{ success: boolean, data: Object, pagination: Object }>}
 */
async function globalSearchApi(params = {}, options = {}) {
  const qs = buildQueryString({
    q: params.q,
    type: params.type || undefined,
    page: params.page || 1,
    limit: Math.min(20, Math.max(1, Number(params.limit) || 20)),
  });
  return apiRequest(`/search${qs}`, {
    method: "GET",
    silent: true,
    signal: options.signal,
  });
}
if (typeof window !== "undefined") {
  window.globalSearchApi = globalSearchApi;
}

async function updateAdminUserSafety(userId, payload) {
  return apiRequest(`/admin/users/${encodeURIComponent(userId)}/safety`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    fallbackToast: "Failed to update user safety status.",
  });
}

/* ========================================================================= */
/* 13. CLIENT-SIDE CHAT SAFETY PRE-FLIGHT DETECTOR                           */
/* ========================================================================= */

function detectClientChatSafetyViolations(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const violations = [];
  const phoneRe = /(?<!\d)(?:\+?91[\s.\-_]?|0)?[6-9](?:[\s.\-_]?\d){9}(?!\d)|(?<!\d)(?:\+?\d{1,3}[\s.\-_]?)?\(?\d{3}\)?[\s.\-_]?\d{3}[\s.\-_]?\d{4}(?!\d)/;
  const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|[a-zA-Z0-9._%+-]+\s*(?:\[|\(|\{)?\s*at\s*(?:\]|\)|\})?\s*[a-zA-Z0-9.-]+\s*(?:\[|\(|\{)?\s*dot\s*(?:\]|\)|\})?\s*(?:com|in|org|net)/i;
  const upiRe = /\b[a-zA-Z0-9._-]{2,64}@(?:upi|ybl|ibl|axl|apl|abfspay|airtel|axisbank|hdfcbank|icici|kotak|okaxis|okhdfcbank|okicici|oksbi|paytm|sbi|yesbank|fam|jio)\b/i;
  const textNoEmail = text.replace(new RegExp(emailRe.source, "gi"), " ");
  const linkRe = /(?:https?:\/\/|www\.)\S+|\b(?:wa\.me|t\.me|bit\.ly|tinyurl\.com|chat\.whatsapp\.com|instagram\.com)\b|\b[a-zA-Z0-9-]+\.(?:com|in|co\.in|org|net|io|me|ly|app)\b/i;

  if (phoneRe.test(text)) violations.push("phone number");
  if (emailRe.test(text)) violations.push("email address");
  if (upiRe.test(text)) violations.push("UPI ID");
  if (linkRe.test(textNoEmail)) violations.push("external link");
  return violations;
}
