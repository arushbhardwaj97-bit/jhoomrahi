/**
 * JhoomRahi — Travel Vertical Controller
 *
 * Manages:
 * 1. Interactive Month Calendar with departure star (★) & ongoing dot (•) highlights
 * 2. Origin city and vibe filtering
 * 3. Live second-by-second countdown timer & Departure/Return schedule on detail.html
 * 4. Squad roster & "Join Trip" modal wired to real backend APIs (/api/v1/trips/:id/join)
 * 5. Trip browsing & Post Trip plan wizard with image upload & real backend UUID redirects
 */

const _nowTravel = new Date();

// Global State for Travel Vertical (100% API-backed, no localStorage)
const TravelState = {
  currentYear: _nowTravel.getFullYear(),
  currentMonth: _nowTravel.getMonth(), // 0-indexed
  selectedDate: null, // "YYYY-MM-DD"
  selectedCity: "all",
  selectedVibe: "all",
  trips: [],
  joinedTripIds: [],
  countdownInterval: null,
  activeDetailTrip: null,
  uploadedCoverBase64: null
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

const DEFAULT_TRIP_COVER = "https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?w=800";

function escapeTravelHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function travelNotify(msg, type = "info") {
  if (typeof showToast === "function") {
    showToast(msg, type);
  } else {
    alert(msg);
  }
}

function formatRupee(amount) {
  if (!amount && amount !== 0) return "₹0";
  return `₹${Number(amount).toLocaleString("en-IN")}`;
}

/**
 * Formats an HH:mm 24-hour string (or ISO date) into a readable 12-hour clock label (e.g. "7:00 AM").
 */
function formatClockTime(timeStr, fallbackIso) {
  let hours = null;
  let minutes = null;

  if (typeof timeStr === "string" && /^\d{1,2}:\d{2}/.test(timeStr.trim())) {
    const [h, m] = timeStr.trim().split(":").map((n) => parseInt(n, 10));
    if (!Number.isNaN(h) && !Number.isNaN(m)) {
      hours = h;
      minutes = m;
    }
  }

  if (hours === null && fallbackIso) {
    const d = new Date(fallbackIso);
    if (!Number.isNaN(d.getTime())) {
      hours = d.getHours();
      minutes = d.getMinutes();
    }
  }

  if (hours === null || minutes === null) return "07:00 AM";

  const period = hours >= 12 ? "PM" : "AM";
  const displayHour = hours % 12 === 0 ? 12 : hours % 12;
  return `${displayHour}:${String(minutes).padStart(2, "0")} ${period}`;
}

function formatDateShort(isoStr) {
  if (!isoStr) return "TBD";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function computeDurationLabel(startIso, endIso) {
  if (!startIso || !endIso) return "Weekend Trip";
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return "Weekend Trip";
  const diffDays = Math.max(1, Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1);
  if (diffDays === 1) return "1 Day Trip";
  return `${diffDays} Days / ${diffDays - 1} Night${diffDays - 1 === 1 ? "" : "s"}`;
}

function combineDateAndTime(dateStr, timeStr, defaultTime = "07:00") {
  if (!dateStr) return null;
  const cleanTime = (timeStr && /^\d{2}:\d{2}/.test(timeStr)) ? timeStr : defaultTime;
  const local = new Date(`${dateStr}T${cleanTime}:00`);
  if (Number.isNaN(local.getTime())) return `${dateStr}T${cleanTime}:00.000Z`;
  return local.toISOString();
}

function resolveDepartureTimestamp(trip) {
  if (!trip || !trip.startDate) return Date.now();
  const datePart = String(trip.startDate).split("T")[0];
  if (trip.startTime && /^\d{1,2}:\d{2}/.test(trip.startTime.trim())) {
    const parts = trip.startTime.trim().split(":");
    const hh = parts[0].padStart(2, "0");
    const mm = parts[1].padStart(2, "0");
    const combined = new Date(`${datePart}T${hh}:${mm}:00`);
    if (!Number.isNaN(combined.getTime())) return combined.getTime();
  }
  const d = new Date(trip.startDate);
  return Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
}

/**
 * Normalizes a Trip object returned by the backend API for consistent UI rendering.
 */
function normalizeTrip(raw) {
  if (!raw) return null;
  const hostObj = raw.host || {};
  const hostName = hostObj.name || "Squad Host";
  const hostFallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(hostName)}&background=6366f1&color=fff`;

  const participants = Array.isArray(raw.participants)
    ? raw.participants
    : (raw.squad || (hostObj.id ? [hostObj] : []));

  const squad = participants.map((p) => {
    const pName = p.name || "Traveler";
    return {
      id: p.id || "",
      name: pName,
      role: p.id && hostObj.id && p.id === hostObj.id
        ? "Squad Host"
        : (typeof formatRoleLabel === "function" ? formatRoleLabel(p.role) : (p.role || "Traveler")),
      city: p.city || raw.originCity || "India",
      avatar: p.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(pName)}&background=6366f1&color=fff`
    };
  });

  const totalSlots = Number(raw.totalSlots || raw.slots?.total || 6);
  const bookedSlots = raw._count?.participants ?? (squad.length || raw.slots?.booked || 1);
  const remainingSlots = Math.max(0, totalSlots - bookedSlots);

  const vibe = raw.vibe || "Roadtrip & Adventure";
  const vibeLower = vibe.toLowerCase();
  const vibeCategory = raw.vibeCategory || (
    vibeLower.includes("beach") || vibeLower.includes("coastal")
      ? "beach"
      : (vibeLower.includes("trek") ? "trek" : (vibeLower.includes("culture") ? "culture" : "roadtrip"))
  );

  const startDateShort = formatDateShort(raw.startDate);
  const endDateShort = formatDateShort(raw.endDate || raw.startDate);
  const dateDisplay = raw.dateDisplay || (
    startDateShort === endDateShort ? startDateShort : `${startDateShort} – ${endDateShort}`
  );

  const startTime = raw.startTime || null;
  const endTime = raw.endTime || null;
  const departureTimeDisplay = formatClockTime(startTime, raw.startDate);
  const returnTimeDisplay = formatClockTime(endTime, raw.endDate || raw.startDate);

  const currentUserId = window.__currentUser?.id || null;
  const isHost = Boolean(currentUserId && (raw.hostId === currentUserId || hostObj.id === currentUserId));
  const isParticipant = Boolean(
    currentUserId && participants.some((p) => p.id === currentUserId)
  ) || TravelState.joinedTripIds.includes(raw.id);

  const budget = Number(raw.budget || 0);

  return {
    ...raw,
    originCity: raw.originCity || "India",
    vibe,
    vibeCategory,
    difficulty: raw.difficulty || "Moderate",
    transportMode: raw.transportMode || "Shared Carpool / SUV",
    description: raw.description || `Join ${hostName} for an authentic shared-budget trip to ${raw.destination}. Split transport, stays, and food transparently.`,
    startTime,
    endTime,
    departureTimeDisplay,
    returnTimeDisplay,
    departureDateShort: startDateShort,
    returnDateShort: endDateShort,
    dateDisplay,
    duration: raw.duration || computeDurationLabel(raw.startDate, raw.endDate),
    budget,
    budgetDisplay: raw.budgetDisplay || `${formatRupee(budget)}`,
    coverImage: raw.coverImage || DEFAULT_TRIP_COVER,
    host: {
      id: hostObj.id || raw.hostId,
      name: hostName,
      avatar: hostObj.avatar || hostFallbackAvatar,
      bio: hostObj.bio || "Verified JhoomRahi Squad Host",
      isVerified: Boolean(hostObj.isVerified)
    },
    squad,
    slots: {
      total: totalSlots,
      booked: bookedSlots,
      remaining: remainingSlots
    },
    isHost,
    isJoined: isParticipant,
    itinerary: Array.isArray(raw.itinerary) && raw.itinerary.length > 0
      ? raw.itinerary
      : [
          {
            day: 1,
            title: `Departure from ${raw.originCity || "Origin"} (${departureTimeDisplay})`,
            desc: raw.description || `Meet the squad at ${raw.originCity || "pickup point"} and head towards ${raw.destination}.`
          },
          {
            day: "Return",
            title: `Return Arrival (${endDateShort}, ~${returnTimeDisplay})`,
            desc: `Wrap up ${raw.destination} exploration and arrive back by ${returnTimeDisplay}.`
          }
        ],
    inclusions: Array.isArray(raw.inclusions) && raw.inclusions.length > 0
      ? raw.inclusions
      : ["Shared transport & fuel split", "Group stay coordination", "Zero agency markup"],
    exclusions: Array.isArray(raw.exclusions) && raw.exclusions.length > 0
      ? raw.exclusions
      : ["Personal cafe/shopping expenses", "Optional adventure gear rentals"]
  };
}

