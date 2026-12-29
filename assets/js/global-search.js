/**
 * JhoomRahi — Global Search Bar (Navbar + Mobile Overlay)
 * Debounced (300ms) + AbortController + grouped suggestions dropdown +
 * loading skeletons + empty state + keyboard nav (ArrowUp/ArrowDown/Enter/Escape) +
 * URL query param sync (?q=) + XSS-safe rendering.
 */
(function () {
  "use strict";

  const DEBOUNCE_MS = 300;
  const MIN_QUERY_LEN = 2;
  const MAX_QUERY_LEN = 100;

  const GROUP_META = [
    { key: "users", label: "Users", icon: "user" },
    { key: "pgs", label: "PGs & Flats", icon: "home" },
    { key: "roommates", label: "Roommates", icon: "users" },
    { key: "trips", label: "Trips", icon: "plane" },
    { key: "communities", label: "Communities", icon: "hash" },
  ];

  const TYPE_FILTERS = [
    { key: "all", label: "All" },
    { key: "users", label: "Users" },
    { key: "pgs", label: "PGs" },
    { key: "roommates", label: "Roommates" },
    { key: "trips", label: "Trips" },
    { key: "communities", label: "Communities" },
  ];

  const esc = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const getBasePrefix = () => {
    const path = (window.location.pathname || "").replace(/\\/g, "/");
    return /\/(?:stay|travel|discover)\//.test(path) ? "../" : "";
  };

  const resolveSafeHref = (rawUrl, entityType, id) => {
    const prefix = getBasePrefix();
    let candidate = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (!candidate) {
      const encodedId = encodeURIComponent(String(id || ""));
      switch (String(entityType || "").toLowerCase()) {
        case "user":
        case "roommate":
          candidate = `user.html?id=${encodedId}`;
          break;
        case "pg":
          candidate = `stay/detail.html?id=${encodedId}`;
          break;
        case "trip":
          candidate = `travel/detail.html?id=${encodedId}`;
          break;
        case "community":
          candidate = `community.html?id=${encodedId}`;
          break;
        default:
          candidate = "dashboard.html";
      }
    }
    // Block unsafe schemes strictly
    if (/^\s*(?:javascript|vbscript|data):/i.test(candidate)) {
      return `${prefix}dashboard.html`;
    }
    if (/^https?:\/\//i.test(candidate) || candidate.startsWith("/")) {
      return candidate;
    }
    return `${prefix}${candidate.replace(/^\.\//, "")}`;
  };

  const resolveSafeImage = (rawImg, fallbackName) => {
    if (typeof rawImg === "string") {
      const trimmed = rawImg.trim();
      if (/^(?:https?:\/\/|\/|data:image\/)/i.test(trimmed)) return trimmed;
    }
    const label = encodeURIComponent(String(fallbackName || "J").slice(0, 24));
    return `https://ui-avatars.com/api/?name=${label}&background=6366f1&color=fff&size=64`;
  };

  const sanitizeClientQuery = (raw) =>
    String(raw || "")
      .replace(/[\x00-\x1F\x7F]/g, " ")
      .replace(/--|\/\*|\*\//g, " ")
      .replace(/[%_\\;'"`(){}\[\]<>|&!:*^~$#@+=?/]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_QUERY_LEN);

  const syncUrlQueryParam = (query) => {
    try {
      const url = new URL(window.location.href);
      const clean = sanitizeClientQuery(query);
      if (clean.length >= MIN_QUERY_LEN) {
        url.searchParams.set("q", clean);
      } else {
        url.searchParams.delete("q");
      }
      const next = `${url.pathname}${url.search}${url.hash}`;
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (next !== current && window.history && typeof window.history.replaceState === "function") {
        window.history.replaceState(null, "", next);
      }
    } catch {
      // Ignore history restrictions in edge environments
    }
  };

  const readUrlQueryParam = () => {
    try {
      const params = new URLSearchParams(window.location.search || "");
      return sanitizeClientQuery(params.get("q") || "");
    } catch {
      return "";
    }
  };

  function renderSkeletonMarkup() {
    const row = `
      <div class="jr-gs-skeleton-row" aria-hidden="true">
        <div class="jr-gs-skeleton-avatar skeleton"></div>
        <div class="jr-gs-skeleton-lines">
          <div class="jr-gs-skeleton-line skeleton" style="width:62%;"></div>
          <div class="jr-gs-skeleton-line skeleton" style="width:42%;height:0.6rem;"></div>
        </div>
      </div>`;
    return `
      <div class="jr-gs-loading" role="status" aria-live="polite">
        <div class="jr-gs-group-label" style="opacity:0.6;">Searching JhoomRahi…</div>
        ${row}${row}${row}${row}
      </div>`;
  }

  function renderEmptyMarkup(query) {
    return `
      <div class="jr-gs-empty" role="status" aria-live="polite">
        <div class="jr-gs-empty-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        </div>
        <p class="jr-gs-empty-title">No matches — try similar keywords</p>
        <p class="jr-gs-empty-sub">We searched Users, PGs, Roommates, Trips & Communities for "${esc(query)}".</p>
      </div>`;
  }

  function renderErrorMarkup(message) {
    return `
      <div class="jr-gs-empty" role="alert">
        <p class="jr-gs-empty-title">Search temporarily unavailable</p>
        <p class="jr-gs-empty-sub">${esc(message || "Please try again in a moment.")}</p>
      </div>`;
  }

  function renderHintMarkup() {
    return `
      <div class="jr-gs-hint">
        <p class="jr-gs-hint-title">Search anything on JhoomRahi</p>
        <p class="jr-gs-hint-sub">Find students, PGs, roommates, weekend trips & campus communities — typos welcome.</p>
        <div class="jr-gs-hint-chips">
          <button type="button" class="jr-gs-chip" data-gs-preset="Koramangala">Koramangala</button>
          <button type="button" class="jr-gs-chip" data-gs-preset="Roommate">Roommate</button>
          <button type="button" class="jr-gs-chip" data-gs-preset="Manali">Manali</button>
          <button type="button" class="jr-gs-chip" data-gs-preset="Bengaluru">Bengaluru</button>
        </div>
      </div>`;
  }

  function createSearchInstance({ mode = "desktop", rootEl }) {
    const state = {
      query: "",
      type: "all",
      open: false,
      loading: false,
      error: "",
      payload: null,
      flatItems: [],
      activeIndex: -1,
      timer: null,
      controller: null,
    };

    const instanceId = `jr-gs-${mode}-${Math.random().toString(36).slice(2, 7)}`;
    const listboxId = `${instanceId}-listbox`;

    rootEl.innerHTML = `
      <div class="jr-gs-field">
        <span class="jr-gs-icon" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        </span>
        <input
          type="search"
          class="jr-gs-input"
          placeholder="Search PGs, users, trips…"
          autocomplete="off"
          spellcheck="false"
          maxlength="${MAX_QUERY_LEN}"
          role="combobox"
          aria-expanded="false"
          aria-autocomplete="list"
          aria-controls="${listboxId}"
          aria-label="Global search"
          data-gs-input
        />
        <button type="button" class="jr-gs-clear" data-gs-clear aria-label="Clear search" hidden>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
        <kbd class="jr-gs-kbd" aria-hidden="true">/</kbd>
      </div>
      <div class="jr-gs-dropdown" data-gs-dropdown hidden>
        <div class="jr-gs-filters" role="tablist" aria-label="Filter search results">
          ${TYPE_FILTERS.map(
            (f) =>
              `<button type="button" role="tab" class="jr-gs-filter-btn${f.key === "all" ? " is-active" : ""}" data-gs-type="${f.key}" aria-selected="${f.key === "all"}">${f.label}</button>`
          ).join("")}
        </div>
        <div class="jr-gs-body" id="${listboxId}" role="listbox" data-gs-body></div>
        <div class="jr-gs-footer" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    `;

    const inputEl = rootEl.querySelector("[data-gs-input]");
    const clearBtn = rootEl.querySelector("[data-gs-clear]");
    const dropdownEl = rootEl.querySelector("[data-gs-dropdown]");
    const bodyEl = rootEl.querySelector("[data-gs-body]");
    const filterBtns = Array.from(rootEl.querySelectorAll("[data-gs-type]"));

    const setOpen = (isOpen) => {
      state.open = Boolean(isOpen);
      dropdownEl.hidden = !state.open;
      inputEl.setAttribute("aria-expanded", String(state.open));
      rootEl.classList.toggle("is-open", state.open);
    };

    const updateClearButton = () => {
      const hasVal = inputEl.value.length > 0;
      clearBtn.hidden = !hasVal;
      const kbd = rootEl.querySelector(".jr-gs-kbd");
      if (kbd) kbd.hidden = hasVal;
    };

    const updateActiveHighlight = () => {
      const nodes = bodyEl.querySelectorAll("[data-gs-idx]");
      nodes.forEach((node) => {
        const idx = Number(node.getAttribute("data-gs-idx"));
        const isActive = idx === state.activeIndex;
        node.classList.toggle("is-active", isActive);
        node.setAttribute("aria-selected", String(isActive));
        if (isActive) {
          inputEl.setAttribute("aria-activedescendant", node.id);
          if (typeof node.scrollIntoView === "function") {
            node.scrollIntoView({ block: "nearest" });
          }
        }
      });
      if (state.activeIndex < 0) {
        inputEl.removeAttribute("aria-activedescendant");
      }
    };

    const render = () => {
      filterBtns.forEach((btn) => {
        const isActive = btn.getAttribute("data-gs-type") === state.type;
        btn.classList.toggle("is-active", isActive);
        btn.setAttribute("aria-selected", String(isActive));
      });

      const cleanQ = sanitizeClientQuery(state.query);
      if (cleanQ.length < MIN_QUERY_LEN) {
        state.flatItems = [];
        state.activeIndex = -1;
        bodyEl.innerHTML = renderHintMarkup();
        return;
      }

      if (state.loading) {
        state.flatItems = [];
        state.activeIndex = -1;
        bodyEl.innerHTML = renderSkeletonMarkup();
        return;
      }

      if (state.error) {
        state.flatItems = [];
        state.activeIndex = -1;
        bodyEl.innerHTML = renderErrorMarkup(state.error);
        return;
      }

      const suggestions = state.payload?.suggestions || {};
      const counts = state.payload?.counts || {};
      const visibleGroups = GROUP_META.filter((g) => state.type === "all" || state.type === g.key);

      const flat = [];
      let html = "";

      for (const group of visibleGroups) {
        const items = Array.isArray(suggestions[group.key]) ? suggestions[group.key] : [];
        if (items.length === 0) continue;
        const totalInGroup = Number(counts[group.key] || items.length);
        html += `<div class="jr-gs-group">`;
        html += `<div class="jr-gs-group-label"><span>${esc(group.label)}</span><span class="jr-gs-group-count">${totalInGroup}</span></div>`;
        for (const item of items) {
          const idx = flat.length;
          const href = resolveSafeHref(item.url, item.entityType, item.id);
          const img = resolveSafeImage(item.image, item.title);
          const fuzzyTag =
            item.matchTier === "fuzzy"
              ? `<span class="jr-gs-fuzzy-badge">Similar</span>`
              : "";
          const verifiedDot = item.isVerified
            ? `<span class="jr-gs-verified" title="Verified" aria-label="Verified">✓</span>`
            : "";
          flat.push({ ...item, href });
          html += `
            <a
              id="${instanceId}-opt-${idx}"
              href="${esc(href)}"
              role="option"
              aria-selected="false"
              class="jr-gs-item"
              data-gs-idx="${idx}"
            >
              <img src="${esc(img)}" alt="" class="jr-gs-avatar" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=J&background=6366f1&color=fff&size=64';" />
              <div class="jr-gs-item-body">
                <div class="jr-gs-item-top">
                  <span class="jr-gs-item-title">${esc(item.title)}</span>
                  ${verifiedDot}
                  ${fuzzyTag}
                </div>
                <div class="jr-gs-item-sub">${esc(item.subtitle || item.city || item.badge || "")}</div>
              </div>
              <span class="jr-gs-item-badge">${esc(item.badge || group.label)}</span>
            </a>`;
        }
        html += `</div>`;
      }

      state.flatItems = flat;
      state.activeIndex = flat.length > 0 ? 0 : -1;

      if (flat.length === 0) {
        bodyEl.innerHTML = renderEmptyMarkup(cleanQ);
      } else {
        bodyEl.innerHTML = html;
        updateActiveHighlight();
      }
    };

    const cancelInFlight = () => {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      if (state.controller) {
        state.controller.abort();
        state.controller = null;
      }
    };

    const runSearch = async (rawQuery, { immediate = false } = {}) => {
      state.query = rawQuery;
      const cleanQ = sanitizeClientQuery(rawQuery);
      syncUrlQueryParam(cleanQ);
      updateClearButton();
      cancelInFlight();

      if (cleanQ.length < MIN_QUERY_LEN) {
        state.loading = false;
        state.error = "";
        state.payload = null;
        render();
        return;
      }

      state.loading = true;
      state.error = "";
      setOpen(true);
      render();

      const execute = async () => {
        const controller =
          typeof AbortController === "function" ? new AbortController() : null;
        state.controller = controller;
        try {
          if (typeof window.globalSearchApi !== "function") {
            throw new Error("Search client is not ready yet.");
          }
          const res = await window.globalSearchApi(
            { q: cleanQ, type: state.type, page: 1, limit: 20 },
            { signal: controller ? controller.signal : undefined }
          );
          // Guard against late responses
          if (controller && controller.signal.aborted) return;
          state.payload = res?.data || { suggestions: {}, counts: {}, results: [] };
          state.loading = false;
          state.error = "";
          render();
        } catch (err) {
          if (err && (err.name === "AbortError" || err.isAborted)) return;
          state.loading = false;
          state.error = err?.message || "Unable to complete search.";
          render();
        } finally {
          if (state.controller === controller) {
            state.controller = null;
          }
        }
      };

      if (immediate) {
        execute();
      } else {
        state.timer = setTimeout(execute, DEBOUNCE_MS);
      }
    };

    // Input events
    inputEl.addEventListener("input", (e) => {
      runSearch(e.target.value, { immediate: false });
    });

    inputEl.addEventListener("focus", () => {
      setOpen(true);
      if (!state.payload && !state.loading) {
        const cleanQ = sanitizeClientQuery(inputEl.value);
        if (cleanQ.length >= MIN_QUERY_LEN) {
          runSearch(cleanQ, { immediate: true });
        } else {
          render();
        }
      }
    });

    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (!state.open) setOpen(true);
        if (state.flatItems.length > 0) {
          state.activeIndex = (state.activeIndex + 1) % state.flatItems.length;
          updateActiveHighlight();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (state.flatItems.length > 0) {
          state.activeIndex =
            state.activeIndex <= 0 ? state.flatItems.length - 1 : state.activeIndex - 1;
          updateActiveHighlight();
        }
      } else if (e.key === "Enter") {
        if (state.open && state.activeIndex >= 0 && state.flatItems[state.activeIndex]) {
          e.preventDefault();
          const selected = state.flatItems[state.activeIndex];
          window.location.href = selected.href;
        } else {
          e.preventDefault();
          runSearch(inputEl.value, { immediate: true });
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelInFlight();
        setOpen(false);
        inputEl.blur();
      }
    });

    clearBtn.addEventListener("click", () => {
      inputEl.value = "";
      state.query = "";
      state.payload = null;
      state.error = "";
      state.loading = false;
      cancelInFlight();
      syncUrlQueryParam("");
      updateClearButton();
      render();
      inputEl.focus();
    });

    filterBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextType = btn.getAttribute("data-gs-type") || "all";
        if (nextType === state.type) return;
        state.type = nextType;
        const cleanQ = sanitizeClientQuery(inputEl.value);
        if (cleanQ.length >= MIN_QUERY_LEN) {
          runSearch(cleanQ, { immediate: true });
        } else {
          render();
        }
      });
    });

    bodyEl.addEventListener("click", (e) => {
      const preset = e.target.closest("[data-gs-preset]");
      if (preset) {
        const val = preset.getAttribute("data-gs-preset") || "";
        inputEl.value = val;
        runSearch(val, { immediate: true });
        inputEl.focus();
      }
    });

    bodyEl.addEventListener("mousemove", (e) => {
      const opt = e.target.closest("[data-gs-idx]");
      if (!opt) return;
      const idx = Number(opt.getAttribute("data-gs-idx"));
      if (idx !== state.activeIndex && idx >= 0 && idx < state.flatItems.length) {
        state.activeIndex = idx;
        updateActiveHighlight();
      }
    });

    document.addEventListener("click", (e) => {
      if (state.open && !rootEl.contains(e.target)) {
        setOpen(false);
      }
    });

    return {
      inputEl,
      setOpen,
      runSearch,
      setValue(val, autoRun = false) {
        inputEl.value = val;
        state.query = val;
        updateClearButton();
        if (autoRun && sanitizeClientQuery(val).length >= MIN_QUERY_LEN) {
          runSearch(val, { immediate: true });
        }
      },
      focus() {
        inputEl.focus();
      },
    };
  }

  function initGlobalSearch() {
    if (typeof document === "undefined" || window.__jrGlobalSearchInitialized) return;
    window.__jrGlobalSearchInitialized = true;

    const initialQ = readUrlQueryParam();
    let desktopInstance = null;
    let mobileModal = null;
    let mobileInstance = null;

    // 1. Mount into desktop navbar (#navbar or first sticky non-mobile header)
    const desktopHeader =
      document.getElementById("navbar") ||
      Array.from(document.querySelectorAll("header")).find(
        (h) => !h.classList.contains("mobile-app-header")
      );

    if (desktopHeader) {
      const innerRow = desktopHeader.firstElementChild || desktopHeader;
      if (innerRow && !innerRow.querySelector("[data-jr-global-search]")) {
        const wrapper = document.createElement("div");
        wrapper.className = "jr-gs-wrap";
        wrapper.setAttribute("data-jr-global-search", "desktop");

        const navEl = innerRow.querySelector("nav");
        if (navEl && navEl.parentElement === innerRow) {
          innerRow.insertBefore(wrapper, navEl.nextSibling);
        } else if (innerRow.children.length >= 2) {
          innerRow.insertBefore(wrapper, innerRow.lastElementChild);
        } else {
          innerRow.appendChild(wrapper);
        }

        desktopInstance = createSearchInstance({ mode: "desktop", rootEl: wrapper });
        if (initialQ.length >= MIN_QUERY_LEN) {
          desktopInstance.setValue(initialQ, true);
        }
      }
    }

    // 2. Mount compact trigger icon inside mobile app header
    const mobileHeaders = document.querySelectorAll("header.mobile-app-header");
    if (mobileHeaders.length > 0) {
      const openMobileOverlay = () => {
        if (!mobileModal) {
          mobileModal = document.createElement("div");
          mobileModal.className = "jr-gs-mobile-overlay";
          mobileModal.hidden = true;
          mobileModal.innerHTML = `
            <div class="jr-gs-mobile-backdrop" data-gs-mobile-close></div>
            <div class="jr-gs-mobile-sheet" role="dialog" aria-modal="true" aria-label="Search JhoomRahi">
              <div class="jr-gs-mobile-top">
                <span class="font-heading font-bold text-sm">Global Search</span>
                <button type="button" class="jr-gs-mobile-close" data-gs-mobile-close aria-label="Close search">Close</button>
              </div>
              <div class="jr-gs-wrap jr-gs-wrap-mobile" data-jr-global-search="mobile"></div>
            </div>`;
          document.body.appendChild(mobileModal);
          const root = mobileModal.querySelector("[data-jr-global-search='mobile']");
          mobileInstance = createSearchInstance({ mode: "mobile", rootEl: root });
          mobileModal.querySelectorAll("[data-gs-mobile-close]").forEach((el) => {
            el.addEventListener("click", () => {
              mobileModal.hidden = true;
              document.body.classList.remove("overflow-hidden");
            });
          });
          document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && mobileModal && !mobileModal.hidden) {
              mobileModal.hidden = true;
              document.body.classList.remove("overflow-hidden");
            }
          });
        }
        mobileModal.hidden = false;
        document.body.classList.add("overflow-hidden");
        const curQ = readUrlQueryParam();
        if (mobileInstance) {
          if (curQ.length >= MIN_QUERY_LEN) {
            mobileInstance.setValue(curQ, true);
          } else {
            mobileInstance.setOpen(true);
          }
          setTimeout(() => mobileInstance.focus(), 40);
        }
      };

      mobileHeaders.forEach((hdr) => {
        if (hdr.querySelector("[data-gs-mobile-trigger]")) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0";
        btn.setAttribute("data-gs-mobile-trigger", "true");
        btn.setAttribute("aria-label", "Open global search");
        btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
        btn.addEventListener("click", openMobileOverlay);

        const rightGroup = hdr.lastElementChild;
        if (rightGroup && rightGroup.tagName === "DIV") {
          rightGroup.insertBefore(btn, rightGroup.firstChild);
        } else {
          hdr.appendChild(btn);
        }
      });
    }

    // 3. Global keyboard shortcut: '/' or Cmd/Ctrl+K focuses desktop search
    document.addEventListener("keydown", (e) => {
      if (!desktopInstance) return;
      const target = e.target;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        desktopInstance.focus();
      } else if (e.key === "/" && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        desktopInstance.focus();
      }
    });
  }

  window.initGlobalSearch = initGlobalSearch;
  window.JRGlobalSearchUtils = {
    sanitizeClientQuery,
    resolveSafeHref,
    MIN_QUERY_LEN,
    MAX_QUERY_LEN,
    DEBOUNCE_MS,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initGlobalSearch);
  } else {
    initGlobalSearch();
  }
})();