function renderTripErrorCard(message, retryFnName) {
  return `
    <div class="col-span-full py-12 text-center card p-8 border border-rose-200 dark:border-rose-900/50">
      <div class="w-12 h-12 mx-auto rounded-2xl bg-rose-50 dark:bg-rose-950/60 text-rose-500 flex items-center justify-center mb-3">
        <i data-lucide="alert-triangle" class="w-6 h-6"></i>
      </div>
      <h3 class="font-heading font-bold text-base text-slate-900 dark:text-white">${escapeTravelHtml(message)}</h3>
      <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">Please check that the backend server is running and try again.</p>
      <button type="button" onclick="${retryFnName}()" class="btn btn-primary text-xs py-2 px-4 rounded-xl inline-flex items-center gap-1.5">
        <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
        <span>Try Again</span>
      </button>
    </div>
  `;
}

// =========================================================================
// 1. CALENDAR SYSTEM (travel/calendar.html)
// =========================================================================

async function initTravelCalendar() {
  const container = document.getElementById("calendar-days-grid");
  const feedContainer = document.getElementById("calendar-trips-feed");
  if (!container) return;

  if (feedContainer) {
    renderTripSkeletons(feedContainer, 3);
  }

  try {
    if (typeof fetchCurrentAuthUser === "function") {
      await fetchCurrentAuthUser();
    }
    const rawTrips = await getTrips({ limit: 50 });
    TravelState.trips = (Array.isArray(rawTrips) ? rawTrips : []).map(normalizeTrip).filter(Boolean);
    setupCalendarFilterListeners();
    renderCalendar();
    renderFeedTrips();
  } catch (err) {
    console.error("Failed to load trips for calendar", err);
    renderCalendar();
    if (feedContainer) {
      feedContainer.innerHTML = renderTripErrorCard("Failed to load trips. Please try again.", "initTravelCalendar");
      if (typeof lucide !== "undefined") lucide.createIcons();
    }
    const feedCount = document.getElementById("feed-trips-count");
    if (feedCount) feedCount.textContent = "Unable to load trips";
  }
}

function setupCalendarFilterListeners() {
  document.querySelectorAll("[data-travel-city]").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("[data-travel-city]").forEach((c) => {
        c.classList.remove("bg-indigo-600", "text-white", "shadow-sm");
        c.classList.add("text-slate-600", "dark:text-slate-400", "hover:text-indigo-600");
      });
      chip.classList.remove("text-slate-600", "dark:text-slate-400", "hover:text-indigo-600");
      chip.classList.add("bg-indigo-600", "text-white", "shadow-sm");

      TravelState.selectedCity = chip.getAttribute("data-travel-city");
      renderCalendar();
      renderFeedTrips();
    });
  });

  document.querySelectorAll("[data-travel-vibe]").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("[data-travel-vibe]").forEach((c) => {
        c.classList.remove("bg-lime-400", "text-slate-950", "font-bold");
        c.classList.add("text-slate-600", "dark:text-slate-400");
      });
      chip.classList.remove("text-slate-600", "dark:text-slate-400");
      chip.classList.add("bg-lime-400", "text-slate-950", "font-bold");

      TravelState.selectedVibe = chip.getAttribute("data-travel-vibe");
      renderCalendar();
      renderFeedTrips();
    });
  });
}

function getActiveFilteredTrips() {
  return TravelState.trips.filter((t) => {
    if (TravelState.selectedCity !== "all") {
      if ((t.originCity || "").toLowerCase() !== TravelState.selectedCity.toLowerCase()) {
        return false;
      }
    }
    if (TravelState.selectedVibe !== "all") {
      const vibeStr = (t.vibe || "").toLowerCase();
      if (t.vibeCategory !== TravelState.selectedVibe && !vibeStr.includes(TravelState.selectedVibe.toLowerCase())) {
        return false;
      }
    }
    return true;
  });
}

function renderCalendar() {
  const grid = document.getElementById("calendar-days-grid");
  const monthTitle = document.getElementById("calendar-month-title");
  if (!grid) return;

  const year = TravelState.currentYear;
  const month = TravelState.currentMonth;

  if (monthTitle) {
    monthTitle.textContent = `${MONTH_NAMES[month]} ${year}`;
  }

  const firstDayIndex = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();

  const activeTrips = getActiveFilteredTrips();

  const departures = new Map();
  const ongoingDays = new Map();

  activeTrips.forEach((t) => {
    if (!t.startDate) return;
    const startStr = toLocalDateKey(t.startDate);
    if (!startStr) return;

    if (!departures.has(startStr)) departures.set(startStr, []);
    departures.get(startStr).push(t);

    const endStr = toLocalDateKey(t.endDate) || startStr;
    const [sy, sm, sd] = startStr.split("-").map(Number);
    const [ey, em, ed] = endStr.split("-").map(Number);
    const cur = new Date(sy, (sm || 1) - 1, sd || 1);
    const end = new Date(ey, (em || 1) - 1, ed || 1);
    cur.setDate(cur.getDate() + 1);

    while (cur <= end) {
      const dStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
      if (!ongoingDays.has(dStr)) ongoingDays.set(dStr, []);
      ongoingDays.get(dStr).push(t);
      cur.setDate(cur.getDate() + 1);
    }
  });

  let html = "";

  for (let i = firstDayIndex - 1; i >= 0; i--) {
    const prevDay = prevMonthDays - i;
    html += `
      <div class="h-14 sm:h-16 p-1 text-slate-300 dark:text-slate-700 flex flex-col justify-start items-center rounded-xl pointer-events-none opacity-40">
        <span class="text-xs">${prevDay}</span>
      </div>
    `;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const monthStr = String(month + 1).padStart(2, "0");
    const dayStr = String(day).padStart(2, "0");
    const dateStr = `${year}-${monthStr}-${dayStr}`;

    const isDeparture = departures.has(dateStr);
    const isOngoing = ongoingDays.has(dateStr);
    const isSelected = TravelState.selectedDate === dateStr;

    const tripsOnThisDay = departures.get(dateStr) || ongoingDays.get(dateStr) || [];
    const tripCount = tripsOnThisDay.length;

    let dayClasses = "cursor-pointer rounded-2xl flex flex-col items-center justify-between p-1.5 transition-all duration-200 min-h-[3.75rem] border ";

    if (isSelected) {
      dayClasses += "border-indigo-600 bg-indigo-50/90 dark:bg-indigo-950/70 ring-2 ring-indigo-500/30 ";
    } else if (isDeparture) {
      dayClasses += "border-indigo-400/60 dark:border-indigo-500/50 bg-indigo-50/50 dark:bg-indigo-950/30 hover:border-indigo-500 ";
    } else if (isOngoing) {
      dayClasses += "border-lime-400/40 dark:border-lime-500/30 bg-lime-50/40 dark:bg-lime-950/20 hover:border-lime-500 ";
    } else {
      dayClasses += "border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/60 ";
    }

    let indicatorHtml = "";
    if (isDeparture) {
      indicatorHtml = `
        <span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-indigo-600 text-white shadow-xs">
          <span>★</span>
          <span class="hidden sm:inline">${tripCount} start</span>
        </span>
      `;
    } else if (isOngoing) {
      indicatorHtml = `
        <span class="flex items-center gap-1 text-[9px] font-semibold text-lime-700 dark:text-lime-400">
          <span class="w-2 h-2 rounded-full bg-lime-500 animate-pulse"></span>
          <span class="hidden sm:inline">${tripCount} squad</span>
        </span>
      `;
    }

    html += `
      <div onclick="selectCalendarDate('${dateStr}')" class="${dayClasses}">
        <div class="flex items-center justify-between w-full px-1">
          <span class="text-xs font-bold ${isDeparture ? "text-indigo-600 dark:text-indigo-400 font-heading text-sm" : "text-slate-800 dark:text-slate-200"}">${day}</span>
          ${isDeparture ? `<span class="w-1.5 h-1.5 rounded-full bg-indigo-600 sm:hidden"></span>` : ""}
        </div>
        <div class="mt-auto w-full flex items-center justify-center">
          ${indicatorHtml}
        </div>
      </div>
    `;
  }

  grid.innerHTML = html;
}

function selectCalendarDate(dateStr) {
  TravelState.selectedDate = TravelState.selectedDate === dateStr ? null : dateStr;
  renderCalendar();
  renderFeedTrips();
}

function prevMonth() {
  if (TravelState.currentMonth === 0) {
    TravelState.currentMonth = 11;
    TravelState.currentYear--;
  } else {
    TravelState.currentMonth--;
  }
  TravelState.selectedDate = null;
  renderCalendar();
  renderFeedTrips();
}

function nextMonth() {
  if (TravelState.currentMonth === 11) {
    TravelState.currentMonth = 0;
    TravelState.currentYear++;
  } else {
    TravelState.currentMonth++;
  }
  TravelState.selectedDate = null;
  renderCalendar();
  renderFeedTrips();
}

function toLocalDateKey(dateInput) {
  if (!dateInput) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateInput).trim())) {
    return String(dateInput).trim();
  }
  const parsed = new Date(dateInput);
  if (Number.isNaN(parsed.getTime())) {
    return String(dateInput).split("T")[0];
  }
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function jumpToToday() {
  const now = new Date();
  TravelState.currentYear = now.getFullYear();
  TravelState.currentMonth = now.getMonth();
  TravelState.selectedDate = toLocalDateKey(now);
  renderCalendar();
  renderFeedTrips();
}

function renderFeedTrips() {
  const container = document.getElementById("calendar-trips-feed");
  const feedHeader = document.getElementById("feed-date-header");
  const feedCount = document.getElementById("feed-trips-count");
  if (!container) return;

  const activeTrips = getActiveFilteredTrips();
  let displayed = activeTrips;

  if (TravelState.selectedDate) {
    const sel = TravelState.selectedDate;
    displayed = activeTrips.filter((t) => {
      const start = toLocalDateKey(t.startDate);
      const end = toLocalDateKey(t.endDate) || start;
      return sel >= start && sel <= end;
    });

    if (feedHeader) {
      const [sy, sm, sd] = sel.split("-").map(Number);
      const dateObj = new Date(sy, (sm || 1) - 1, sd || 1);
      feedHeader.textContent = `Trips active on ${dateObj.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" })}`;
    }
  } else {
    const curMonthPrefix = `${TravelState.currentYear}-${String(TravelState.currentMonth + 1).padStart(2, "0")}`;
    displayed = activeTrips.filter((t) => toLocalDateKey(t.startDate).startsWith(curMonthPrefix));

    if (displayed.length === 0) {
      displayed = activeTrips;
    }

    if (feedHeader) {
      feedHeader.textContent = `Squads for ${MONTH_NAMES[TravelState.currentMonth]} ${TravelState.currentYear}`;
    }
  }

  if (feedCount) {
    feedCount.textContent = `${displayed.length} squad${displayed.length === 1 ? "" : "s"} available`;
  }

  if (displayed.length === 0) {
    container.innerHTML = `
      <div class="card p-8 text-center text-slate-500 border border-slate-200 dark:border-slate-800">
        <i data-lucide="compass" class="w-10 h-10 mx-auto text-slate-400 mb-3"></i>
        <p class="font-heading font-semibold text-sm text-slate-900 dark:text-white">No squads found</p>
        <p class="text-xs text-slate-500 mt-1 mb-4">Be the first to plan a trip or reset your filters.</p>
        <div class="flex items-center justify-center gap-2 flex-wrap">
          ${TravelState.selectedDate ? `<button type="button" onclick="TravelState.selectedDate = null; renderCalendar(); renderFeedTrips();" class="btn btn-ghost text-xs py-2 px-4 rounded-xl">Show All Trips</button>` : ""}
          <a href="post.html" onclick="if(!requireLogin('plan_trip')) return false;" class="btn btn-primary text-xs py-2 px-4 rounded-xl">Plan a Trip</a>
        </div>
      </div>
    `;
    if (typeof lucide !== "undefined") lucide.createIcons();
    return;
  }

  let html = "";
  displayed.forEach((t) => {
    const isJoined = t.isJoined;
    const slotsLeft = t.slots.remaining;
    const squadAvatars = (t.squad || []).slice(0, 4).map((m) => `
      <img src="${escapeTravelHtml(m.avatar)}" alt="${escapeTravelHtml(m.name)}" title="${escapeTravelHtml(m.name)}" loading="lazy" class="w-7 h-7 rounded-full object-cover ring-2 ring-white dark:ring-slate-900 -ml-2 first:ml-0" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(m.name || "Traveler")}&background=6366f1&color=fff';" decoding="async">
    `).join("");

    const extraSquadCount = (t.squad && t.squad.length > 4) ? `+${t.squad.length - 4}` : "";

    html += `
      <div class="card p-5 border border-slate-200 dark:border-slate-800 hover:shadow-lg transition-all duration-300 flex flex-col justify-between group">
        <div>
          <div class="flex items-center justify-between gap-2 mb-3">
            <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-900/60">
              <i data-lucide="map-pin" class="w-3 h-3 text-indigo-500"></i>
              <span>From ${escapeTravelHtml(t.originCity)}</span>
            </span>

            <span class="inline-flex items-center gap-1 text-[11px] font-bold ${slotsLeft <= 2 ? "text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded-md" : "text-slate-500"}">
              <i data-lucide="zap" class="w-3 h-3 text-amber-500"></i>
              <span>${slotsLeft} slot${slotsLeft === 1 ? "" : "s"} left</span>
            </span>
          </div>

          <h3 class="font-heading font-bold text-base text-slate-900 dark:text-white group-hover:text-indigo-600 transition-colors line-clamp-1 mb-1">
            ${escapeTravelHtml(t.title)}
          </h3>

          <p class="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mb-3 flex-wrap">
            <i data-lucide="calendar" class="w-3.5 h-3.5 text-slate-400 flex-shrink-0"></i>
            <span>${escapeTravelHtml(t.dateDisplay)}</span>
            <span class="text-slate-300 dark:text-slate-700">•</span>
            <span>Departs ${escapeTravelHtml(t.departureTimeDisplay)}</span>
          </p>

          <div class="flex items-center justify-between gap-2 py-3 border-y border-slate-100 dark:border-slate-800/80 mb-3">
            <div class="flex items-center">
              <div class="flex items-center mr-2">${squadAvatars}</div>
              ${extraSquadCount ? `<span class="text-[10px] font-bold text-slate-500">${extraSquadCount}</span>` : ""}
              <span class="text-[11px] text-slate-500 font-medium ml-1">joined</span>
            </div>

            <div class="text-right">
              <span class="font-heading font-bold text-sm text-slate-900 dark:text-white">${escapeTravelHtml(t.budgetDisplay)}</span>
            </div>
          </div>
        </div>

        <div class="flex items-center justify-between pt-1">
          <a href="${t.host.id ? `../user.html?id=${encodeURIComponent(t.host.id)}` : '#'}" class="text-[11px] text-slate-500 hover:text-indigo-600 flex items-center gap-1.5 min-w-0">
            <img src="${escapeTravelHtml(t.host.avatar)}" alt="${escapeTravelHtml(t.host.name)}" loading="lazy" class="w-5 h-5 rounded-full object-cover shrink-0" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(t.host.name || "Host")}&background=6366f1&color=fff';" decoding="async">
            <span class="truncate max-w-[120px] font-medium">${escapeTravelHtml(t.host.name)}</span>
          </a>

          <a href="detail.html?id=${encodeURIComponent(t.id)}" class="btn ${isJoined ? "bg-emerald-500 text-white" : "btn-primary"} text-xs py-1.5 px-3 rounded-xl flex items-center gap-1 shadow-xs">
            <span>${isJoined ? "In Squad ✓" : "View Squad"}</span>
            <i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>
          </a>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  if (typeof lucide !== "undefined") lucide.createIcons();
}

// =========================================================================
// 2. BROWSE TRIPS (travel/browse.html)
// =========================================================================

async function initTravelBrowse() {
  const container = document.getElementById("travel-browse-grid");
  if (!container) return;

  renderTripSkeletons(container, 6);

  try {
    if (typeof fetchCurrentAuthUser === "function") {
      await fetchCurrentAuthUser();
    }
    const rawTrips = await getTrips({ limit: 50 });
    TravelState.trips = (Array.isArray(rawTrips) ? rawTrips : []).map(normalizeTrip).filter(Boolean);
    renderBrowseTripCards();
    setupBrowseTripFilterListeners();
  } catch (err) {
    console.error("Failed to load trips for browsing", err);
    container.innerHTML = renderTripErrorCard("Failed to load trips. Please try again.", "initTravelBrowse");
    const countEl = document.getElementById("travel-browse-count");
    if (countEl) countEl.textContent = "Unable to load trips";
    if (typeof lucide !== "undefined") lucide.createIcons();
  }
}

function renderTripSkeletons(container, count = 6) {
  let html = "";
  for (let i = 0; i < count; i++) {
    html += `
      <div class="card overflow-hidden animate-pulse flex flex-col">
        <div class="h-48 bg-slate-200 dark:bg-slate-800 w-full"></div>
        <div class="p-5 flex-1 flex flex-col gap-3">
          <div class="h-4 bg-slate-200 dark:bg-slate-800 rounded w-3/4"></div>
          <div class="h-3 bg-slate-200 dark:bg-slate-800 rounded w-1/2"></div>
          <div class="h-10 bg-slate-200 dark:bg-slate-800 rounded mt-auto"></div>
        </div>
      </div>
    `;
  }
  container.innerHTML = html;
}

function renderBrowseTripCards() {
  const container = document.getElementById("travel-browse-grid");
  const countEl = document.getElementById("travel-browse-count");
  if (!container) return;

  const cityVal = document.getElementById("travel-filter-city")?.value || "all";
  const vibeVal = document.querySelector("input[name='travel-vibe']:checked")?.value || "all";
  const maxBudgetVal = document.getElementById("travel-budget-slider")?.value || 500000;
  const searchVal = (document.getElementById("travel-search-input")?.value || "").toLowerCase().trim();

  const filtered = TravelState.trips.filter((t) => {
    if (cityVal !== "all" && (t.originCity || "").toLowerCase() !== cityVal.toLowerCase()) return false;
    if (vibeVal !== "all" && t.vibeCategory !== vibeVal && !(t.vibe || "").toLowerCase().includes(vibeVal.toLowerCase())) return false;
    if (Number(maxBudgetVal) < 25000 && t.budget > Number(maxBudgetVal)) return false;

    if (searchVal) {
      const hay = `${t.title} ${t.destination} ${t.originCity} ${t.vibe} ${t.description} ${t.host.name}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }
    return true;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} upcoming squad trip${filtered.length === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-span-full py-16 text-center card p-8">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 dark:bg-indigo-950 text-indigo-600 flex items-center justify-center mb-3">
          <i data-lucide="compass" class="w-7 h-7"></i>
        </div>
        <h3 class="font-heading font-bold text-lg text-slate-900 dark:text-white">No Upcoming Squads Found</h3>
        <p class="text-xs text-slate-500 max-w-sm mx-auto mt-1 mb-5">Try relaxing your filters or be the first to propose a weekend getaway.</p>
        <div class="flex items-center justify-center gap-2 flex-wrap">
          <button type="button" onclick="resetTravelFilters()" class="btn btn-ghost text-xs py-2 px-4 rounded-xl">Reset Filters</button>
          <a href="post.html" onclick="if(!requireLogin('plan_trip')) return false;" class="btn btn-primary text-xs py-2 px-4 rounded-xl">Plan a Trip</a>
        </div>
      </div>
    `;
    if (typeof lucide !== "undefined") lucide.createIcons();
    return;
  }

  let html = "";
  filtered.forEach((t) => {
    const isJoined = t.isJoined;
    const slotsLeft = t.slots.remaining;
    const squadAvatars = (t.squad || []).slice(0, 4).map((m) => `
      <img src="${escapeTravelHtml(m.avatar)}" alt="${escapeTravelHtml(m.name)}" title="${escapeTravelHtml(m.name)}" loading="lazy" class="w-6 h-6 rounded-full object-cover ring-2 ring-white dark:ring-slate-900 -ml-1.5 first:ml-0" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(m.name || "Traveler")}&background=6366f1&color=fff';" decoding="async">
    `).join("");

    html += `
      <div class="card overflow-hidden flex flex-col group border border-slate-200 dark:border-slate-800 hover:shadow-xl transition-all duration-300">
        <div class="relative h-48 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
          <img src="${escapeTravelHtml(t.coverImage)}" alt="${escapeTravelHtml(t.title)}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" onerror="this.onerror=null;this.src='${DEFAULT_TRIP_COVER}';" decoding="async">

          <div class="absolute top-3 left-3 flex flex-wrap gap-1.5">
            ${t.host.isVerified ? `<span class="badge verified text-[11px] shadow-sm"><i data-lucide="shield-check" class="w-3 h-3 mr-1"></i>Verified Host</span>` : ""}
            <span class="badge bg-slate-900/80 text-white backdrop-blur-sm text-[11px]">
              ${escapeTravelHtml(t.vibe)}
            </span>
          </div>

          <div class="absolute bottom-3 left-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3 py-1.5 rounded-xl shadow-md border border-slate-200/50">
            <span class="font-heading font-bold text-base text-slate-900 dark:text-white">${escapeTravelHtml(t.budgetDisplay)}</span>
            <span class="text-[10px] text-slate-500 font-medium">· Est. split</span>
          </div>
        </div>

        <div class="p-5 flex-1 flex flex-col justify-between">
          <div>
            <div class="flex items-center justify-between gap-2 mb-1.5 text-xs text-slate-500">
              <span class="font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1 truncate">
                <i data-lucide="map-pin" class="w-3 h-3 shrink-0"></i>
                <span class="truncate">From ${escapeTravelHtml(t.originCity)} → ${escapeTravelHtml(t.destination)}</span>
              </span>
              <span class="text-rose-600 dark:text-rose-400 font-bold shrink-0">${slotsLeft} slots left</span>
            </div>

            <h3 class="font-heading font-bold text-base text-slate-900 dark:text-white line-clamp-1 group-hover:text-indigo-600 transition-colors mb-1">
              ${escapeTravelHtml(t.title)}
            </h3>

            <p class="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mb-3 flex-wrap">
              <i data-lucide="calendar" class="w-3.5 h-3.5 text-slate-400 flex-shrink-0"></i>
              <span>${escapeTravelHtml(t.dateDisplay)}</span>
              <span>•</span>
              <span>Departs ${escapeTravelHtml(t.departureTimeDisplay)}</span>
            </p>

            <p class="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed mb-4">
              ${escapeTravelHtml(t.description)}
            </p>
          </div>

          <div class="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div class="flex items-center">
              <div class="flex items-center mr-1.5">${squadAvatars}</div>
              <span class="text-[11px] text-slate-500">squad</span>
            </div>

            <a href="detail.html?id=${encodeURIComponent(t.id)}" class="btn ${isJoined ? "bg-emerald-500 text-white" : "btn-primary"} text-xs py-2 px-4 rounded-xl flex items-center gap-1">
              <span>${isJoined ? "You’re In ✓" : "Join Squad"}</span>
              <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
            </a>
          </div>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  if (typeof lucide !== "undefined") lucide.createIcons();
}

function setupBrowseTripFilterListeners() {
  const citySelect = document.getElementById("travel-filter-city");
  if (citySelect) citySelect.addEventListener("change", renderBrowseTripCards);

  document.querySelectorAll("input[name='travel-vibe']").forEach((radio) => {
    radio.addEventListener("change", renderBrowseTripCards);
  });

  const budgetSlider = document.getElementById("travel-budget-slider");
  const budgetDisplay = document.getElementById("travel-budget-display");
  if (budgetSlider) {
    budgetSlider.addEventListener("input", (e) => {
      if (budgetDisplay) budgetDisplay.textContent = formatRupee(e.target.value);
      renderBrowseTripCards();
    });
  }

  const searchInput = document.getElementById("travel-search-input");
  if (searchInput) {
    searchInput.addEventListener("input", debounce(renderBrowseTripCards, 250));
  }
}

function resetTravelFilters() {
  const citySelect = document.getElementById("travel-filter-city");
  if (citySelect) citySelect.value = "all";

  const allVibe = document.getElementById("vibe-all");
  if (allVibe) allVibe.checked = true;

  const slider = document.getElementById("travel-budget-slider");
  const display = document.getElementById("travel-budget-display");
  if (slider) {
    slider.value = slider.max || 25000;
    if (display) display.textContent = formatRupee(slider.value);
  }

  const search = document.getElementById("travel-search-input");
  if (search) search.value = "";

  renderBrowseTripCards();
  travelNotify("Travel filters reset.", "info");
}

// =========================================================================
// 3. TRIP DETAIL & LIVE COUNTDOWN TIMER (travel/detail.html)
// =========================================================================

async function initTripDetail() {
  const container = document.getElementById("trip-detail-container");
  if (!container) return;

  const urlParams = new URLSearchParams(window.location.search);
  const tripId = urlParams.get("id");

  if (!tripId) {
    container.innerHTML = `
      <div class="py-20 text-center card p-10 max-w-xl mx-auto my-12">
        <h2 class="font-heading font-bold text-xl text-slate-900 dark:text-white">No Trip Selected</h2>
        <p class="text-sm text-slate-500 mt-2 mb-6">Choose an upcoming squad trip from the calendar or catalog.</p>
        <a href="browse.html" class="btn btn-primary text-sm py-2 px-5">Browse All Trips</a>
      </div>
    `;
    return;
  }

  try {
    if (typeof fetchCurrentAuthUser === "function") {
      await fetchCurrentAuthUser();
    }
    const rawTrip = await getTripById(tripId);
    if (!rawTrip) {
      container.innerHTML = `
        <div class="py-20 text-center card p-10 max-w-xl mx-auto my-12">
          <h2 class="font-heading font-bold text-xl text-slate-900 dark:text-white">Trip Not Found</h2>
          <p class="text-sm text-slate-500 mt-2 mb-6">This squad trip may have completed or been removed.</p>
          <a href="browse.html" class="btn btn-primary text-sm py-2 px-5">Browse All Trips</a>
        </div>
      `;
      return;
    }

    const trip = normalizeTrip(rawTrip);
    TravelState.activeDetailTrip = trip;
    renderTripDetailView(trip);
    startLiveCountdown(resolveDepartureTimestamp(trip));
  } catch (err) {
    console.error("Failed to load trip details", err);
    container.innerHTML = renderTripErrorCard("Failed to load trip details. Please try again.", "initTripDetail");
    if (typeof lucide !== "undefined") lucide.createIcons();
  }
}

function startLiveCountdown(targetTimestamp) {
  if (TravelState.countdownInterval) {
    clearInterval(TravelState.countdownInterval);
  }

  const targetTime = typeof targetTimestamp === "number"
    ? targetTimestamp
    : new Date(targetTimestamp).getTime();

  function update() {
    const now = Date.now();
    const diff = targetTime - now;

    const daysEl = document.getElementById("countdown-days");
    const hoursEl = document.getElementById("countdown-hours");
    const minsEl = document.getElementById("countdown-mins");
    const secsEl = document.getElementById("countdown-secs");

    if (!daysEl || !hoursEl || !minsEl || !secsEl) return;

    if (diff <= 0) {
      daysEl.textContent = "00";
      hoursEl.textContent = "00";
      minsEl.textContent = "00";
      secsEl.textContent = "00";
      const banner = document.getElementById("countdown-label");
      if (banner) banner.textContent = "Expedition in Progress / Departed";
      return;
    }

    const d = Math.floor(diff / (1000 * 60 * 60 * 24));
    const h = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const s = Math.floor((diff % (1000 * 60)) / 1000);

    daysEl.textContent = String(d).padStart(2, "0");
    hoursEl.textContent = String(h).padStart(2, "0");
    minsEl.textContent = String(m).padStart(2, "0");
    secsEl.textContent = String(s).padStart(2, "0");
  }

  update();
  TravelState.countdownInterval = setInterval(update, 1000);
}

function renderTripDetailView(t) {
  const container = document.getElementById("trip-detail-container");
  if (!container) return;

  const isJoined = t.isJoined;
  const isHost = t.isHost;
  const slotsRemaining = t.slots.remaining;
  const totalSlots = t.slots.total;
  const bookedSlots = t.slots.booked;

  const breakdown = t.budgetBreakdown || {
    transport: Math.round(t.budget * 0.45),
    stay: Math.round(t.budget * 0.35),
    food: Math.round(t.budget * 0.20)
  };

  const itineraryHtml = (t.itinerary || []).map((step, idx) => `
    <div class="relative pl-8 pb-6 last:pb-0 border-l-2 border-indigo-200 dark:border-indigo-900/60 ml-3">
      <div class="absolute -left-3 top-0 w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center text-xs font-bold ring-4 ring-white dark:ring-slate-900">
        ${escapeTravelHtml(step.day || idx + 1)}
      </div>
      <h4 class="font-heading font-bold text-sm text-slate-900 dark:text-white">${escapeTravelHtml(step.title)}</h4>
      <p class="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">${escapeTravelHtml(step.desc)}</p>
    </div>
  `).join("");

  const squadMembersHtml = (t.squad || []).map((m) => `
    <a href="${m.id ? `../user.html?id=${encodeURIComponent(m.id)}` : '#'}" class="flex items-center gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 hover:border-indigo-400 transition-colors">
      <img src="${escapeTravelHtml(m.avatar)}" alt="${escapeTravelHtml(m.name)}" loading="lazy" class="w-10 h-10 rounded-xl object-cover ring-2 ring-indigo-500/20" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(m.name || "Traveler")}&background=6366f1&color=fff';" decoding="async">
      <div class="min-w-0 flex-1">
        <h4 class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeTravelHtml(m.name)}</h4>
        <p class="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium truncate">${escapeTravelHtml(String(m.role || '').toUpperCase() === 'ADMIN' ? 'Member' : (m.role || 'Traveler'))}</p>
        <p class="text-[10px] text-slate-400 truncate">${escapeTravelHtml(m.city)}</p>
      </div>
    </a>
  `).join("");

  const inclusionsHtml = (t.inclusions || []).map((inc) => `
    <li class="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
      <i data-lucide="check" class="w-4 h-4 text-emerald-500 flex-shrink-0 mt-0.5"></i>
      <span>${escapeTravelHtml(inc)}</span>
    </li>
  `).join("");

  const exclusionsHtml = (t.exclusions || []).map((exc) => `
    <li class="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
      <i data-lucide="x" class="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5"></i>
      <span>${escapeTravelHtml(exc)}</span>
    </li>
  `).join("");

  let joinButtonHtml = `
    <button
      type="button"
      id="join-trip-action-btn"
      onclick="if(requireLogin('join_trip')) { openJoinTripModal('${t.id}'); }"
      ${slotsRemaining <= 0 ? "disabled" : ""}
      class="w-full btn btn-primary text-sm py-3.5 rounded-2xl font-bold flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed">
      <i data-lucide="users" class="w-4 h-4"></i>
      <span id="join-btn-text">${slotsRemaining <= 0 ? "Squad Full" : "Join This Squad"}</span>
    </button>
  `;

  if (isHost) {
    joinButtonHtml = `
      <div class="w-full py-3.5 px-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center justify-center gap-2">
        <i data-lucide="crown" class="w-4 h-4"></i>
        <span>You are hosting this trip</span>
      </div>
    `;
  } else if (isJoined) {
    joinButtonHtml = `
      <div class="space-y-2">
        <div class="w-full py-3 px-4 rounded-2xl bg-emerald-500 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-md">
          <i data-lucide="check-circle" class="w-4 h-4"></i>
          <span>You are in the Squad! ✓</span>
        </div>
        <button
          type="button"
          id="leave-trip-action-btn"
          onclick="handleLeaveTrip('${t.id}')"
          class="w-full btn btn-ghost text-xs py-2 rounded-xl text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-900/50">
          Leave Squad
        </button>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="flex items-center gap-2 text-xs text-slate-500 mb-6 flex-wrap">
      <a href="../index.html" class="hover:text-indigo-600">Home</a>
      <span>/</span>
      <a href="browse.html" class="hover:text-indigo-600">Travel</a>
      <span>/</span>
      <span class="text-slate-800 dark:text-slate-200 font-semibold truncate">${escapeTravelHtml(t.title)}</span>
    </div>

    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2 mb-2">
          ${t.host.isVerified ? `<span class="badge verified text-xs"><i data-lucide="shield-check" class="w-3.5 h-3.5 mr-1"></i>Verified Squad Host</span>` : ""}
          <span class="badge bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-xs">
            ${escapeTravelHtml(t.vibe)}
          </span>
          <span class="badge bg-lime-400/20 text-lime-700 dark:text-lime-300 text-xs">
            ${escapeTravelHtml(t.destination)}
          </span>
        </div>

        <h1 class="font-heading font-bold text-2xl sm:text-3xl lg:text-4xl text-slate-900 dark:text-white leading-tight break-words">
          ${escapeTravelHtml(t.title)}
        </h1>

        <p class="text-sm text-slate-500 dark:text-slate-400 flex items-center gap-2 mt-1.5 flex-wrap">
          <i data-lucide="map-pin" class="w-4 h-4 text-indigo-500 flex-shrink-0"></i>
          <span>From ${escapeTravelHtml(t.originCity)} to ${escapeTravelHtml(t.destination)}</span>
          <span class="text-slate-300 dark:text-slate-700">•</span>
          <span>${escapeTravelHtml(t.dateDisplay)}</span>
        </p>
      </div>

      <div class="flex items-center gap-2 flex-shrink-0">
        <button
          type="button"
          onclick="shareTrip('${escapeTravelHtml(t.title)}')"
          class="btn btn-ghost text-xs py-2 px-3.5 rounded-xl flex items-center gap-1.5">
          <i data-lucide="share-2" class="w-4 h-4"></i>
          <span>Share</span>
        </button>
      </div>
    </div>

    <!-- DEPARTURE & RETURN SCHEDULE STRIP -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
      <div class="card p-4 sm:p-5 border border-indigo-200/70 dark:border-indigo-900/50 bg-indigo-50/50 dark:bg-indigo-950/30 flex items-center gap-4">
        <div class="w-11 h-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
          <i data-lucide="plane-takeoff" class="w-5 h-5"></i>
        </div>
        <div class="min-w-0">
          <p class="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Departure from ${escapeTravelHtml(t.originCity)}</p>
          <p class="font-heading font-bold text-base text-slate-900 dark:text-white truncate">
            ${escapeTravelHtml(t.departureDateShort)} · ${escapeTravelHtml(t.departureTimeDisplay)}
          </p>
        </div>
      </div>

      <div class="card p-4 sm:p-5 border border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/30 flex items-center gap-4">
        <div class="w-11 h-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
          <i data-lucide="clock" class="w-5 h-5"></i>
        </div>
        <div class="min-w-0">
          <p class="text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Expected Return</p>
          <p class="font-heading font-bold text-base text-slate-900 dark:text-white truncate">
            ${escapeTravelHtml(t.returnDateShort)} · ${escapeTravelHtml(t.returnTimeDisplay)}
          </p>
        </div>
      </div>
    </div>

    <!-- LIVE COUNTDOWN TIMER BANNER -->
    <div class="card p-5 sm:p-6 mb-8 bg-slate-900 text-white rounded-3xl relative overflow-hidden shadow-xl cta-banner" data-cta-banner>
      <div class="relative z-10 flex flex-col md:flex-row items-center justify-between gap-6">
        <div class="text-center md:text-left">
          <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 text-lime-400 text-xs font-semibold mb-2">
            <span class="w-2 h-2 rounded-full bg-lime-400 animate-ping"></span>
            <span id="countdown-label">Time Remaining Until Departure</span>
          </div>
          <h3 class="font-heading font-bold text-lg sm:text-xl text-white !text-white">
            Trip Leaves from ${escapeTravelHtml(t.originCity)} at ${escapeTravelHtml(t.departureTimeDisplay)}
          </h3>
          <p class="text-xs text-slate-300 mt-0.5">Expected return: ${escapeTravelHtml(t.returnDateShort)} by ${escapeTravelHtml(t.returnTimeDisplay)}</p>
        </div>

        <div class="grid grid-cols-4 gap-2 sm:gap-3 text-center">
          <div class="bg-white/10 backdrop-blur-md p-2.5 sm:p-3 rounded-2xl min-w-[60px] sm:min-w-[72px] border border-white/10">
            <span id="countdown-days" class="font-heading font-bold text-2xl sm:text-3xl text-white block">00</span>
            <span class="text-[10px] text-slate-300 uppercase tracking-wider font-semibold">Days</span>
          </div>
          <div class="bg-white/10 backdrop-blur-md p-2.5 sm:p-3 rounded-2xl min-w-[60px] sm:min-w-[72px] border border-white/10">
            <span id="countdown-hours" class="font-heading font-bold text-2xl sm:text-3xl text-white block">00</span>
            <span class="text-[10px] text-slate-300 uppercase tracking-wider font-semibold">Hours</span>
          </div>
          <div class="bg-white/10 backdrop-blur-md p-2.5 sm:p-3 rounded-2xl min-w-[60px] sm:min-w-[72px] border border-white/10">
            <span id="countdown-mins" class="font-heading font-bold text-2xl sm:text-3xl text-white block">00</span>
            <span class="text-[10px] text-slate-300 uppercase tracking-wider font-semibold">Mins</span>
          </div>
          <div class="bg-white/10 backdrop-blur-md p-2.5 sm:p-3 rounded-2xl min-w-[60px] sm:min-w-[72px] border border-white/10 ring-1 ring-lime-400/40">
            <span id="countdown-secs" class="font-heading font-bold text-2xl sm:text-3xl text-lime-400 block">00</span>
            <span class="text-[10px] text-slate-300 uppercase tracking-wider font-semibold">Secs</span>
          </div>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start mb-12">
      <div class="lg:col-span-7 space-y-8">
        <div class="card overflow-hidden rounded-3xl border border-slate-200 dark:border-slate-800">
          <div class="h-64 sm:h-96 w-full overflow-hidden">
            <img src="${escapeTravelHtml(t.coverImage)}" alt="${escapeTravelHtml(t.title)}" loading="lazy" class="w-full h-full object-cover" onerror="this.onerror=null;this.src='${DEFAULT_TRIP_COVER}';" decoding="async">
          </div>
        </div>

        <div class="card p-6 sm:p-7">
          <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white mb-3">About this Squad Trip</h2>
          <p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
            ${escapeTravelHtml(t.description)}
          </p>

          <div class="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-6 mt-6 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div>
              <span class="text-slate-400 block">Transport Mode</span>
              <span class="font-bold text-slate-900 dark:text-white text-xs mt-0.5 block">${escapeTravelHtml(t.transportMode)}</span>
            </div>
            <div>
              <span class="text-slate-400 block">Duration</span>
              <span class="font-bold text-slate-900 dark:text-white text-xs mt-0.5 block">${escapeTravelHtml(t.duration)}</span>
            </div>
            <div>
              <span class="text-slate-400 block">Departs At</span>
              <span class="font-bold text-indigo-600 dark:text-indigo-400 text-xs mt-0.5 block">${escapeTravelHtml(t.departureTimeDisplay)}</span>
            </div>
            <div>
              <span class="text-slate-400 block">Returns At</span>
              <span class="font-bold text-emerald-600 dark:text-emerald-400 text-xs mt-0.5 block">${escapeTravelHtml(t.returnTimeDisplay)}</span>
            </div>
          </div>
        </div>

        <div class="card p-6 sm:p-7">
          <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white mb-6 flex items-center justify-between">
            <span>Schedule & Itinerary</span>
            <span class="text-xs font-semibold text-indigo-600 dark:text-indigo-400">${escapeTravelHtml(t.duration)}</span>
          </h2>
          <div class="space-y-1">${itineraryHtml}</div>
        </div>

        <div class="card p-6 sm:p-7">
          <div class="flex items-center justify-between mb-4">
            <div>
              <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white">The Travel Squad</h2>
              <p class="text-xs text-slate-500 mt-0.5">${bookedSlots} of ${totalSlots} spots filled</p>
            </div>
            <span class="badge verified">${slotsRemaining} slots remaining</span>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6" id="detail-squad-grid">
            ${squadMembersHtml}
          </div>

          <div class="p-4 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/60 flex flex-wrap items-center justify-between gap-4">
            <a href="${t.host.id ? `../user.html?id=${encodeURIComponent(t.host.id)}` : '#'}" class="flex items-center gap-4 min-w-0 flex-1">
              <img src="${escapeTravelHtml(t.host.avatar)}" alt="${escapeTravelHtml(t.host.name)}" loading="lazy" class="w-12 h-12 rounded-xl object-cover ring-2 ring-indigo-500/20" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(t.host.name || "Host")}&background=6366f1&color=fff';" decoding="async">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-1.5">
                  <h4 class="text-xs font-bold text-slate-900 dark:text-white truncate hover:text-indigo-600">${escapeTravelHtml(t.host.name)} (Squad Host)</h4>
                  ${t.host.isVerified ? `<span class="badge verified text-[9px]">Verified</span>` : ""}
                </div>
                <p class="text-xs text-slate-500 mt-0.5 line-clamp-1">${escapeTravelHtml(t.host.bio)}</p>
              </div>
            </a>
            ${t.host.id ? `<a href="../user.html?id=${encodeURIComponent(t.host.id)}" class="btn btn-primary text-xs py-1.5 px-3 rounded-xl shrink-0">View Profile</a>` : ''}
          </div>
        </div>

        <div class="card p-6 sm:p-7">
          <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white mb-4">What's Included & Excluded</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <p class="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-3">Included in split:</p>
              <ul class="space-y-2.5">${inclusionsHtml}</ul>
            </div>
            <div>
              <p class="text-xs font-bold uppercase tracking-wider text-rose-500 mb-3">Not Included:</p>
              <ul class="space-y-2.5">${exclusionsHtml}</ul>
            </div>
          </div>
        </div>
      </div>

      <div class="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
        <div class="card p-6 sm:p-7 shadow-xl border-2 border-indigo-500/20">
          <div class="flex items-baseline justify-between mb-4">
            <div>
              <span class="font-heading font-bold text-3xl text-slate-900 dark:text-white">${escapeTravelHtml(t.budgetDisplay)}</span>
              <span class="text-xs text-slate-500 font-medium">/ person</span>
            </div>
            <span class="badge verified">Transparent Split</span>
          </div>

          <div class="space-y-1.5 mb-6">
            <div class="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
              <span>Squad Capacity</span>
              <span id="detail-slots-label" class="text-indigo-600 dark:text-indigo-400 font-bold">${slotsRemaining} slots remaining</span>
            </div>
            <div class="w-full bg-slate-100 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
              <div id="detail-slots-bar" class="bg-indigo-600 h-full rounded-full transition-all duration-500" style="width: ${Math.min(100, Math.round((bookedSlots / Math.max(1, totalSlots)) * 100))}%"></div>
            </div>
          </div>

          <div class="space-y-2.5 py-4 border-y border-slate-100 dark:border-slate-800 text-xs mb-6">
            <p class="font-bold text-slate-900 dark:text-white uppercase tracking-wider text-[10px] mb-2">Estimated Cost Breakdown per Person</p>
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Shared Transport & Fuel</span>
              <span class="font-semibold text-slate-900 dark:text-white">${formatRupee(breakdown.transport)}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Homestays / Camps</span>
              <span class="font-semibold text-slate-900 dark:text-white">${formatRupee(breakdown.stay)}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Breakfast & Dinners</span>
              <span class="font-semibold text-slate-900 dark:text-white">${formatRupee(breakdown.food)}</span>
            </div>
            <div class="flex justify-between text-emerald-600 dark:text-emerald-400 font-medium pt-1">
              <span>Platform Organizer Fee</span>
              <span>₹0 FREE</span>
            </div>
          </div>

          ${joinButtonHtml}

          <p class="text-center text-[11px] text-slate-400 mt-3">
            🔒 In-App Verification · Direct split with co-travelers
          </p>
        </div>
      </div>
    </div>
  `;

  if (typeof lucide !== "undefined") lucide.createIcons();
}

function shareTrip(title) {
  if (navigator.share) {
    navigator.share({
      title: `${title} — JhoomRahi Squad`,
      url: window.location.href
    }).catch(() => {});
  } else {
    navigator.clipboard?.writeText(window.location.href);
    travelNotify("Squad link copied to clipboard!", "success");
  }
}

// =========================================================================
// 4. JOIN / LEAVE TRIP SQUAD (REAL BACKEND API)
// =========================================================================

function openJoinTripModal(tripId) {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }
  const t = TravelState.activeDetailTrip;
  if (!t) return;

  if (t.isJoined) {
    travelNotify("You have already joined this trip squad!", "info");
    return;
  }

  const modal = document.getElementById("join-trip-modal");
  if (!modal) return;

  const titleEl = document.getElementById("join-modal-trip-title");
  const budgetEl = document.getElementById("join-modal-trip-budget");
  if (titleEl) titleEl.textContent = t.title;
  if (budgetEl) budgetEl.textContent = t.budgetDisplay || formatRupee(t.budget);

  const authUser = window.__currentUser;
  const nameInput = document.getElementById("join-traveler-name");
  const cityInput = document.getElementById("join-traveler-city");
  if (authUser) {
    if (nameInput && !nameInput.value) nameInput.value = authUser.name || "";
    if (cityInput && !cityInput.value) cityInput.value = authUser.city || t.originCity || "";
  }

  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.style.overflow = "hidden";
}

function closeJoinTripModal() {
  const modal = document.getElementById("join-trip-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.style.overflow = "";
}

async function submitJoinTrip(event) {
  if (event) event.preventDefault();
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  const t = TravelState.activeDetailTrip;
  if (!t) return;

  const submitBtn = event?.target?.querySelector('button[type="submit"]');
  const origHtml = submitBtn ? submitBtn.innerHTML : "";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="inline-block w-4 h-4 border-2 border-slate-900 border-t-transparent rounded-full animate-spin"></span><span>Joining...</span>`;
  }

  try {
    const updatedRaw = await joinTrip(t.id);
    if (!TravelState.joinedTripIds.includes(t.id)) {
      TravelState.joinedTripIds.push(t.id);
    }

    const updatedTrip = normalizeTrip(updatedRaw);
    TravelState.activeDetailTrip = updatedTrip;
    closeJoinTripModal();

    if (typeof confetti === "function") {
      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 },
        colors: ["#6366f1", "#a3e635", "#fb7185", "#f59e0b"]
      });
    }

    renderTripDetailView(updatedTrip);
    travelNotify("You're officially on the squad!", "success");
  } catch (err) {
    console.error("Failed to join trip:", err);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origHtml;
    }
  }
}

async function handleLeaveTrip(tripId) {
  if (typeof requireAuth === "function" && !requireAuth()) return;
  const btn = document.getElementById("leave-trip-action-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Leaving...";
  }
  try {
    const updatedRaw = await leaveTrip(tripId);
    TravelState.joinedTripIds = TravelState.joinedTripIds.filter((id) => id !== tripId);
    const updatedTrip = normalizeTrip(updatedRaw);
    TravelState.activeDetailTrip = updatedTrip;
    renderTripDetailView(updatedTrip);
    travelNotify("Left trip squad.", "info");
  } catch (err) {
    console.error("Failed to leave trip:", err);
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Leave Squad";
    }
  }
}

// =========================================================================
// 5. POST A TRIP (travel/post.html)
// =========================================================================

async function initPostTripPage() {
  const form = document.getElementById("post-trip-form");
  if (!form) return;

  setupPostTripLivePreview();
  setupTripImageUpload();

  // Pre-fill host name from authenticated user
  if (typeof fetchCurrentAuthUser === "function") {
    try {
      const user = await fetchCurrentAuthUser();
      const hostInput = document.getElementById("trip-post-host-name");
      if (user && hostInput && !hostInput.value) {
        hostInput.value = user.name || "";
      }
    } catch (e) {}
  }

  // Default start date to tomorrow if empty
  const startInput = document.getElementById("trip-post-start-date");
  if (startInput && !startInput.value) {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split("T")[0];
    startInput.value = tomorrow;
  }
}

function setupTripImageUpload() {
  const fileInput = document.getElementById("trip-post-image");
  const nameLabel = document.getElementById("trip-post-image-name");
  const clearBtn = document.getElementById("trip-post-image-clear");
  const previewImg = document.getElementById("preview-trip-image");

  if (!fileInput) return;

  fileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      if (nameLabel) nameLabel.textContent = "Processing image...";
      const base64 = await readImageFileAsBase64(file);
      TravelState.uploadedCoverBase64 = base64;
      if (nameLabel) nameLabel.textContent = file.name;
      if (clearBtn) clearBtn.classList.remove("hidden");
      if (previewImg) previewImg.src = base64;
    } catch (err) {
      travelNotify(err.message || "Could not load selected image.", "error");
      fileInput.value = "";
      TravelState.uploadedCoverBase64 = null;
      if (nameLabel) nameLabel.textContent = "PNG, JPG or WEBP up to 10MB";
      if (clearBtn) clearBtn.classList.add("hidden");
    }
  });
}

function clearTripImageUpload() {
  const fileInput = document.getElementById("trip-post-image");
  const nameLabel = document.getElementById("trip-post-image-name");
  const clearBtn = document.getElementById("trip-post-image-clear");
  const previewImg = document.getElementById("preview-trip-image");

  TravelState.uploadedCoverBase64 = null;
  if (fileInput) fileInput.value = "";
  if (nameLabel) nameLabel.textContent = "PNG, JPG or WEBP up to 10MB";
  if (clearBtn) clearBtn.classList.add("hidden");
  if (previewImg) previewImg.src = DEFAULT_TRIP_COVER;
}

function setupPostTripLivePreview() {
  const inputs = [
    "trip-post-title",
    "trip-post-dest",
    "trip-post-city",
    "trip-post-budget",
    "trip-post-vibe",
    "trip-post-start-time",
    "trip-post-end-time"
  ];
  inputs.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("input", updatePostTripLivePreview);
  });
}

function updatePostTripLivePreview() {
  const pTitle = document.getElementById("preview-trip-title");
  const pDest = document.getElementById("preview-trip-dest");
  const pBudget = document.getElementById("preview-trip-budget");
  const pCity = document.getElementById("preview-trip-city");
  const pTimes = document.getElementById("preview-trip-times");

  const title = document.getElementById("trip-post-title")?.value.trim() || "Spiti Winter Roadtrip";
  const dest = document.getElementById("trip-post-dest")?.value.trim() || "Spiti Valley, Himachal";
  const city = document.getElementById("trip-post-city")?.value || "New Delhi";
  const budget = document.getElementById("trip-post-budget")?.value || 14500;
  const startTime = document.getElementById("trip-post-start-time")?.value || "07:00";
  const endTime = document.getElementById("trip-post-end-time")?.value || "20:00";

  if (pTitle) pTitle.textContent = title;
  if (pDest) {
    const span = pDest.querySelector("span");
    if (span) span.textContent = dest;
    else pDest.textContent = dest;
  }
  if (pBudget) pBudget.textContent = `${formatRupee(budget)} / person`;
  if (pCity) pCity.textContent = `From ${city}`;
  if (pTimes) {
    const span = pTimes.querySelector("span");
    const label = `Departs ${formatClockTime(startTime)} · Returns ${formatClockTime(endTime)}`;
    if (span) span.textContent = label;
    else pTimes.textContent = label;
  }
}

async function publishTripPlan(e) {
  if (e) e.preventDefault();
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  const title = document.getElementById("trip-post-title")?.value.trim();
  const destination = document.getElementById("trip-post-dest")?.value.trim();
  const originCity = document.getElementById("trip-post-city")?.value || "New Delhi";
  const startDateRaw = document.getElementById("trip-post-start-date")?.value;
  const endDateRaw = document.getElementById("trip-post-end-date")?.value || startDateRaw;
  const startTime = document.getElementById("trip-post-start-time")?.value || "07:00";
  const endTime = document.getElementById("trip-post-end-time")?.value || "20:00";
  const budget = parseInt(document.getElementById("trip-post-budget")?.value || "0", 10);
  const vibe = document.getElementById("trip-post-vibe")?.value || "Roadtrip & Mountains";
  const transportMode = document.getElementById("trip-post-transport")?.value.trim();
  const totalSlots = parseInt(document.getElementById("trip-post-slots")?.value || "6", 10);
  const description = document.getElementById("trip-post-desc")?.value.trim();

  if (!title || title.length < 5) {
    travelNotify("Trip title must be at least 5 characters.", "warning");
    return;
  }
  if (!destination || destination.length < 2) {
    travelNotify("Please enter a valid destination.", "warning");
    return;
  }
  if (!startDateRaw) {
    travelNotify("Please select a departure date.", "warning");
    return;
  }
  if (!budget || budget <= 0) {
    travelNotify("Please enter a valid positive budget.", "warning");
    return;
  }

  const startDateIso = combineDateAndTime(startDateRaw, startTime, "07:00");
  const endDateIso = combineDateAndTime(endDateRaw, endTime, "20:00");

  if (new Date(endDateIso) < new Date(startDateIso)) {
    travelNotify("Return date & time must be on or after departure.", "warning");
    return;
  }

  const submitBtn = document.getElementById("trip-post-submit-btn");
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="inline-block w-4 h-4 border-2 border-slate-900 border-t-transparent rounded-full animate-spin"></span><span>Publishing...</span>`;
  }

  const payload = {
    title,
    destination,
    originCity,
    startDate: startDateIso,
    endDate: endDateIso,
    startTime,
    endTime,
    budget,
    vibe,
    totalSlots: Math.min(50, Math.max(2, totalSlots || 6))
  };

  if (transportMode) payload.transportMode = transportMode;
  if (description) payload.description = description;
  if (TravelState.uploadedCoverBase64) {
    payload.coverImage = TravelState.uploadedCoverBase64;
  }

  try {
    const createdTrip = await createTrip(payload);
    if (!createdTrip || !createdTrip.id) {
      throw new Error("Server did not return a valid trip ID.");
    }

    if (typeof confetti === "function") {
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.5 } });
    }

    const detailUrl = `detail.html?id=${encodeURIComponent(createdTrip.id)}`;
    const successModal = document.getElementById("trip-success-modal");
    if (successModal) {
      successModal.classList.remove("hidden");
      successModal.classList.add("flex");
      const viewBtn = document.getElementById("view-published-trip-btn");
      if (viewBtn) viewBtn.href = detailUrl;
    } else {
      travelNotify("Trip squad published successfully!", "success");
      setTimeout(() => {
        window.location.href = detailUrl;
      }, 900);
    }
  } catch (err) {
    console.error("Failed to publish trip:", err);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origBtnHtml;
    }
  }
}

function debounce(fn, wait = 200) {
  let timer;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

// =========================================================================
// 6. DOM READY ROUTING
// =========================================================================

document.addEventListener("DOMContentLoaded", () => {
  if (document.getElementById("calendar-days-grid")) {
    initTravelCalendar();
  } else if (document.getElementById("travel-browse-grid")) {
    initTravelBrowse();
  } else if (document.getElementById("trip-detail-container")) {
    initTripDetail();
  } else if (document.getElementById("post-trip-form")) {
    initPostTripPage();
  }
});
