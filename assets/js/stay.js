/**
 * JhoomRahi — Stay & Roommate Controller (Phase 2)
 * 
 * Manages:
 * 1. Roommate matching: 12-question quiz, dynamic 50/35/15 scoring, gender tabs, filters
 * 2. PG/Flat browsing: filter sidebar, search, map/list view toggle, skeleton loading
 * 3. PG details: dynamic rendering, photo gallery, rent breakdown calculator, inquiries
 * 4. Post listing: multi-step form with live preview, localStorage persistence, confetti
 */

// Global State for Stay Vertical (100% API-backed, no localStorage)
const StayState = {
  activeGenderTab: "all",
  roommates: [],
  pgs: [],
  savedPGs: [],
  quizAnswers: null,
  connections: [],
  currentQuizIndex: 0,
  activeDetailPG: null,
  uploadedPgImageBase64: null
};

const DEFAULT_PG_IMAGE = "https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?w=800";

function escapeStayHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizePG(raw) {
  if (!raw) return null;
  const ownerObj = raw.owner || raw.host || {};
  const ownerName = ownerObj.name || "Property Owner";
  const rent = Number(raw.rent || 0);
  const deposit = Number(raw.deposit || 0);
  const genderLower = String(raw.gender || "UNISEX").toLowerCase();
  const images = Array.isArray(raw.images) && raw.images.length > 0 ? raw.images : [DEFAULT_PG_IMAGE];

  return {
    ...raw,
    gender: genderLower,
    roomType: raw.roomType || raw.type || "PG / Co-Living",
    rent,
    deposit,
    displayRent: raw.displayRent || `${formatINR(rent)}/mo`,
    displayDeposit: raw.displayDeposit || `${formatINR(deposit)}`,
    amenities: Array.isArray(raw.amenities) ? raw.amenities : [],
    images,
    rating: raw.rating || 0,
    isVerified: Boolean(raw.isVerified),
    isDemoData: Boolean(raw.isDemoData),
    dataSource: raw.dataSource || (raw.isDemoData ? "curated_seed" : "user_submitted"),
    lastVerifiedAt: raw.lastVerifiedAt || null,
    latitude: typeof raw.latitude === "number" ? raw.latitude : null,
    longitude: typeof raw.longitude === "number" ? raw.longitude : null,
    distanceKm: typeof raw.distanceKm === "number" ? raw.distanceKm : null,
    ownerId: raw.ownerId || ownerObj.id || null,
    host: {
      id: ownerObj.id || raw.ownerId || null,
      name: ownerName,
      role: ownerObj.role ? (typeof formatRoleLabel === "function" ? formatRoleLabel(ownerObj.role) : ownerObj.role) : "Property Owner",
      badge: ownerObj.isVerified ? "Verified" : "Member",
      responseRate: "within an hour"
    },
    description: raw.description || raw.tagline || `Verified stay in ${raw.area || ""}, ${raw.city || ""}`
  };
}

function normalizeRoommate(raw) {
  if (!raw) return null;
  const userObj = raw.user || {};
  const name = raw.name || userObj.name || "Member";
  const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=6366f1&color=fff`;
  const seekingLower = String(raw.seekingGender || raw.gender || "UNISEX").toLowerCase();
  const genderNormalized = seekingLower === "unisex" ? "co-ed" : seekingLower;

  const traits = raw.traits || {
    sleep: raw.sleepHabit || "flexible",
    food: raw.foodHabit || "pure_veg",
    clean: raw.cleanliness || "daily_tidy",
    work: "wfh_hybrid",
    smoking: "non_smoker",
    pets: "neutral"
  };

  return {
    ...raw,
    userId: raw.userId || userObj.id || raw.id,
    name,
    age: raw.age || "",
    role: raw.role || (userObj.role && typeof formatRoleLabel === "function" ? formatRoleLabel(userObj.role) : (userObj.role || "Member")),
    city: raw.city || userObj.city || "India",
    avatar: raw.avatar || userObj.avatar || fallbackAvatar,
    gender: genderNormalized,
    seeking: genderNormalized,
    budget: Number(raw.budget || 12000),
    budgetDisplay: raw.budgetDisplay || `${formatINR(raw.budget || 12000)}/mo`,
    targetAreas: Array.isArray(raw.targetAreas) ? raw.targetAreas : [],
    bio: raw.bio || userObj.bio || "Looking for a compatible flatmate on JhoomRahi.",
    verificationBadge: userObj.isVerified ? "Verified" : (raw.verificationBadge || "Member"),
    traits
  };
}

function renderStayErrorCard(message, retryFnName) {
  return `
    <div class="col-span-full py-12 text-center card p-8 border border-rose-200 dark:border-rose-900/50">
      <div class="w-12 h-12 mx-auto rounded-2xl bg-rose-50 dark:bg-rose-950/60 text-rose-500 flex items-center justify-center mb-3">
        <i data-lucide="alert-triangle" class="w-6 h-6"></i>
      </div>
      <h3 class="font-heading font-bold text-base text-slate-900 dark:text-white">${escapeStayHtml(message)}</h3>
      <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">Please check your connection and try again.</p>
      <button type="button" onclick="${retryFnName}()" class="btn btn-primary text-xs py-2 px-4 rounded-xl inline-flex items-center gap-1.5">
        <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
        <span>Try Again</span>
      </button>
    </div>
  `;
}

/**
 * Compatibility Quiz 12-Question Bank
 */
const QUIZ_QUESTIONS = [
  {
    id: "sleep",
    category: "Sleep & Routine",
    weightCategory: "core", // 50%
    question: "What is your typical weekday sleep schedule?",
    desc: "Matching sleep rhythms prevents late-night friction.",
    options: [
      { value: "early_bird", label: "Early Bird", sub: "Asleep by 10-11 PM, early riser (6-7 AM)", icon: "sun" },
      { value: "flexible", label: "Moderate / Flexible", sub: "Sleep around 12 AM – 1 AM", icon: "clock" },
      { value: "night_owl", label: "Night Owl", sub: "Up till 2-4 AM coding, studying, or unwinding", icon: "moon" }
    ]
  },
  {
    id: "food",
    category: "Food & Kitchen",
    weightCategory: "core",
    question: "What is your food and kitchen preference?",
    desc: "Kitchen harmony is sacred in shared Indian apartments.",
    options: [
      { value: "pure_veg", label: "100% Pure Vegetarian", sub: "Prefer strictly veg cookware & fridge", icon: "leaf" },
      { value: "eggetarian", label: "Eggetarian / Flexible Veg", sub: "Eggs are fine, respectful of veg boundaries", icon: "egg" },
      { value: "non_veg", label: "Non-Veg Friendly", sub: "Comfortable cooking or ordering chicken/mutton/fish", icon: "utensils" }
    ]
  },
  {
    id: "clean",
    category: "Cleanliness & Chores",
    weightCategory: "core",
    question: "How do you handle household tidiness & dishes?",
    desc: "How clean do you expect shared counters and living spaces to be?",
    options: [
      { value: "daily_tidy", label: "Spick & Span Daily", sub: "Dishes washed right away, clean counters daily", icon: "sparkles" },
      { value: "weekly_reset", label: "Weekly Maid Reset", sub: "Maid does basics, deep reset together on weekends", icon: "calendar" },
      { value: "chill_messy", label: "Chill & Relaxed", sub: "Low stress, clean when needed without fuss", icon: "coffee" }
    ]
  },
  {
    id: "work",
    category: "Work & College Routine",
    weightCategory: "lifestyle", // 35%
    question: "What does your typical day look like?",
    desc: "Helps determine house occupancy and Wi-Fi demand during the day.",
    options: [
      { value: "remote_wfh", label: "100% WFH / Remote", sub: "Desk bound at home 9 to 6 with video calls", icon: "laptop" },
      { value: "office_daily", label: "Office / College Daily", sub: "Out of the house from morning till evening", icon: "briefcase" },
      { value: "wfh_hybrid", label: "Hybrid / Flexible", sub: "A mix of campus/office and work from home", icon: "shuffle" }
    ]
  },
  {
    id: "guests",
    category: "Guests & Visitors",
    weightCategory: "lifestyle",
    question: "How do you feel about visitors and friends coming over?",
    desc: "Establishes mutual comfort around home privacy.",
    options: [
      { value: "sanctuary_quiet", label: "Quiet Sanctuary", sub: "Prefer home to be a peaceful, guest-free retreat", icon: "shield" },
      { value: "weekend_notice", label: "Notice & Weekends", sub: "Friends welcome with advance notice in group chat", icon: "message-square" },
      { value: "open_house", label: "Open & Social", sub: "Friends dropping by for chai, dinners or jam sessions", icon: "users" }
    ]
  },
  {
    id: "smoking",
    category: "Smoking Habits",
    weightCategory: "lifestyle",
    question: "What is your comfort level with smoking?",
    desc: "Non-negotiable health and comfort preference.",
    options: [
      { value: "non_smoker", label: "Strictly Non-Smoking", sub: "100% smoke-free home and balconies", icon: "ban" },
      { value: "balcony_only", label: "Balcony / Terrace Only", sub: "Outdoor smoking only, never inside bedrooms", icon: "wind" },
      { value: "smoker", label: "Smoker Friendly", sub: "Open minded, zero judgment", icon: "flame" }
    ]
  },
  {
    id: "drinking",
    category: "Weekend Relaxation",
    weightCategory: "lifestyle",
    question: "What is your stance on alcohol at home?",
    desc: "Helps match weekend expectations.",
    options: [
      { value: "teetotaler", label: "Teetotaler / Alcohol-free", sub: "Prefer an alcohol-free apartment", icon: "heart-handshake" },
      { value: "occasional", label: "Occasional / Social", sub: "A casual beer/wine on weekends with dinner", icon: "glass-water" },
      { value: "social", label: "Weekend Party Friendly", sub: "Enjoy weekend drinks and hosting small dinners", icon: "party-popper" }
    ]
  },
  {
    id: "ac",
    category: "AC & Electricity Bills",
    weightCategory: "lifestyle",
    question: "How do you like running the Air Conditioner?",
    desc: "Prevents heated arguments during summer bill splits.",
    options: [
      { value: "chilled_24h", label: "Chilled 24/7 (20°C)", sub: "Need AC running day & night to focus and sleep", icon: "snowflake" },
      { value: "night_only", label: "Night Time Only", sub: "AC for sound sleep, fan during daylight hours", icon: "moon" },
      { value: "fan_preferred", label: "Fan Preferred / Eco", sub: "Conscious of electricity bills, AC only on peak hot days", icon: "zap" }
    ]
  },
  {
    id: "noise",
    category: "Noise & Sound",
    weightCategory: "lifestyle",
    question: "How do you listen to music or take work calls?",
    desc: "Respecting personal acoustic focus.",
    options: [
      { value: "headphones_always", label: "Headphones Always", sub: "Near silent flat, headphones for meetings and music", icon: "headphones" },
      { value: "daytime_speakers", label: "Daytime Speakers OK", sub: "Low volume music during day, silent after 10 PM", icon: "volume-2" },
      { value: "speakers_welcome", label: "Music Vibe Welcome", sub: "Love background music, guitar jams, and podcasts", icon: "music" }
    ]
  },
  {
    id: "pets",
    category: "Pets & Animals",
    weightCategory: "vibe", // 15%
    question: "What is your stance on pets living in the apartment?",
    desc: "Allergies and pet love compatibility.",
    options: [
      { value: "pet_lover", label: "Love Pets / Have One", sub: "Cats and dogs bring joy to the flat", icon: "heart" },
      { value: "neutral", label: "Pet Neutral", sub: "Fine with pets as long as they are trained & tidy", icon: "smile" },
      { value: "no_pets", label: "No Pets Please", sub: "Allergies or prefer an animal-free flat", icon: "slash" }
    ]
  },
  {
    id: "bathroom",
    category: "Bathroom Arrangement",
    weightCategory: "vibe",
    question: "What is your bathroom setup preference?",
    desc: "Privacy comfort vs monthly rental budget.",
    options: [
      { value: "attached_only", label: "Attached Private Only", sub: "Must have my own private bathroom inside the bedroom", icon: "lock" },
      { value: "shared_ok", label: "Sharing with 1 is fine", sub: "Happy to share with one hygienic flatmate to save rent", icon: "check-circle" },
      { value: "budget_first", label: "Budget First", sub: "Common washroom is totally fine if rent is affordable", icon: "tag" }
    ]
  },
  {
    id: "conflict",
    category: "Communication Style",
    weightCategory: "vibe",
    question: "How do you prefer solving house chores and bill splits?",
    desc: "Clean communication makes great lifelong friendships.",
    options: [
      { value: "direct_whatsapp", label: "Direct & Prompt", sub: "Quick chat ping, settled immediately", icon: "send" },
      { value: "weekly_chai", label: "Weekly Chai Chat", sub: "Discuss groceries & plans informally over Sunday chai", icon: "coffee" },
      { value: "easygoing", label: "Easygoing / Flow", sub: "Relaxed attitude, rough rotation without micro-managing", icon: "smile" }
    ]
  }
];

/**
 * Toast notification fallback
 */
function notify(msg, type = "info") {
  if (typeof showToast === "function") {
    showToast(msg, type);
  } else {
    alert(msg);
  }
}

/**
 * Currency Formatter for Indian Rupee
 */
function formatINR(val) {
  if (!val && val !== 0) return "₹0";
  return `₹${Number(val).toLocaleString("en-IN")}`;
}

// =========================================================================
// 1. ROOMMATE MATCHING SYSTEM
// =========================================================================

/**
 * Calculates a match score between a user's quiz answers and a candidate
 * Core traits: 50%
 * Lifestyle traits: 35%
 * Vibe & Pets: 15%
 */
function calculateCompatibility(userAnswers, candidateTraits) {
  if (!userAnswers || Object.keys(userAnswers).length === 0) {
    return null;
  }

  let coreScore = 0;
  let coreCount = 0;
  let lifestyleScore = 0;
  let lifestyleCount = 0;
  let vibeScore = 0;
  let vibeCount = 0;

  QUIZ_QUESTIONS.forEach(q => {
    const userVal = userAnswers[q.id];
    const candidateVal = candidateTraits[q.id];
    if (!userVal || !candidateVal) return;

    let points = 0;
    if (userVal === candidateVal) {
      points = 100;
    } else {
      // Partial compatibility logic for nuanced pairings
      if (q.id === "sleep" && (userVal === "flexible" || candidateVal === "flexible")) points = 75;
      else if (q.id === "food" && (userVal === "eggetarian" || candidateVal === "eggetarian")) points = 80;
      else if (q.id === "smoking" && (userVal === "balcony_only" || candidateVal === "balcony_only")) points = 70;
      else if (q.id === "drinking" && (userVal === "occasional" || candidateVal === "occasional")) points = 80;
      else if (q.id === "clean" && (userVal === "weekly_reset" || candidateVal === "weekly_reset")) points = 75;
      else if (q.id === "pets" && (userVal === "neutral" || candidateVal === "neutral")) points = 85;
      else points = 40;
    }

    if (q.weightCategory === "core") {
      coreScore += points;
      coreCount++;
    } else if (q.weightCategory === "lifestyle") {
      lifestyleScore += points;
      lifestyleCount++;
    } else {
      vibeScore += points;
      vibeCount++;
    }
  });

  const avgCore = coreCount ? (coreScore / coreCount) : 85;
  const avgLifestyle = lifestyleCount ? (lifestyleScore / lifestyleCount) : 85;
  const avgVibe = vibeCount ? (vibeScore / vibeCount) : 85;

  const finalScore = Math.round((avgCore * 0.50) + (avgLifestyle * 0.35) + (avgVibe * 0.15));

  return {
    finalScore: Math.min(99, Math.max(60, finalScore)),
    corePct: Math.round(avgCore),
    lifestylePct: Math.round(avgLifestyle),
    vibePct: Math.round(avgVibe)
  };
}

/**
 * Initializes Roommate Matching Page
 */
async function initRoommateMatchPage() {
  const container = document.getElementById("roommates-grid");
  if (!container) return;

  renderRoommateSkeletons(container, 6);

  try {
    let authUser = null;
    if (typeof fetchCurrentAuthUser === "function") {
      authUser = await fetchCurrentAuthUser();
    }

    const rawRoommates = await getRoommates("all");
    StayState.roommates = (Array.isArray(rawRoommates) ? rawRoommates : []).map(normalizeRoommate).filter(Boolean);

    if (authUser && typeof getConnections === "function") {
      try {
        const rows = await getConnections();
        StayState.connections = (Array.isArray(rows) ? rows : []).map((row) =>
          row.senderId === authUser.id ? row.receiverId : row.senderId
        );
      } catch (e) {
        StayState.connections = [];
      }
    }

    updateRoommateScores();
    renderRoommatesList();
    setupRoommateFilterListeners();
    renderQuizBannerState();
  } catch (err) {
    console.error("Failed to load roommates", err);
    container.innerHTML = renderStayErrorCard("Failed to load roommates. Please try again.", "initRoommateMatchPage");
    const countEl = document.getElementById("roommates-count");
    if (countEl) countEl.textContent = "Unable to load roommates";
    if (typeof lucide !== "undefined") lucide.createIcons();
  }
}

/**
 * Updates roommate match scores if user has completed the quiz
 */
function updateRoommateScores() {
  if (!StayState.quizAnswers) return;

  StayState.roommates.forEach(r => {
    const match = calculateCompatibility(StayState.quizAnswers, r.traits);
    if (match) {
      r.matchScore = match.finalScore;
      r.calculatedBreakdown = match;
    }
  });

  // Sort by highest match score
  StayState.roommates.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
}

/**
 * Skeletons for smooth loading state
 */
function renderRoommateSkeletons(container, count = 6) {
  let html = "";
  for (let i = 0; i < count; i++) {
    html += `
      <div class="card p-6 flex flex-col gap-4 animate-pulse">
        <div class="flex items-center gap-4">
          <div class="w-16 h-16 rounded-2xl bg-slate-200 dark:bg-slate-800"></div>
          <div class="flex-1 space-y-2">
            <div class="h-4 bg-slate-200 dark:bg-slate-800 rounded w-2/3"></div>
            <div class="h-3 bg-slate-200 dark:bg-slate-800 rounded w-1/2"></div>
          </div>
        </div>
        <div class="h-3 bg-slate-200 dark:bg-slate-800 rounded w-full"></div>
        <div class="h-3 bg-slate-200 dark:bg-slate-800 rounded w-4/5"></div>
        <div class="flex gap-2 pt-2">
          <div class="h-7 bg-slate-200 dark:bg-slate-800 rounded-full w-20"></div>
          <div class="h-7 bg-slate-200 dark:bg-slate-800 rounded-full w-24"></div>
        </div>
      </div>
    `;
  }
  container.innerHTML = html;
}

/**
 * Renders the Roommate Cards into the grid container
 */
function renderRoommatesList() {
  const container = document.getElementById("roommates-grid");
  const countEl = document.getElementById("roommates-count");
  if (!container) return;

  const currentTab = StayState.activeGenderTab;
  const searchVal = (document.getElementById("roommate-search")?.value || "").toLowerCase().trim();
  const cityVal = document.getElementById("roommate-city-filter")?.value || "all";
  const budgetVal = document.getElementById("roommate-budget-filter")?.value || "all";

  let filtered = StayState.roommates.filter(r => {
    // Gender Tab filter
    if (currentTab !== "all") {
      if (currentTab === "co-ed") {
        if (r.gender !== "co-ed" && r.seeking !== "co-ed") return false;
      } else if (r.gender !== currentTab) {
        return false;
      }
    }

    // City filter
    if (cityVal !== "all" && r.city.toLowerCase() !== cityVal.toLowerCase()) {
      return false;
    }

    // Budget filter
    if (budgetVal !== "all") {
      const budgetNum = Number(budgetVal);
      if (r.budget > budgetNum) return false;
    }

    // Search filter
    if (searchVal) {
      const hay = `${r.name} ${r.role} ${r.city} ${(r.targetAreas || []).join(" ")} ${r.bio}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }

    return true;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} potential roommate${filtered.length === 1 ? '' : 's'} available`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-span-full py-16 text-center card p-8">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-4">
          <i data-lucide="users" class="w-7 h-7"></i>
        </div>
        <h3 class="font-heading font-semibold text-lg text-slate-900 dark:text-white">No roommates match this criteria</h3>
        <p class="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto mt-1 mb-5">Try widening your budget filter, selecting 'All' gender tabs, or clearing your search keywords.</p>
        <button type="button" onclick="resetRoommateFilters()" class="btn btn-primary text-sm py-2 px-4">
          Reset All Filters
        </button>
      </div>
    `;
    if (typeof lucide !== "undefined") lucide.createIcons();
    return;
  }

  let html = "";
  filtered.forEach(r => {
    const isRequested = StayState.connections.includes(r.userId) || StayState.connections.includes(r.id);
    const score = r.matchScore || 90;
    
    // Trait chips formatting
    const sleepIcon = r.traits.sleep === "night_owl" ? "🌙 Night Owl" : r.traits.sleep === "early_bird" ? "☀️ Early Bird" : "⏰ Flexible Sleeper";
    const foodIcon = r.traits.food === "pure_veg" ? "🥗 Pure Veg" : r.traits.food === "eggetarian" ? "🍳 Eggetarian" : "🍗 Non-Veg OK";
    const cleanIcon = r.traits.clean === "daily_tidy" ? "🧹 Daily Tidy" : r.traits.clean === "weekly_reset" ? "🧼 Weekly Reset" : "☕ Chill Messy";
    const workIcon = r.traits.work === "remote_wfh" ? "💻 Remote WFH" : r.traits.work === "office_daily" ? "🏢 Office Daily" : "🔀 Hybrid Work";

    const areasList = (r.targetAreas || []).map(a => `<span class="inline-block bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] px-2 py-0.5 rounded-md font-medium mr-1 mb-1">${a}</span>`).join("");

    html += `
      <div class="card p-5 sm:p-6 flex flex-col justify-between hover:shadow-lg transition-all duration-300 relative group border border-slate-200 dark:border-slate-800">
        
        <div>
          <!-- Top Row: Match Pill & Verification -->
          <div class="flex items-center justify-between gap-2 mb-4">
            <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold tracking-tight bg-lime-500/15 text-lime-700 dark:text-lime-300 border border-lime-500/25">
              <i data-lucide="sparkles" class="w-3.5 h-3.5 text-lime-600 dark:text-lime-400"></i>
              ${score}% Vibe Match
            </span>
            <span class="badge verified flex items-center gap-1">
              <i data-lucide="check" class="w-3 h-3"></i>
              ${r.verificationBadge || 'Verified'}
            </span>
          </div>

          <!-- Profile Head -->
          <div class="flex items-start gap-4 mb-4">
            <div class="relative flex-shrink-0">
              ${r.userId ? `<a href="../user.html?id=${encodeURIComponent(r.userId)}" class="block rounded-2xl focus:outline-none focus:ring-2 focus:ring-indigo-500" title="View ${escapeStayHtml(r.name)}'s profile">` : ''}
              <img src="${r.avatar}" alt="${escapeStayHtml(r.name)}" loading="lazy" class="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl object-cover ring-2 ring-indigo-500/20 hover:ring-indigo-500 transition-all" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(r.name || 'User')}&background=6366f1&color=fff';" decoding="async">
              ${r.userId ? `</a>` : ''}
              <span class="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 pointer-events-none" title="Active today"></span>
            </div>
            <div class="min-w-0 flex-1">
              <a href="${r.userId ? `../user.html?id=${encodeURIComponent(r.userId)}` : '#'}" class="font-heading font-bold text-lg text-slate-900 dark:text-white truncate hover:text-indigo-600 transition-colors block">${escapeStayHtml(r.name)}${r.age ? `, ${escapeStayHtml(r.age)}` : ""}</a>
              <p class="text-xs font-medium text-indigo-600 dark:text-indigo-400 truncate">${escapeStayHtml(r.role)}</p>
              <p class="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                <i data-lucide="map-pin" class="w-3.5 h-3.5 flex-shrink-0"></i>
                <span>${r.city}</span>
                <span class="text-slate-300 dark:text-slate-700">•</span>
                <span class="font-semibold text-slate-700 dark:text-slate-300">${r.budgetDisplay || formatINR(r.budget)}</span>
              </p>
            </div>
          </div>

          <!-- Target Localities -->
          <div class="mb-3">
            <p class="text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-400 font-semibold mb-1">Target Areas</p>
            <div>${areasList}</div>
          </div>

          <!-- Lifestyle Badges -->
          <div class="grid grid-cols-2 gap-1.5 mb-4 text-xs font-medium text-slate-700 dark:text-slate-300">
            <div class="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 flex items-center gap-1.5 truncate">
              <span class="text-xs">${sleepIcon}</span>
            </div>
            <div class="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 flex items-center gap-1.5 truncate">
              <span class="text-xs">${foodIcon}</span>
            </div>
            <div class="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 flex items-center gap-1.5 truncate">
              <span class="text-xs">${cleanIcon}</span>
            </div>
            <div class="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 flex items-center gap-1.5 truncate">
              <span class="text-xs">${workIcon}</span>
            </div>
          </div>

          <!-- Authentic Bio -->
          <p class="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed mb-4 italic">
            "${r.bio}"
          </p>
        </div>

        <!-- Action Buttons -->
        <div class="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
          <button 
            type="button" 
            onclick="openBreakdownModal('${r.id}')" 
            class="flex-1 btn btn-ghost text-xs py-2 px-2.5 rounded-xl text-slate-700 dark:text-slate-300 flex items-center justify-center gap-1">
            <i data-lucide="pie-chart" class="w-3.5 h-3.5 text-indigo-500"></i>
            <span>Breakdown</span>
          </button>
          
          <button 
            type="button" 
            id="connect-btn-${r.id}"
            onclick="if(requireLogin('connect')) { openConnectModal('${r.id}'); }" 
            class="flex-1 btn ${isRequested ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 cursor-default' : 'btn-primary'} text-xs py-2 px-2.5 rounded-xl flex items-center justify-center gap-1">
            <i data-lucide="${isRequested ? 'check' : 'message-circle'}" class="w-3.5 h-3.5"></i>
            <span>${isRequested ? 'Requested ✓' : 'Connect'}</span>
          </button>
        </div>

      </div>
    `;
  });

  container.innerHTML = html;
  if (typeof lucide !== "undefined") lucide.createIcons();
}

/**
 * Filter event listeners setup
 */
function setupRoommateFilterListeners() {
  // Tab buttons
  document.querySelectorAll("[data-gender-tab]").forEach(tabBtn => {
    tabBtn.addEventListener("click", () => {
      document.querySelectorAll("[data-gender-tab]").forEach(b => {
        b.classList.remove("bg-indigo-600", "text-white", "shadow-sm");
        b.classList.add("text-slate-600", "dark:text-slate-400", "hover:text-indigo-600");
      });
      tabBtn.classList.remove("text-slate-600", "dark:text-slate-400", "hover:text-indigo-600");
      tabBtn.classList.add("bg-indigo-600", "text-white", "shadow-sm");

      StayState.activeGenderTab = tabBtn.getAttribute("data-gender-tab");
      renderRoommatesList();
    });
  });

  // Search input (300ms debounced + AbortController cancellation)
  const searchInput = document.getElementById("roommate-search");
  if (searchInput) {
    const runDebouncedRoommateSearch =
      typeof createDebouncedAbortableSearch === "function"
        ? createDebouncedAbortableSearch(async (signal) => {
            const query = searchInput.value.trim();
            if (typeof getRoommates === "function") {
              try {
                const raw = await getRoommates(
                  StayState.activeGenderTab,
                  query ? { search: query, limit: 50 } : { limit: 50 },
                  { signal }
                );
                if (!signal?.aborted) {
                  StayState.roommates = raw.map(normalizeRoommate).filter(Boolean);
                }
              } catch (err) {
                if (err?.name === "AbortError" || err?.isAborted) return;
              }
            }
            if (!signal?.aborted) renderRoommatesList();
          }, 300)
        : debounce(renderRoommatesList, 300);
    searchInput.addEventListener("input", runDebouncedRoommateSearch);
  }

  // City and budget dropdowns
  const cityFilter = document.getElementById("roommate-city-filter");
  if (cityFilter) {
    cityFilter.addEventListener("change", () => renderRoommatesList());
  }

  const budgetFilter = document.getElementById("roommate-budget-filter");
  if (budgetFilter) {
    budgetFilter.addEventListener("change", () => renderRoommatesList());
  }
}

/**
 * Resets roommate matching filters and search input back to initial states.
 * @function resetRoommateFilters
 * @returns {void}
 */
function resetRoommateFilters() {
  const searchInput = document.getElementById("roommate-search");
  if (searchInput) searchInput.value = "";

  const cityFilter = document.getElementById("roommate-city-filter");
  if (cityFilter) cityFilter.value = "all";

  const budgetFilter = document.getElementById("roommate-budget-filter");
  if (budgetFilter) budgetFilter.value = "all";

  StayState.activeGenderTab = "all";
  document.querySelectorAll("[data-gender-tab]").forEach(b => {
    if (b.getAttribute("data-gender-tab") === "all") {
      b.classList.add("bg-indigo-600", "text-white", "shadow-sm");
      b.classList.remove("text-slate-600", "dark:text-slate-400");
    } else {
      b.classList.remove("bg-indigo-600", "text-white", "shadow-sm");
      b.classList.add("text-slate-600", "dark:text-slate-400");
    }
  });

  renderRoommatesList();
  notify("Filters reset to default view.", "info");
}

/**
 * Updates the hero banner reflecting quiz completion status
 */
function renderQuizBannerState() {
  const banner = document.getElementById("quiz-status-banner");
  if (!banner) return;

  if (StayState.quizAnswers) {
    banner.innerHTML = `
      <div class="flex flex-col sm:flex-row items-center justify-between gap-4 p-4 rounded-2xl bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900/60">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-lime-400/20 text-lime-700 dark:text-lime-400 flex items-center justify-center flex-shrink-0 font-bold">
            <i data-lucide="check-check" class="w-5 h-5"></i>
          </div>
          <div>
            <p class="text-sm font-semibold text-slate-900 dark:text-white">Compatibility Quiz Active</p>
            <p class="text-xs text-slate-500 dark:text-slate-400">Match scores calculated according to your personal routine and habits.</p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" onclick="openQuizModal(true)" class="btn btn-ghost text-xs py-2 px-3.5 rounded-xl border border-indigo-300 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50">
            Retake Quiz (12 Qs)
          </button>
        </div>
      </div>
    `;
  } else {
    banner.innerHTML = `
      <div class="flex flex-col sm:flex-row items-center justify-between gap-4 p-4 rounded-2xl bg-gradient-to-r from-indigo-500/10 via-lime-500/10 to-indigo-500/10 border border-indigo-200/80 dark:border-indigo-800/60">
        <div class="flex items-center gap-3.5">
          <div class="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center flex-shrink-0 shadow-md">
            <i data-lucide="sparkles" class="w-5 h-5"></i>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <p class="text-sm font-bold text-slate-900 dark:text-white">Take the 2-Minute Vibe Quiz</p>
              <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-lime-400 text-slate-900 uppercase">Recommended</span>
            </div>
            <p class="text-xs text-slate-600 dark:text-slate-300 mt-0.5">Answer 12 rapid questions to personalize compatibility % for every roommate candidate.</p>
          </div>
        </div>
        <button type="button" onclick="openQuizModal()" class="btn btn-primary text-xs py-2.5 px-4 rounded-xl flex-shrink-0 shadow-md flex items-center gap-1.5">
          <span>Start Quiz Now</span>
          <i data-lucide="arrow-right" class="w-4 h-4"></i>
        </button>
      </div>
    `;
  }
  if (typeof lucide !== "undefined") lucide.createIcons();
}

// =========================================================================
// 2. 12-QUESTION COMPATIBILITY QUIZ MODAL
// =========================================================================

let tempAnswers = {};

/**
 * Opens the roommate compatibility quiz modal dialog.
 * @function openQuizModal
 * @param {boolean} [isRetake=false] - Whether user is retaking an existing quiz
 * @returns {void}
 */
function openQuizModal(isRetake = false) {
  const modal = document.getElementById("quiz-modal");
  if (!modal) return;

  tempAnswers = StayState.quizAnswers ? { ...StayState.quizAnswers } : {};
  StayState.currentQuizIndex = 0;

  renderQuizStep();
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.style.overflow = "hidden";
}

/**
 * Closes the roommate compatibility quiz modal.
 * @function closeQuizModal
 * @returns {void}
 */
function closeQuizModal() {
  const modal = document.getElementById("quiz-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.style.overflow = "";
}

/**
 * Renders the active question step and option cards inside the quiz modal.
 * @function renderQuizStep
 * @returns {void}
 */
function renderQuizStep() {
  const questionContainer = document.getElementById("quiz-question-container");
  const progressFill = document.getElementById("quiz-progress-fill");
  const stepLabel = document.getElementById("quiz-step-label");
  const prevBtn = document.getElementById("quiz-prev-btn");
  const nextBtn = document.getElementById("quiz-next-btn");

  if (!questionContainer) return;

  const currentQ = QUIZ_QUESTIONS[StayState.currentQuizIndex];
  const total = QUIZ_QUESTIONS.length;
  const currentNum = StayState.currentQuizIndex + 1;
  const progressPct = Math.round((currentNum / total) * 100);

  if (progressFill) progressFill.style.width = `${progressPct}%`;
  if (stepLabel) stepLabel.textContent = `Question ${currentNum} of ${total} (${currentQ.category})`;

  if (prevBtn) {
    if (StayState.currentQuizIndex === 0) {
      prevBtn.classList.add("invisible");
    } else {
      prevBtn.classList.remove("invisible");
    }
  }

  const selectedValue = tempAnswers[currentQ.id];

  if (nextBtn) {
    nextBtn.textContent = currentNum === total ? "Calculate My Vibe Score ✨" : "Next Question →";
    nextBtn.disabled = !selectedValue;
    if (!selectedValue) {
      nextBtn.classList.add("opacity-50", "cursor-not-allowed");
    } else {
      nextBtn.classList.remove("opacity-50", "cursor-not-allowed");
    }
  }

  let optionsHtml = "";
  currentQ.options.forEach(opt => {
    const isSelected = selectedValue === opt.value;
    optionsHtml += `
      <div 
        onclick="selectQuizOption('${currentQ.id}', '${opt.value}')"
        class="cursor-pointer p-4 rounded-2xl border transition-all duration-200 flex items-start gap-3.5 ${
          isSelected 
            ? 'bg-indigo-50/80 dark:bg-indigo-950/60 border-indigo-600 ring-2 ring-indigo-500/30' 
            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
        }">
        <div class="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
          isSelected 
            ? 'bg-indigo-600 text-white' 
            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
        }">
          <i data-lucide="${opt.icon || 'circle'}" class="w-5 h-5"></i>
        </div>
        <div class="flex-1">
          <div class="flex items-center justify-between">
            <h4 class="text-sm font-bold text-slate-900 dark:text-white">${opt.label}</h4>
            <div class="w-5 h-5 rounded-full border flex items-center justify-center ${
              isSelected ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 dark:border-slate-700'
            }">
              ${isSelected ? '<i data-lucide="check" class="w-3 h-3 stroke-[3]"></i>' : ''}
            </div>
          </div>
          <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">${opt.sub}</p>
        </div>
      </div>
    `;
  });

  questionContainer.innerHTML = `
    <div class="mb-4">
      <span class="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">${currentQ.category}</span>
      <h3 class="font-heading font-bold text-lg sm:text-xl text-slate-900 dark:text-white mt-1">${currentQ.question}</h3>
      <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">${currentQ.desc}</p>
    </div>
    <div class="space-y-3">
      ${optionsHtml}
    </div>
  `;

  if (typeof lucide !== "undefined") lucide.createIcons();
}

/**
 * Records user choice for a specific quiz question.
 * @function selectQuizOption
 * @param {string} qId - Question ID
 * @param {*} val - Selected answer value
 * @returns {void}
 */
function selectQuizOption(qId, val) {
  tempAnswers[qId] = val;
  renderQuizStep();

  // Subtle auto-advance after 300ms if not on the last question
  if (StayState.currentQuizIndex < QUIZ_QUESTIONS.length - 1) {
    setTimeout(() => {
      StayState.currentQuizIndex++;
      renderQuizStep();
    }, 280);
  }
}

/**
 * Advances quiz to the next step or triggers finish when on final question.
 * @function handleQuizNext
 * @returns {void}
 */
function handleQuizNext() {
  if (StayState.currentQuizIndex < QUIZ_QUESTIONS.length - 1) {
    StayState.currentQuizIndex++;
    renderQuizStep();
  } else {
    finishQuiz();
  }
}

/**
 * Navigates to the preceding quiz question.
 * @function handleQuizPrev
 * @returns {void}
 */
function handleQuizPrev() {
  if (StayState.currentQuizIndex > 0) {
    StayState.currentQuizIndex--;
    renderQuizStep();
  }
}

/**
 * Finalizes quiz answers, computes match scores, saves to localStorage, and updates UI.
 * @function finishQuiz
 * @returns {void}
 */
function finishQuiz() {
  StayState.quizAnswers = { ...tempAnswers };

  closeQuizModal();

  // Confetti celebration
  if (typeof confetti === "function") {
    confetti({
      particleCount: 100,
      spread: 70,
      origin: { y: 0.6 },
      colors: ["#6366f1", "#a3e635", "#fb7185", "#f59e0b"]
    });
  }

  updateRoommateScores();
  renderRoommatesList();
  renderQuizBannerState();

  notify("Vibe match calculations updated! Highest matches sorted to top.", "success");
}

// =========================================================================
// 3. MATCH BREAKDOWN MODAL
// =========================================================================

/**
 * Opens modal displaying category-by-category compatibility breakdown with a roommate.
 * @function openBreakdownModal
 * @param {string} roommateId - Target roommate ID
 * @returns {void}
 */
function openBreakdownModal(roommateId) {
  const modal = document.getElementById("breakdown-modal");
  const content = document.getElementById("breakdown-modal-content");
  if (!modal || !content) return;

  const r = StayState.roommates.find(item => item.id === roommateId);
  if (!r) return;

  const score = r.matchScore || 90;
  const breakdown = r.calculatedBreakdown || {
    corePct: 94,
    lifestylePct: 92,
    vibePct: 90
  };

  content.innerHTML = `
    <div class="flex items-center gap-4 mb-6">
      <img src="${r.avatar}" alt="${r.name}" loading="lazy" class="w-16 h-16 rounded-2xl object-cover ring-2 ring-indigo-500/20" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(r.name || 'User')}&background=6366f1&color=fff';" decoding="async">
      <div>
        <h3 class="font-heading font-bold text-lg text-slate-900 dark:text-white">${r.name}</h3>
        <p class="text-xs text-indigo-600 dark:text-indigo-400 font-medium">${r.role} · ${r.city}</p>
        <p class="text-xs text-slate-500 mt-0.5">Budget: ${r.budgetDisplay || formatINR(r.budget)}</p>
      </div>
      <div class="ml-auto text-right">
        <span class="inline-block text-2xl font-heading font-bold text-lime-600 dark:text-lime-400">${score}%</span>
        <span class="block text-[10px] text-slate-500 font-semibold uppercase">Overall Vibe</span>
      </div>
    </div>

    <!-- Category Progress Bars -->
    <div class="space-y-4 mb-6">
      <div>
        <div class="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
          <span>Core Habits (Sleep, Food, Cleanliness) — 50%</span>
          <span class="text-indigo-600 dark:text-indigo-400">${breakdown.corePct}%</span>
        </div>
        <div class="w-full bg-slate-100 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
          <div class="bg-indigo-600 h-full rounded-full transition-all duration-500" style="width: ${breakdown.corePct}%"></div>
        </div>
      </div>

      <div>
        <div class="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
          <span>Daily Lifestyle (Work, Guests, Smoking, AC) — 35%</span>
          <span class="text-lime-600 dark:text-lime-400">${breakdown.lifestylePct}%</span>
        </div>
        <div class="w-full bg-slate-100 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
          <div class="bg-lime-500 h-full rounded-full transition-all duration-500" style="width: ${breakdown.lifestylePct}%"></div>
        </div>
      </div>

      <div>
        <div class="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
          <span>Vibe & Pets (Pets, Washroom, Conflict Style) — 15%</span>
          <span class="text-amber-600 dark:text-amber-400">${breakdown.vibePct}%</span>
        </div>
        <div class="w-full bg-slate-100 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
          <div class="bg-amber-500 h-full rounded-full transition-all duration-500" style="width: ${breakdown.vibePct}%"></div>
        </div>
      </div>
    </div>

    <!-- Trait Comparison Pill Matrix -->
    <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 mb-6 text-xs space-y-2">
      <p class="font-bold text-slate-900 dark:text-white uppercase tracking-wider text-[10px]">Lifestyle Harmony Checklist</p>
      
      <div class="flex items-center justify-between text-slate-600 dark:text-slate-300">
        <span>🌙 Sleep Rhythm</span>
        <span class="font-semibold text-slate-900 dark:text-white capitalize">${(r.traits.sleep || '').replace('_', ' ')}</span>
      </div>

      <div class="flex items-center justify-between text-slate-600 dark:text-slate-300">
        <span>🥗 Kitchen Comfort</span>
        <span class="font-semibold text-slate-900 dark:text-white capitalize">${(r.traits.food || '').replace('_', ' ')}</span>
      </div>

      <div class="flex items-center justify-between text-slate-600 dark:text-slate-300">
        <span>🧹 Cleanliness Approach</span>
        <span class="font-semibold text-slate-900 dark:text-white capitalize">${(r.traits.clean || '').replace('_', ' ')}</span>
      </div>

      <div class="flex items-center justify-between text-slate-600 dark:text-slate-300">
        <span>🚭 Smoking Tolerance</span>
        <span class="font-semibold text-slate-900 dark:text-white capitalize">${(r.traits.smoking || '').replace('_', ' ')}</span>
      </div>

      <div class="flex items-center justify-between text-slate-600 dark:text-slate-300">
        <span>🐾 Pet Friendliness</span>
        <span class="font-semibold text-slate-900 dark:text-white capitalize">${(r.traits.pets || '').replace('_', ' ')}</span>
      </div>
    </div>

    <!-- Quick Footer Actions -->
    <div class="flex items-center justify-end gap-3">
      <button type="button" onclick="closeBreakdownModal()" class="btn btn-ghost text-xs py-2 px-4 rounded-xl">
        Close
      </button>
      <button type="button" onclick="if(requireLogin('connect')) { closeBreakdownModal(); openConnectModal('${r.id}'); }" class="btn btn-primary text-xs py-2 px-4 rounded-xl flex items-center gap-1.5">
        <i data-lucide="message-circle" class="w-4 h-4"></i>
        <span>Connect with ${r.name.split(' ')[0]}</span>
      </button>
    </div>
  `;

  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.style.overflow = "hidden";
  if (typeof lucide !== "undefined") lucide.createIcons();
}

/**
 * Dismisses the roommate compatibility breakdown modal dialog.
 * @function closeBreakdownModal
 * @returns {void}
 */
function closeBreakdownModal() {
  const modal = document.getElementById("breakdown-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.style.overflow = "";
}

// =========================================================================
// 4. CONNECT / ICEBREAKER MODAL
// =========================================================================

/**
 * Opens icebreaker connect dialog to reach out to a potential roommate.
 * @function openConnectModal
 * @param {string} roommateId - Target roommate candidate ID
 * @returns {void}
 */
function openConnectModal(roommateId) {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }
  const modal = document.getElementById("connect-modal");
  const content = document.getElementById("connect-modal-content");
  if (!modal || !content) return;

  const r = StayState.roommates.find(item => item.id === roommateId);
  if (!r) return;

  const score = r.matchScore || 90;
  const targetArea = (r.targetAreas && r.targetAreas[0]) || r.city;
  const defaultIcebreaker = `Hey ${r.name.split(' ')[0]}! Saw your profile on JhoomRahi — our vibe match is ${score}%. I'm looking for a place in ${targetArea} around the same budget. Are you open to teaming up for a flat?`;

  content.innerHTML = `
    <div class="flex items-center gap-3.5 mb-4">
      <img src="${r.avatar}" alt="${r.name}" loading="lazy" class="w-14 h-14 rounded-2xl object-cover ring-2 ring-indigo-500/20" onerror="this.onerror=null;this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(r.name || 'User')}&background=6366f1&color=fff';" decoding="async">
      <div>
        <h4 class="font-heading font-bold text-base text-slate-900 dark:text-white">Connect with ${r.name}</h4>
        <p class="text-xs text-indigo-600 dark:text-indigo-400 font-semibold">${score}% Compatibility · ${r.city}</p>
      </div>
    </div>

    <div class="mb-4">
      <label class="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
        Custom Icebreaker Message
      </label>
      <textarea 
        id="connect-message-input" 
        rows="4" 
        class="input text-xs leading-relaxed" 
        placeholder="Introduce yourself briefly...">${defaultIcebreaker}</textarea>
      <p class="text-[11px] text-slate-400 mt-1.5 flex items-center gap-1.5">
        <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-500 flex-shrink-0"></i>
        <span>Direct contact details are exchanged only via JhoomRahi secure chat/call after both accept.</span>
      </p>
    </div>

    <div class="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800">
      <button type="button" onclick="closeConnectModal()" class="btn btn-ghost text-xs py-2 px-3.5 rounded-xl">
        Cancel
      </button>
      <button type="button" id="connect-submit-btn" onclick="if(requireLogin('connect')) { handleSendRoommateConnection('${r.id}'); }" class="btn btn-primary text-xs py-2 px-5 rounded-xl flex items-center gap-1.5 font-bold shadow-md">
        <i data-lucide="send" class="w-3.5 h-3.5"></i>
        <span>Send Request</span>
      </button>
    </div>
  `;

  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.style.overflow = "hidden";
  if (typeof lucide !== "undefined") lucide.createIcons();
}

/**
 * Closes the roommate connect dialog.
 * @function closeConnectModal
 * @returns {void}
 */
function closeConnectModal() {
  const modal = document.getElementById("connect-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.style.overflow = "";
}

/**
 * Dispatches real connection request via POST /api/v1/connections.
 * @async
 * @function handleSendRoommateConnection
 * @param {string} roommateId - Candidate profile ID
 * @returns {Promise<void>}
 */
async function handleSendRoommateConnection(roommateId) {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  const r = StayState.roommates.find((item) => item.id === roommateId);
  const receiverId = r?.userId || roommateId;

  const submitBtn = document.getElementById("connect-submit-btn");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Sending...";
  }

  try {
    if (typeof window.sendConnectionRequest === "function") {
      await window.sendConnectionRequest(receiverId);
    }

    if (!StayState.connections.includes(receiverId)) {
      StayState.connections.push(receiverId);
    }

    closeConnectModal();

    const btn = document.getElementById(`connect-btn-${roommateId}`);
    if (btn) {
      btn.className = "flex-1 btn bg-slate-100 dark:bg-slate-800 text-slate-500 cursor-default text-xs py-2 px-2.5 rounded-xl flex items-center justify-center gap-1";
      btn.innerHTML = `<i data-lucide="check" class="w-3.5 h-3.5"></i><span>Requested ✓</span>`;
      if (typeof lucide !== "undefined") lucide.createIcons();
    }

    notify("In-app flatmate request sent! You'll be notified when they accept.", "success");
  } catch (err) {
    console.error("Failed to send connection request:", err);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<i data-lucide="send" class="w-3.5 h-3.5"></i><span>Send Request</span>`;
    }
  }
}

// =========================================================================
// 5. BROWSE PGS & FLATS
// =========================================================================

let browseViewMode = "list"; // "list" | "map"

/**
 * Initializes the PG and flat browsing view on stay/browse.html.
 * @async
 * @function initBrowsePage
 * @returns {Promise<void>}
 */
async function initBrowsePage() {
  const container = document.getElementById("browse-listings-grid");
  if (!container) return;

  renderPGSkeletons(container, 6);

  try {
    let authUser = null;
    if (typeof fetchCurrentAuthUser === "function") {
      authUser = await fetchCurrentAuthUser();
    }

    const rawPGs = await getPGs();
    StayState.pgs = (Array.isArray(rawPGs) ? rawPGs : []).map(normalizePG).filter(Boolean);

    if (authUser && typeof getSavedPGs === "function") {
      try {
        const saved = await getSavedPGs();
        StayState.savedPGs = (Array.isArray(saved) ? saved : []).map((p) => p.id);
      } catch (e) {
        StayState.savedPGs = [];
      }
    }

    renderPGListings();
    setupBrowseFilterListeners();
  } catch (err) {
    console.error("Failed to load PG listings", err);
    const hasDemoFallback = typeof PGS !== "undefined" && Array.isArray(PGS) && PGS.length > 0;
    const isNetwork = Boolean(err?.isNetworkError);
    const reason = isNetwork
      ? "Cannot reach the JhoomRahi server right now (it may be waking up on Render or blocked by network/CORS)."
      : (err?.message || "Failed to load stays. Please try again.");
    container.innerHTML = `
      <div class="col-span-full py-12 px-6 text-center card border border-rose-200 dark:border-rose-900/60 space-y-4">
        <div class="w-12 h-12 mx-auto rounded-2xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 flex items-center justify-center">
          <i data-lucide="wifi-off" class="w-6 h-6"></i>
        </div>
        <div class="space-y-1">
          <h3 class="font-heading font-bold text-lg text-slate-900 dark:text-white">Failed to load stays</h3>
          <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">${escapeStayHtml(reason)}</p>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-3">
          <button type="button" onclick="initBrowsePage()" class="btn btn-primary text-xs py-2 px-4">Retry</button>
          ${hasDemoFallback ? `<button type="button" onclick="loadBrowseDemoFallback()" class="btn text-xs py-2 px-4 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">Preview Demo Listings</button>` : ""}
        </div>
      </div>
    `;
    const countEl = document.getElementById("browse-count-label");
    if (countEl) countEl.textContent = "Unable to load live stays";
    if (typeof lucide !== "undefined") lucide.createIcons();
  }
}

function loadBrowseDemoFallback() {
  if (typeof PGS === "undefined" || !Array.isArray(PGS)) return;
  StayState.pgs = PGS.map((p) => normalizePG({ ...p, isDemoData: true, dataSource: "curated_seed" })).filter(Boolean);
  renderPGListings();
  setupBrowseFilterListeners();
  if (typeof showToast === "function") {
    showToast("Showing clearly labeled demo listings (offline preview).", "warning");
  }
}

/**
 * Injects skeleton placeholder cards while PG listings are loading.
 * @function renderPGSkeletons
 * @param {HTMLElement} container - Target DOM container
 * @param {number} [count=6] - Number of skeleton cards
 * @returns {void}
 */
function renderPGSkeletons(container, count = 6) {
  let html = "";
  for (let i = 0; i < count; i++) {
    html += `
      <div class="card overflow-hidden animate-pulse flex flex-col">
        <div class="h-48 bg-slate-200 dark:bg-slate-800 w-full"></div>
        <div class="p-5 flex-1 flex flex-col gap-3">
          <div class="h-4 bg-slate-200 dark:bg-slate-800 rounded w-3/4"></div>
          <div class="h-3 bg-slate-200 dark:bg-slate-800 rounded w-1/2"></div>
          <div class="h-8 bg-slate-200 dark:bg-slate-800 rounded mt-auto"></div>
        </div>
      </div>
    `;
  }
  container.innerHTML = html;
}

/**
 * Renders filtered PG listings in either grid card or map view.
 * @function renderPGListings
 * @returns {void}
 */
function renderPGListings() {
  const container = document.getElementById("browse-listings-grid");
  const countEl = document.getElementById("browse-count-label");
  const mapContainer = document.getElementById("browse-map-view");
  if (!container) return;

  const cityVal = document.getElementById("filter-city")?.value || "all";
  const genderVal = document.querySelector("input[name='filter-gender']:checked")?.value || "all";
  const maxRentVal = document.getElementById("filter-rent-slider")?.value || 35000;
  const typeVal = document.getElementById("filter-type")?.value || "all";
  const searchVal = (document.getElementById("browse-search")?.value || "").toLowerCase().trim();

  // Checked amenities
  const checkedAmenities = Array.from(document.querySelectorAll("input[name='filter-amenity']:checked")).map(el => el.value.toLowerCase());

  let filtered = StayState.pgs.filter(item => {
    if (cityVal !== "all" && item.city.toLowerCase() !== cityVal.toLowerCase()) return false;
    if (genderVal !== "all" && item.gender !== genderVal && item.gender !== "unisex") return false;
    if (Number(maxRentVal) < 35000 && item.rent > Number(maxRentVal)) return false;
    if (typeVal !== "all" && !item.type.toLowerCase().includes(typeVal.toLowerCase())) return false;

    if (checkedAmenities.length > 0) {
      const itemAmens = (item.amenities || []).map(a => a.toLowerCase());
      const hasAll = checkedAmenities.every(needed => itemAmens.some(a => a.includes(needed)));
      if (!hasAll) return false;
    }

    if (searchVal) {
      const text = `${item.title} ${item.area} ${item.city} ${item.type} ${(item.amenities || []).join(' ')}`.toLowerCase();
      if (!text.includes(searchVal)) return false;
    }

    return true;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} stay${filtered.length === 1 ? '' : 's'} available with zero brokerage`;
  }

  // Toggle view rendering
  if (browseViewMode === "map") {
    container.classList.add("hidden");
    if (mapContainer) {
      mapContainer.classList.remove("hidden");
      renderMockMapView(mapContainer, filtered);
    }
    return;
  } else {
    container.classList.remove("hidden");
    if (mapContainer) mapContainer.classList.add("hidden");
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-span-full py-16 text-center card p-8">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-4">
          <i data-lucide="home" class="w-7 h-7"></i>
        </div>
        <h3 class="font-heading font-semibold text-lg text-slate-900 dark:text-white">No Stays Found</h3>
        <p class="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto mt-1 mb-5">Try relaxing your budget slider or clearing amenity filters.</p>
        <button type="button" onclick="resetBrowseFilters()" class="btn btn-primary text-sm py-2 px-4">
          Reset Filters
        </button>
      </div>
    `;
    if (typeof lucide !== "undefined") lucide.createIcons();
    return;
  }

  let html = "";
  filtered.forEach(item => {
    const isSaved = StayState.savedPGs.includes(item.id);
    const coverImg = (item.images && item.images[0]) || "https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?w=800";
    const amenitiesSnippet = (item.amenities || []).slice(0, 3).map(a => `<span class="inline-block text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-2 py-0.5 rounded-md">${a}</span>`).join("");

    html += `
      <div class="card overflow-hidden flex flex-col group border border-slate-200 dark:border-slate-800 hover:shadow-xl transition-all duration-300">
        <!-- Image & Tags -->
        <div class="relative h-48 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
          <img src="${coverImg}" alt="${item.title}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?w=800';" decoding="async">
          
          <div class="absolute top-3 left-3 flex flex-wrap gap-1.5">
            ${item.isVerified ? `<span class="badge verified text-[11px]"><i data-lucide="shield-check" class="w-3 h-3 mr-1"></i>Verified</span>` : ''}
            ${item.isDemoData ? `<span class="badge bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">Demo Data</span>` : ''}
            <span class="badge bg-slate-900/80 text-white backdrop-blur-sm text-[11px]">
              ${escapeStayHtml(item.roomType || item.type)}
            </span>
          </div>

          <!-- Save Button -->
          <button 
            type="button" 
            onclick="if(requireLogin('save')) { toggleSavePG('${item.id}', event); }" 
            class="absolute top-3 right-3 w-8 h-8 rounded-full bg-white/90 dark:bg-slate-900/90 text-slate-700 dark:text-slate-200 backdrop-blur-sm flex items-center justify-center hover:scale-110 active:scale-95 transition-all shadow-sm">
            <i data-lucide="heart" class="w-4 h-4 ${isSaved ? 'fill-rose-500 text-rose-500' : ''}"></i>
          </button>

          <!-- Rent Overlay -->
          <div class="absolute bottom-3 left-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3 py-1.5 rounded-xl shadow-md border border-slate-200/50 dark:border-slate-800/50">
            <span class="font-heading font-bold text-base text-slate-900 dark:text-white">${item.displayRent || formatINR(item.rent)}</span>
            <span class="text-[10px] text-slate-500 font-medium">· Zero Brokerage</span>
          </div>
        </div>

        <!-- Body Details -->
        <div class="p-5 flex-1 flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2 mb-1">
              <h3 class="font-heading font-bold text-base text-slate-900 dark:text-white line-clamp-1 group-hover:text-indigo-600 transition-colors">
                ${item.title}
              </h3>
              <div class="flex items-center gap-1 text-xs font-bold text-amber-500 flex-shrink-0">
                <i data-lucide="star" class="w-3.5 h-3.5 fill-amber-400 text-amber-400"></i>
                <span>${item.rating || 4.8}</span>
              </div>
            </div>

            <p class="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mb-3">
              <i data-lucide="map-pin" class="w-3.5 h-3.5 flex-shrink-0 text-slate-400"></i>
              <span class="truncate">${item.area}, ${item.city}</span>
            </p>

            <div class="flex flex-wrap gap-1.5 mb-4">
              ${amenitiesSnippet}
            </div>
          </div>

          <div class="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <div class="min-w-0 flex flex-col">
              <div class="text-[11px] text-slate-500">
                <span>Deposit: </span>
                <span class="font-semibold text-slate-700 dark:text-slate-300">${item.displayDeposit || '1 Month'}</span>
              </div>
              ${item.host?.id
                ? `<a href="../user.html?id=${encodeURIComponent(item.host.id)}" class="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline truncate">Host: ${escapeStayHtml(item.host?.name || 'Owner')}</a>`
                : `<span class="text-[11px] text-slate-400 truncate">Host: ${escapeStayHtml(item.host?.name || 'Owner')}</span>`}
            </div>

            <a href="detail.html?id=${item.id}" class="btn btn-primary text-xs py-1.5 px-3 rounded-xl flex items-center gap-1 shrink-0">
              <span>View Details</span>
              <i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>
            </a>
          </div>

        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  if (typeof lucide !== "undefined") lucide.createIcons();
}

/**
 * Binds change and input events to PG city, gender, budget, and type filters.
 * @function setupBrowseFilterListeners
 * @returns {void}
 */
function setupBrowseFilterListeners() {
  const citySelect = document.getElementById("filter-city");
  if (citySelect) citySelect.addEventListener("change", renderPGListings);

  document.querySelectorAll("input[name='filter-gender']").forEach(radio => {
    radio.addEventListener("change", renderPGListings);
  });

  const rentSlider = document.getElementById("filter-rent-slider");
  const rentValDisplay = document.getElementById("filter-rent-display");
  if (rentSlider) {
    rentSlider.addEventListener("input", (e) => {
      if (rentValDisplay) rentValDisplay.textContent = formatINR(e.target.value);
      renderPGListings();
    });
  }

  const typeSelect = document.getElementById("filter-type");
  if (typeSelect) typeSelect.addEventListener("change", renderPGListings);

  document.querySelectorAll("input[name='filter-amenity']").forEach(cb => {
    cb.addEventListener("change", renderPGListings);
  });

  const searchInput = document.getElementById("browse-search");
  if (searchInput) {
    const runDebouncedPgSearch =
      typeof createDebouncedAbortableSearch === "function"
        ? createDebouncedAbortableSearch(async (signal) => {
            const query = searchInput.value.trim();
            if (typeof getPGs === "function") {
              try {
                const raw = await getPGs(
                  query ? { search: query, limit: 50 } : { limit: 50 },
                  { signal }
                );
                if (!signal?.aborted) {
                  StayState.pgs = raw.map(normalizePG).filter(Boolean);
                }
              } catch (err) {
                if (err?.name === "AbortError" || err?.isAborted) return;
              }
            }
            if (!signal?.aborted) renderPGListings();
          }, 300)
        : debounce(renderPGListings, 300);
    searchInput.addEventListener("input", runDebouncedPgSearch);
  }
}

/**
 * Resets all PG browsing filters to default and re-renders listings.
 * @function resetBrowseFilters
 * @returns {void}
 */
function resetBrowseFilters() {
  const city = document.getElementById("filter-city");
  if (city) city.value = "all";

  const allGender = document.getElementById("gender-all");
  if (allGender) allGender.checked = true;

  const rentSlider = document.getElementById("filter-rent-slider");
  const rentValDisplay = document.getElementById("filter-rent-display");
  if (rentSlider) {
    rentSlider.value = 35000;
    if (rentValDisplay) rentValDisplay.textContent = "₹35,000";
  }

  const type = document.getElementById("filter-type");
  if (type) type.value = "all";

  document.querySelectorAll("input[name='filter-amenity']").forEach(cb => cb.checked = false);

  const searchInput = document.getElementById("browse-search");
  if (searchInput) searchInput.value = "";

  renderPGListings();
  notify("All browse filters reset.", "info");
}

/**
 * Toggles between list view and mock map view on stay/browse.html.
 * @function toggleViewMode
 * @param {'list' | 'map'} mode - View display mode
 * @returns {void}
 */
function toggleViewMode(mode) {
  browseViewMode = mode;
  const listBtn = document.getElementById("view-mode-list-btn");
  const mapBtn = document.getElementById("view-mode-map-btn");

  if (mode === "list") {
    if (listBtn) {
      listBtn.classList.add("bg-white", "dark:bg-slate-800", "shadow-sm", "text-indigo-600");
      listBtn.classList.remove("text-slate-500");
    }
    if (mapBtn) {
      mapBtn.classList.remove("bg-white", "dark:bg-slate-800", "shadow-sm", "text-indigo-600");
      mapBtn.classList.add("text-slate-500");
    }
  } else {
    if (mapBtn) {
      mapBtn.classList.add("bg-white", "dark:bg-slate-800", "shadow-sm", "text-indigo-600");
      mapBtn.classList.remove("text-slate-500");
    }
    if (listBtn) {
      listBtn.classList.remove("bg-white", "dark:bg-slate-800", "shadow-sm", "text-indigo-600");
      listBtn.classList.add("text-slate-500");
    }
  }

  renderPGListings();
}

/**
 * Renders interactive mock map view with clickable rent price badges.
 * @function renderMockMapView
 * @param {HTMLElement} container - Map container element
 * @param {Array} items - List of PG items to pin on map
 * @returns {void}
 */
let _stayLeafletMap = null;

function renderMockMapView(container, items) {
  const cityCoords = {
    bengaluru: [12.9716, 77.5946],
    "new delhi": [28.6139, 77.209],
    pune: [18.5204, 73.8567],
    mumbai: [19.076, 72.8777],
    hyderabad: [17.385, 78.4867],
    jaipur: [26.9124, 75.7873],
    kota: [25.2138, 75.8648],
    dehradun: [30.3165, 78.0322],
    chennai: [13.0827, 80.2707],
    kolkata: [22.5726, 88.3639],
  };

  const resolveCoords = (p, idx) => {
    if (typeof p.latitude === "number" && typeof p.longitude === "number") {
      return [p.latitude, p.longitude];
    }
    const base = cityCoords[String(p.city || "").toLowerCase()] || [20.5937, 78.9629];
    const jitter = ((idx % 5) - 2) * 0.012;
    return [base[0] + jitter, base[1] - jitter];
  };

  const pins = items.map((p, idx) => `
    <a href="detail.html?id=${encodeURIComponent(p.id)}"
      class="group flex items-center gap-2 p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm hover:border-indigo-500 hover:shadow-md transition-all">
      <div class="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-bold text-xs shrink-0">${idx + 1}</div>
      <div class="min-w-0 flex-1">
        <h4 class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeStayHtml(p.title)}</h4>
        <p class="text-[11px] text-slate-500 truncate">${escapeStayHtml(p.area)}, ${escapeStayHtml(p.city)}${p.distanceKm != null ? ` · ${p.distanceKm} km` : ""}</p>
      </div>
      <div class="text-right shrink-0">
        <span class="text-xs font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap block">${escapeStayHtml(p.displayRent)}</span>
        ${p.isDemoData ? `<span class="text-[9px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">Demo</span>` : (p.isVerified ? `<span class="text-[9px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">Verified</span>` : "")}
      </div>
    </a>
  `).join("");

  container.innerHTML = `
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-[500px]">
      <div class="lg:col-span-7 card relative overflow-hidden bg-slate-100 dark:bg-slate-900/60 min-h-[420px] border border-slate-200 dark:border-slate-800">
        <div id="jhoomrahi-leaflet-map" class="w-full h-[460px] z-10"></div>
        <div class="absolute bottom-3 left-3 z-20 bg-white/95 dark:bg-slate-900/95 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-300">
          ${items.length} mapped listing${items.length === 1 ? "" : "s"} · OpenStreetMap
        </div>
      </div>
      <div class="lg:col-span-5 space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
        ${pins || '<p class="text-sm text-slate-500 p-4">No stays match your current filters.</p>'}
      </div>
    </div>
  `;

  if (typeof L !== "undefined") {
    try {
      if (_stayLeafletMap) {
        _stayLeafletMap.remove();
        _stayLeafletMap = null;
      }
      const firstCoords = items.length > 0 ? resolveCoords(items[0], 0) : [20.5937, 78.9629];
      _stayLeafletMap = L.map("jhoomrahi-leaflet-map").setView(firstCoords, items.length === 1 ? 13 : 5);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(_stayLeafletMap);

      const bounds = [];
      items.forEach((p, idx) => {
        const coords = resolveCoords(p, idx);
        bounds.push(coords);
        L.marker(coords)
          .addTo(_stayLeafletMap)
          .bindPopup(
            `<div style="min-width:160px"><strong>${escapeStayHtml(p.title)}</strong><br/><span>${escapeStayHtml(p.area)}, ${escapeStayHtml(p.city)}</span><br/><strong style="color:#4f46e5">${escapeStayHtml(p.displayRent)}</strong><br/><a href="detail.html?id=${encodeURIComponent(p.id)}" style="color:#4f46e5;font-weight:600">View Details →</a></div>`
          );
      });
      if (bounds.length > 1) {
        _stayLeafletMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 13 });
      }
    } catch (err) {
      console.warn("Leaflet map init fallback:", err);
      renderMapFallbackCanvas("jhoomrahi-leaflet-map", items);
    }
  } else {
    renderMapFallbackCanvas("jhoomrahi-leaflet-map", items);
  }
}

function renderMapFallbackCanvas(elId, items) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML = `
    <div class="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-slate-100 dark:bg-slate-900/70 gap-3">
      <i data-lucide="map-pin" class="w-8 h-8 text-indigo-500"></i>
      <p class="text-sm font-semibold text-slate-800 dark:text-slate-100">Interactive map tiles unavailable right now</p>
      <p class="text-xs text-slate-500 max-w-sm">You can still click any listing pin below to open its full details.</p>
      <div class="flex flex-wrap justify-center gap-2 mt-2">
        ${items.slice(0, 8).map((p, idx) => `<a href="detail.html?id=${encodeURIComponent(p.id)}" class="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-indigo-400 text-xs font-semibold hover:bg-indigo-50">${idx + 1}. ${escapeStayHtml(p.area)} · ${escapeStayHtml(p.displayRent)}</a>`).join("")}
      </div>
    </div>
  `;
  if (typeof lucide !== "undefined") lucide.createIcons();
  initDetailLeafletMap(item);
}

function formatRoleLabelSafe(role) {
  const up = String(role || "").toUpperCase();
  if (!up || up === "ADMIN" || up === "SUPERADMIN") return "Member";
  if (typeof formatRoleLabel === "function") return formatRoleLabel(role);
  return role;
}

function initDetailLeafletMap(item) {
  const el = document.getElementById("detail-leaflet-map");
  if (!el) return;
  const cityCoords = {
    bengaluru: [12.9716, 77.5946], "new delhi": [28.6139, 77.209],
    pune: [18.5204, 73.8567], mumbai: [19.076, 72.8777],
    hyderabad: [17.385, 78.4867], jaipur: [26.9124, 75.7873],
    kota: [25.2138, 75.8648], dehradun: [30.3165, 78.0322],
    chennai: [13.0827, 80.2707], kolkata: [22.5726, 88.3639],
  };
  const coords = (typeof item.latitude === "number" && typeof item.longitude === "number")
    ? [item.latitude, item.longitude]
    : (cityCoords[String(item.city || "").toLowerCase()] || [20.5937, 78.9629]);

  if (typeof L !== "undefined") {
    try {
      const map = L.map("detail-leaflet-map").setView(coords, 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);
      L.marker(coords).addTo(map).bindPopup(`<strong>${escapeStayHtml(item.title)}</strong><br/>${escapeStayHtml(item.area)}, ${escapeStayHtml(item.city)}`).openPopup();
      return;
    } catch (e) {
      console.warn("Detail map init failed:", e);
    }
  }
  el.innerHTML = `<div class="w-full h-full flex flex-col items-center justify-center p-6 text-center text-xs text-slate-500"><p class="font-semibold text-slate-700 dark:text-slate-200">${escapeStayHtml(item.area)}, ${escapeStayHtml(item.city)}</p><p class="mt-1">Coordinates: ${coords[0].toFixed(4)}, ${coords[1].toFixed(4)}</p></div>`;
}

async function connectWithHostFromDetail(hostId) {
  if (typeof requireLogin === "function" && !requireLogin("connect")) return;
  const btn = document.getElementById("detail-connect-host-btn");
  if (!btn || typeof sendConnectionRequest !== "function") return;
  const prevHtml = btn.innerHTML;
  // Optimistic update
  btn.disabled = true;
  btn.innerHTML = `<span>Pending</span>`;
  try {
    await sendConnectionRequest(hostId);
    notify("Connection request sent!", "success");
  } catch (err) {
    if (err && err.status === 409) {
      btn.innerHTML = `<span>Connected / Pending</span>`;
    } else {
      // Rollback on failure
      btn.innerHTML = prevHtml;
      btn.disabled = false;
      notify(err?.message || "Could not send request. Please try again.", "error");
    }
  }
}

/**
 * Visually highlights a pin on the mock map.
 * @function highlightMapPin
 * @param {string} id - Listing ID
 * @returns {void}
 */
function highlightMapPin(id) {
  window.location.href = `detail.html?id=${id}`;
}

/**
 * Saves or removes a PG listing from user's shortlist via backend API.
 * @async
 * @function toggleSavePG
 * @param {string} pgId - Listing unique identifier
 * @param {Event} [event] - Optional click event
 * @returns {Promise<void>}
 */
async function toggleSavePG(pgId, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }

  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  const index = StayState.savedPGs.indexOf(pgId);
  const wasSaved = index > -1;

  try {
    if (wasSaved) {
      if (typeof unsavePG === "function") await unsavePG(pgId);
      StayState.savedPGs = StayState.savedPGs.filter((id) => id !== pgId);
      notify("Removed from saved stays.", "info");
    } else {
      if (typeof savePG === "function") await savePG(pgId);
      StayState.savedPGs.push(pgId);
      notify("Saved to your shortlist!", "success");
    }

    if (document.getElementById("browse-listings-grid")) {
      renderPGListings();
    }
    if (StayState.activeDetailPG && StayState.activeDetailPG.id === pgId && document.getElementById("pg-detail-container")) {
      renderDetailView(StayState.activeDetailPG);
    }
  } catch (err) {
    console.error("Failed to toggle saved PG:", err);
  }
}

// =========================================================================
// 6. SINGLE PG DETAIL PAGE
// =========================================================================

/**
 * Initializes PG detail view on stay/detail.html.
 * Parses ID from URL parameters, fetches listing, and renders overview.
 * @async
 * @function initDetailPage
 * @returns {Promise<void>}
 */
async function initDetailPage() {
  const container = document.getElementById("pg-detail-container");
  if (!container) return;

  const urlParams = new URLSearchParams(window.location.search);
  const pgId = urlParams.get("id");

  if (!pgId) {
    container.innerHTML = `
      <div class="py-20 text-center card p-10 max-w-xl mx-auto my-12">
        <h2 class="font-heading font-bold text-xl text-slate-900 dark:text-white">No Listing Selected</h2>
        <p class="text-sm text-slate-500 mt-2 mb-6">Pick a PG or shared flat from our verified catalog.</p>
        <a href="browse.html" class="btn btn-primary text-sm py-2 px-5">Browse All Stays</a>
      </div>
    `;
    return;
  }

  try {
    let authUser = null;
    if (typeof fetchCurrentAuthUser === "function") {
      authUser = await fetchCurrentAuthUser();
    }
    if (authUser && typeof getSavedPGs === "function") {
      try {
        const saved = await getSavedPGs();
        StayState.savedPGs = (Array.isArray(saved) ? saved : []).map((p) => p.id);
      } catch (e) {}
    }

    const rawItem = await getPGById(pgId);
    if (!rawItem) {
      container.innerHTML = `
        <div class="py-20 text-center card p-10 max-w-xl mx-auto my-12">
          <h2 class="font-heading font-bold text-xl text-slate-900 dark:text-white">Listing Not Found</h2>
          <p class="text-sm text-slate-500 mt-2 mb-6">This property listing may have expired or been removed.</p>
          <a href="browse.html" class="btn btn-primary text-sm py-2 px-5">Browse All Stays</a>
        </div>
      `;
      return;
    }

    const item = normalizePG(rawItem);
    StayState.activeDetailPG = item;
    renderDetailView(item);
  } catch (err) {
    console.error("Failed to render detail page", err);
    container.innerHTML = renderStayErrorCard("Failed to load listing details. Please try again.", "initDetailPage");
    if (typeof lucide !== "undefined") lucide.createIcons();
  }
}

/**
 * Renders full PG listing details: photos, amenities, house rules, and rent breakdown.
 * @function renderDetailView
 * @param {Object} item - Detailed PG listing object
 * @returns {void}
 */
function renderDetailView(item) {
  const container = document.getElementById("pg-detail-container");
  if (!container) return;

  const isSaved = StayState.savedPGs.includes(item.id);
  const images = item.images || [
    "https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?w=800",
    "https://images.unsplash.com/photo-1598928506311-c55ded91a20c?w=800",
    "https://images.unsplash.com/photo-1586023492125-27b2c045efd7?w=800",
    "https://images.unsplash.com/photo-1513694203232-719a280e022f?w=800"
  ];

  const breakdown = item.rentBreakdown || {
    baseRent: item.rent || 12000,
    maintenance: 1500,
    electricity: "Sub-meter as per usage",
    securityDeposit: item.deposit || 12000,
    brokerage: 0
  };

  const totalFirstMonth = (Number(breakdown.baseRent) || 0) + (Number(breakdown.maintenance) || 0) + (Number(breakdown.securityDeposit) || 0);

  const amenitiesHtml = (item.amenities || []).map(amen => `
    <div class="flex items-center gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800">
      <div class="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center flex-shrink-0">
        <i data-lucide="check" class="w-4 h-4"></i>
      </div>
      <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">${amen}</span>
    </div>
  `).join("");

  container.innerHTML = `
    <!-- Top Breadcrumbs -->
    <div class="flex items-center gap-2 text-xs text-slate-500 mb-6">
      <a href="../index.html" class="hover:text-indigo-600">Home</a>
      <span>/</span>
      <a href="browse.html" class="hover:text-indigo-600">Stay</a>
      <span>/</span>
      <span class="text-slate-800 dark:text-slate-200 font-semibold truncate">${item.title}</span>
    </div>

    <!-- Title & Action Bar -->
    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
      <div>
        <div class="flex flex-wrap items-center gap-2 mb-2">
          ${item.isVerified ? `<span class="badge verified text-xs"><i data-lucide="shield-check" class="w-3.5 h-3.5 mr-1"></i>Verified Stay</span>` : `<span class="badge bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs">Pending Verification</span>`}
          ${item.isDemoData ? `<span class="badge bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold"><i data-lucide="info" class="w-3.5 h-3.5 mr-1"></i>Demo Data</span>` : ''}
          <span class="badge bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-xs">
            ${escapeStayHtml(item.roomType || item.type)}
          </span>
          <span class="badge bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs capitalize">
            ${escapeStayHtml(item.gender)}
          </span>
        </div>
        ${item.isDemoData ? `
          <div class="mb-3 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <i data-lucide="alert-circle" class="w-4 h-4 shrink-0 mt-0.5 text-amber-600"></i>
            <span><strong>Curated Demo Preview:</strong> This listing is sample data for previewing search, maps, and filters — not a live rental offer. Explore <a href="roommate-match.html" class="underline font-semibold">real roommate profiles</a> or <a href="../community.html" class="underline font-semibold">communities</a> to connect with members.</span>
          </div>
        ` : ''}
        <h1 class="font-heading font-bold text-2xl sm:text-3xl lg:text-4xl text-slate-900 dark:text-white leading-tight">
          ${item.title}
        </h1>
        <p class="text-sm text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-1">
          <i data-lucide="map-pin" class="w-4 h-4 text-slate-400 flex-shrink-0"></i>
          <span>${item.fullAddress || `${item.area}, ${item.city}`}</span>
          ${item.metroDistance ? `<span class="text-slate-300 dark:text-slate-700">•</span><span class="text-indigo-600 dark:text-indigo-400 font-medium">${item.metroDistance}</span>` : ''}
        </p>
      </div>

      <div class="flex items-center gap-2 flex-shrink-0">
        <button 
          type="button" 
          onclick="if(requireLogin('save')) { toggleSavePG('${item.id}'); }"
          class="btn btn-ghost text-xs py-2.5 px-4 rounded-xl flex items-center gap-2">
          <i data-lucide="heart" class="w-4 h-4 ${isSaved ? 'fill-rose-500 text-rose-500' : ''}"></i>
          <span>${isSaved ? 'Saved' : 'Shortlist'}</span>
        </button>
        <button 
          type="button" 
          onclick="shareListing('${item.title}')"
          class="btn btn-ghost text-xs py-2.5 px-3 rounded-xl flex items-center justify-center">
          <i data-lucide="share-2" class="w-4 h-4"></i>
        </button>
      </div>
    </div>

    <!-- Photo Gallery Grid -->
    <div class="grid grid-cols-1 md:grid-cols-4 gap-3 rounded-3xl overflow-hidden mb-10 shadow-sm border border-slate-200 dark:border-slate-800">
      <div class="md:col-span-2 md:row-span-2 h-72 sm:h-96 relative group cursor-pointer" onclick="openPhotoViewer(0)">
        <img id="detail-active-img" src="${images[0]}" alt="${item.title}" loading="lazy" class="w-full h-full object-cover" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?w=800';" decoding="async">
        <div class="absolute inset-0 bg-black/10 group-hover:bg-black/0 transition-colors"></div>
      </div>
      ${images.slice(1, 4).map((img, idx) => `
        <div class="h-36 sm:h-48 relative group cursor-pointer" onclick="openPhotoViewer(${idx + 1})">
          <img src="${img}" alt="${item.title}" loading="lazy" class="w-full h-full object-cover" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?w=800';" decoding="async">
          <div class="absolute inset-0 bg-black/15 group-hover:bg-black/0 transition-colors"></div>
        </div>
      `).join('')}
    </div>

    <!-- Main Content & Sticky Rent Card Split -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start mb-16">
      
      <!-- Left 7 Cols: Overview, Amenities, Rules, Host -->
      <div class="lg:col-span-7 space-y-8">
        
        <!-- About Property -->
        <div class="card p-6 sm:p-7">
          <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white mb-3">About this Stay</h2>
          <p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            ${item.description || item.tagline}
          </p>
          <div class="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-6 text-xs text-slate-500">
            <div>
              <span class="block text-slate-400">Rating</span>
              <span class="font-bold text-slate-900 dark:text-white text-sm flex items-center gap-1 mt-0.5">
                <i data-lucide="star" class="w-4 h-4 fill-amber-400 text-amber-400"></i>
                ${item.rating || 4.8} (${item.reviewsCount || 24} student reviews)
              </span>
            </div>
            <div>
              <span class="block text-slate-400">Brokerage</span>
              <span class="font-bold text-emerald-600 dark:text-emerald-400 text-sm mt-0.5">₹0 Guarantee</span>
            </div>
          </div>
        </div>

        <!-- Amenities -->
        <div class="card p-6 sm:p-7">
          <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white mb-4">What this stay offers</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            ${amenitiesHtml}
          </div>
        </div>

        <!-- House Rules -->
        <div class="card p-6 sm:p-7">
          <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white mb-4">House Rules & Policies</h2>
          <div class="space-y-3 text-xs">
            <div class="flex items-start gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <i data-lucide="clock" class="w-4 h-4 text-indigo-500 flex-shrink-0 mt-0.5"></i>
              <div>
                <p class="font-bold text-slate-900 dark:text-white">Curfew / Entry Timings</p>
                <p class="text-slate-500 mt-0.5">${item.rules?.curfew || 'No curfew'}</p>
              </div>
            </div>

            <div class="flex items-start gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <i data-lucide="users" class="w-4 h-4 text-indigo-500 flex-shrink-0 mt-0.5"></i>
              <div>
                <p class="font-bold text-slate-900 dark:text-white">Visitors Policy</p>
                <p class="text-slate-500 mt-0.5">${item.rules?.visitors || 'Visitors allowed in common areas'}</p>
              </div>
            </div>

            <div class="flex items-start gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <i data-lucide="utensils" class="w-4 h-4 text-indigo-500 flex-shrink-0 mt-0.5"></i>
              <div>
                <p class="font-bold text-slate-900 dark:text-white">Food & Mess Rules</p>
                <p class="text-slate-500 mt-0.5">${item.rules?.foodPolicy || 'Homestyle hygienic meals'}</p>
              </div>
            </div>

            <div class="flex items-start gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <i data-lucide="wind" class="w-4 h-4 text-indigo-500 flex-shrink-0 mt-0.5"></i>
              <div>
                <p class="font-bold text-slate-900 dark:text-white">Smoking & Pet Policy</p>
                <p class="text-slate-500 mt-0.5">${item.rules?.smoking || 'Designated outdoor zone only'} · ${item.rules?.pets || 'Pets policy as per host'}</p>
              </div>
            </div>
          </div>
        </div>

        <!-- Location Map -->
        <div class="card p-6 sm:p-7">
          <div class="flex items-center justify-between mb-3">
            <h2 class="font-heading font-bold text-lg text-slate-900 dark:text-white">Location & Neighborhood</h2>
            <span class="text-[11px] text-slate-500">Source: ${escapeStayHtml(item.dataSource || (item.isDemoData ? 'curated_seed' : 'user_submitted'))}</span>
          </div>
          <div id="detail-leaflet-map" class="w-full h-64 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800"></div>
          ${Array.isArray(item.nearbyColleges) && item.nearbyColleges.length > 0 ? `<p class="text-xs text-slate-500 mt-3"><strong>Nearby:</strong> ${item.nearbyColleges.map(c => escapeStayHtml(c)).join(' · ')}</p>` : ''}
        </div>

        <!-- Host Card -->
        <div class="card p-6 sm:p-7 flex flex-col gap-4">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div class="flex items-center gap-4 min-w-0">
              ${item.host?.id ? `<a href="../user.html?id=${encodeURIComponent(item.host.id)}" class="shrink-0">` : ''}
              <div class="w-14 h-14 rounded-2xl bg-indigo-600 text-white font-heading font-bold text-xl flex items-center justify-center flex-shrink-0 overflow-hidden">
                ${(item.host?.name || 'H').charAt(0)}
              </div>
              ${item.host?.id ? `</a>` : ''}
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  ${item.host?.id
                    ? `<a href="../user.html?id=${encodeURIComponent(item.host.id)}" class="font-heading font-bold text-base text-slate-900 dark:text-white hover:text-indigo-600 truncate">${escapeStayHtml(item.host?.name || 'Property Host')}</a>`
                    : `<h3 class="font-heading font-bold text-base text-slate-900 dark:text-white truncate">${escapeStayHtml(item.host?.name || 'Property Host')}</h3>`}
                  ${item.host?.badge === 'Verified' ? `<span class="badge verified text-[10px]">Verified</span>` : ''}
                  ${item.isDemoData ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800">Demo Host</span>` : ''}
                </div>
                <p class="text-xs text-slate-500 mt-0.5">${escapeStayHtml(formatRoleLabelSafe(item.host?.role))} · Responds ${escapeStayHtml(item.host?.responseRate || 'within an hour')}</p>
              </div>
            </div>
            <button type="button" onclick="if(requireLogin('visit')) { openScheduleVisitModal(); }" class="btn btn-secondary text-xs py-2 px-4 rounded-xl flex items-center gap-1.5 flex-shrink-0">
              <i data-lucide="calendar" class="w-4 h-4"></i>
              <span>Schedule Free Visit</span>
            </button>
          </div>
          ${item.host?.id && (!window.__currentUser || window.__currentUser.id !== item.host.id) ? `
            <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <a href="../user.html?id=${encodeURIComponent(item.host.id)}" class="btn btn-ghost text-xs py-2 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1.5">
                <i data-lucide="user" class="w-3.5 h-3.5"></i><span>View Profile</span>
              </a>
              <button type="button" id="detail-connect-host-btn" onclick="connectWithHostFromDetail('${escapeStayHtml(item.host.id)}')" class="btn btn-primary text-xs py-2 px-3.5 rounded-xl inline-flex items-center gap-1.5">
                <i data-lucide="user-plus" class="w-3.5 h-3.5"></i><span>Connect</span>
              </button>
              <button type="button" onclick="if(requireLogin('chat')) { openHostChatModal(); }" class="btn btn-ghost text-xs py-2 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1.5">
                <i data-lucide="message-circle" class="w-3.5 h-3.5"></i><span>Message</span>
              </button>
            </div>
          ` : ''}
        </div>

      </div>

      <!-- Right 5 Cols: Sticky Rent Breakdown & Direct Connect -->
      <div class="lg:col-span-5 sticky top-24 space-y-6">
        
        <!-- Rent Breakdown Card -->
        <div class="card p-6 sm:p-7 shadow-xl border-2 border-indigo-500/20">
          <div class="flex items-baseline justify-between mb-4">
            <div>
              <span class="font-heading font-bold text-3xl text-slate-900 dark:text-white">${item.displayRent || formatINR(item.rent)}</span>
              <span class="text-xs text-slate-500 font-medium">/ month</span>
            </div>
            <span class="badge verified">No Brokerage</span>
          </div>

          <!-- Breakdown Line Items -->
          <div class="space-y-2.5 py-4 border-y border-slate-100 dark:border-slate-800 text-xs">
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Base Room Rent</span>
              <span class="font-semibold text-slate-900 dark:text-white">${formatINR(breakdown.baseRent)}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Maintenance & Wi-Fi</span>
              <span class="font-semibold text-slate-900 dark:text-white">${formatINR(breakdown.maintenance)}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Electricity Policy</span>
              <span class="font-semibold text-slate-900 dark:text-white">${breakdown.electricity}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Refundable Security Deposit</span>
              <span class="font-semibold text-slate-900 dark:text-white">${formatINR(breakdown.securityDeposit)}</span>
            </div>
            <div class="flex justify-between text-emerald-600 dark:text-emerald-400 font-medium">
              <span>Brokerage Fee</span>
              <span>₹0 FREE</span>
            </div>
          </div>

          <!-- Total Move-in calculation -->
          <div class="flex items-center justify-between pt-4 mb-6">
            <div>
              <p class="text-xs font-semibold text-slate-900 dark:text-white">Estimated Move-In Total</p>
              <p class="text-[11px] text-slate-400">Rent + 1st Mo Deposit</p>
            </div>
            <p class="font-heading font-bold text-xl text-indigo-600 dark:text-indigo-400">${formatINR(totalFirstMonth)}</p>
          </div>

          <!-- Action CTAs -->
          <div class="space-y-2.5">
            <button 
              type="button" 
              onclick="if(requireLogin('visit')) { openScheduleVisitModal(); }" 
              class="w-full btn btn-primary text-sm py-3 rounded-2xl font-bold flex items-center justify-center gap-2 shadow-lg">
              <i data-lucide="calendar" class="w-4 h-4"></i>
              <span>Book a Free Visit</span>
            </button>
            <button 
              type="button" 
              onclick="if(requireLogin('chat')) { openHostChatModal(); }" 
              class="w-full btn btn-ghost text-xs py-2.5 rounded-2xl flex items-center justify-center gap-2">
              <i data-lucide="message-square" class="w-4 h-4"></i>
              <span>Direct Chat with Host</span>
            </button>
          </div>

          <p class="text-center text-[11px] text-slate-400 mt-3">
            🔒 100% Deposit Refund Guarantee through JhoomRahi Escrow
          </p>
        </div>

        <!-- Compatibility Check Widget -->
        <div class="card p-5 bg-gradient-to-br from-lime-500/10 via-transparent to-indigo-500/10 border border-lime-500/20">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-lime-500 text-slate-950 flex items-center justify-center font-bold">
              <i data-lucide="sparkles" class="w-5 h-5"></i>
            </div>
            <div class="flex-1">
              <h4 class="font-heading font-bold text-xs text-slate-900 dark:text-white">Lifestyle Compatibility Score</h4>
              <p class="text-[11px] text-slate-500">Based on students in ${item.area}</p>
            </div>
            <span class="font-heading font-bold text-lg text-lime-600 dark:text-lime-400">${item.matchScore || 94}%</span>
          </div>
        </div>

      </div>

    </div>
  `;

  if (typeof lucide !== "undefined") lucide.createIcons();
}

/**
 * Opens fullscreen photo lightbox viewer starting at specified image index.
 * @function openPhotoViewer
 * @param {number} idx - Image index to display
 * @returns {void}
 */
function openPhotoViewer(idx) {
  const item = StayState.activeDetailPG;
  if (!item || !item.images) return;
  const mainImg = document.getElementById("detail-active-img");
  if (mainImg && item.images[idx]) {
    mainImg.src = item.images[idx];
    notify(`Viewing photo ${idx + 1} of ${item.images.length}`, "info");
  }
}

/**
 * Shares listing via native Web Share API or copies URL to clipboard.
 * @function shareListing
 * @param {string} title - Property title
 * @returns {void}
 */
function shareListing(title) {
  if (navigator.share) {
    navigator.share({
      title: `${title} on JhoomRahi`,
      url: window.location.href
    }).catch(() => {});
  } else {
    navigator.clipboard?.writeText(window.location.href);
    notify("Listing URL copied to clipboard!", "success");
  }
}

// =========================================================================
// 7. VISIT & INQUIRY MODALS
// =========================================================================

/**
 * Opens the schedule physical visit / site inspection modal.
 * @function openScheduleVisitModal
 * @returns {void}
 */
function openScheduleVisitModal() {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }
  const modal = document.getElementById("schedule-modal");
  if (!modal) return;
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.style.overflow = "hidden";
}

/**
 * Closes the schedule visit modal.
 * @function closeScheduleVisitModal
 * @returns {void}
 */
function closeScheduleVisitModal() {
  const modal = document.getElementById("schedule-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.style.overflow = "";
}

/**
 * Submits visit schedule form, persists inquiry to localStorage, and alerts user.
 * @function submitScheduleVisit
 * @param {Event} e - Form submit event
 * @returns {void}
 */
function submitScheduleVisit(e) {
  if (e) e.preventDefault();
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }
  closeScheduleVisitModal();
  notify("Visit booking API coming soon — use Direct Chat with Host to confirm your visit slot!", "info");
}

/**
 * Opens direct message dialog to inquire with property host.
 * @function openHostChatModal
 * @returns {void}
 */
function openHostChatModal() {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }
  const modal = document.getElementById("chat-modal");
  if (!modal) return;
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.style.overflow = "hidden";
}

/**
 * Closes property host message modal.
 * @function closeHostChatModal
 * @returns {void}
 */
function closeHostChatModal() {
  const modal = document.getElementById("chat-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.style.overflow = "";
}

/**
 * Dispatches initial chat inquiry to property host and redirects to chat hub.
 * @function sendHostMessage
 * @param {Event} e - Form submit event
 * @returns {void}
 */
async function sendHostMessage(e) {
  if (e) e.preventDefault();
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }
  const msgInput = document.getElementById("host-chat-input");
  const msg = msgInput ? msgInput.value.trim() : "";
  if (!msg) {
    notify("Please enter a question for the host.", "warning");
    return;
  }

  const ownerId = StayState.activeDetailPG?.ownerId || StayState.activeDetailPG?.host?.id;
  if (!ownerId || typeof createChat !== "function") {
    closeHostChatModal();
    notify("Opening in-app chat...", "info");
    window.location.href = "../chat.html";
    return;
  }

  if (window.__currentUser && ownerId === window.__currentUser.id) {
    closeHostChatModal();
    notify("This is your own listing!", "info");
    return;
  }

  try {
    const chat = await createChat({
      participantId: ownerId,
      contextTag: `Stay • ${StayState.activeDetailPG?.title || "PG Inquiry"}`
    });
    if (chat && chat.id && typeof sendChatMessage === "function") {
      await sendChatMessage(chat.id, { text: msg, type: "TEXT" });
      closeHostChatModal();
      window.location.href = `../chat.html?id=${encodeURIComponent(chat.id)}`;
      return;
    }
    closeHostChatModal();
    window.location.href = "../chat.html";
  } catch (err) {
    console.error("Failed to send host inquiry:", err);
  }
}

// =========================================================================
// 8. MULTI-STEP FORM: POST A LISTING (POST.HTML)
// =========================================================================

let postStep = 1;

/**
 * Initializes multi-step PG posting wizard on stay/post.html.
 * @function initPostPage
 * @returns {void}
 */
async function initPostPage() {
  const form = document.getElementById("post-listing-form");
  if (!form) return;

  renderPostStep(1);
  setupPostLivePreview();
  setupStayImageUpload();

  if (typeof fetchCurrentAuthUser === "function") {
    try {
      const user = await fetchCurrentAuthUser();
      const hostNameInput = document.getElementById("post-host-name");
      if (user && hostNameInput && !hostNameInput.value) {
        hostNameInput.value = user.name || "";
      }
    } catch (e) {}
  }
}

function setupStayImageUpload() {
  const fileInput = document.getElementById("post-image");
  const nameLabel = document.getElementById("post-image-name");
  const clearBtn = document.getElementById("post-image-clear");
  const previewImg = document.getElementById("preview-image");

  if (!fileInput) return;

  fileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      if (nameLabel) nameLabel.textContent = "Processing image...";
      const base64 = await readImageFileAsBase64(file);
      StayState.uploadedPgImageBase64 = base64;
      if (nameLabel) nameLabel.textContent = file.name;
      if (clearBtn) clearBtn.classList.remove("hidden");
      if (previewImg) previewImg.src = base64;
    } catch (err) {
      notify(err.message || "Could not load selected image.", "error");
      fileInput.value = "";
      StayState.uploadedPgImageBase64 = null;
      if (nameLabel) nameLabel.textContent = "PNG, JPG or WEBP up to 10MB";
      if (clearBtn) clearBtn.classList.add("hidden");
    }
  });
}

function clearStayImageUpload() {
  const fileInput = document.getElementById("post-image");
  const nameLabel = document.getElementById("post-image-name");
  const clearBtn = document.getElementById("post-image-clear");
  const previewImg = document.getElementById("preview-image");

  StayState.uploadedPgImageBase64 = null;
  if (fileInput) fileInput.value = "";
  if (nameLabel) nameLabel.textContent = "PNG, JPG or WEBP up to 10MB";
  if (clearBtn) clearBtn.classList.add("hidden");
  if (previewImg) previewImg.src = DEFAULT_PG_IMAGE;
}

/**
 * Renders active step in the listing post wizard.
 * @function renderPostStep
 * @param {number} step - Step index (1-3)
 * @returns {void}
 */
function renderPostStep(step) {
  postStep = step;
  for (let s = 1; s <= 4; s++) {
    const el = document.getElementById(`post-step-${s}`);
    const indicator = document.getElementById(`step-indicator-${s}`);
    if (el) {
      if (s === step) el.classList.remove("hidden");
      else el.classList.add("hidden");
    }
    if (indicator) {
      if (s < step) {
        indicator.className = "w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center text-xs font-bold";
        indicator.innerHTML = "✓";
      } else if (s === step) {
        indicator.className = "w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center text-xs font-bold ring-4 ring-indigo-500/20";
        indicator.innerHTML = s;
      } else {
        indicator.className = "w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-500 flex items-center justify-center text-xs font-bold";
        indicator.innerHTML = s;
      }
    }
  }

  const prevBtn = document.getElementById("post-prev-btn");
  const nextBtn = document.getElementById("post-next-btn");
  if (prevBtn) {
    if (step === 1) prevBtn.classList.add("invisible");
    else prevBtn.classList.remove("invisible");
  }
  if (nextBtn) {
    nextBtn.textContent = step === 4 ? "Publish Listing 🚀" : "Next Step →";
  }

  updateLivePreview();
}

/**
 * Advances to next step in post wizard after validating required inputs.
 * @function handlePostNext
 * @returns {void}
 */
function handlePostNext() {
  // Validate current step
  if (postStep === 1) {
    const title = document.getElementById("post-title")?.value.trim();
    const city = document.getElementById("post-city")?.value;
    const area = document.getElementById("post-area")?.value.trim();
    if (!title || !city || !area) {
      notify("Please fill in Title, City, and Locality.", "warning");
      return;
    }
  } else if (postStep === 2) {
    const rent = document.getElementById("post-rent")?.value;
    if (!rent || isNaN(rent) || Number(rent) < 1000) {
      notify("Please enter a valid monthly rent amount.", "warning");
      return;
    }
  }

  if (postStep < 4) {
    renderPostStep(postStep + 1);
  } else {
    publishListing();
  }
}

/**
 * Navigates to previous step in post wizard.
 * @function handlePostPrev
 * @returns {void}
 */
function handlePostPrev() {
  if (postStep > 1) {
    renderPostStep(postStep - 1);
  }
}

/**
 * Binds input listeners on listing creation form to update preview card in real-time.
 * @function setupPostLivePreview
 * @returns {void}
 */
function setupPostLivePreview() {
  const inputs = [
    "post-title", "post-city", "post-area", "post-rent", "post-type", "post-gender", "post-desc"
  ];
  inputs.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("input", updateLivePreview);
  });
}

/**
 * Updates DOM of live preview card from post form values.
 * @function updateLivePreview
 * @returns {void}
 */
function updateLivePreview() {
  const previewTitle = document.getElementById("preview-title");
  const previewLocation = document.getElementById("preview-location");
  const previewRent = document.getElementById("preview-rent");
  const previewType = document.getElementById("preview-type");

  const title = document.getElementById("post-title")?.value.trim() || "Modern Co-Living Suite";
  const city = document.getElementById("post-city")?.value || "Bengaluru";
  const area = document.getElementById("post-area")?.value.trim() || "HSR Layout";
  const rent = document.getElementById("post-rent")?.value || 12000;
  const type = document.getElementById("post-type")?.value || "PG / Co-Living";

  if (previewTitle) previewTitle.textContent = title;
  if (previewLocation) previewLocation.textContent = `${area}, ${city}`;
  if (previewRent) previewRent.textContent = formatINR(rent) + "/mo";
  if (previewType) previewType.textContent = type;
}

/**
 * Validates, serializes, and saves new PG listing to jhoomrahi_user_listings in localStorage.
 * @function publishListing
 * @returns {void}
 */
async function publishListing() {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  const title = document.getElementById("post-title")?.value.trim();
  const city = document.getElementById("post-city")?.value;
  const area = document.getElementById("post-area")?.value.trim();
  const rent = parseInt(document.getElementById("post-rent")?.value || "0", 10);
  const deposit = parseInt(document.getElementById("post-deposit")?.value || String(rent), 10);
  const type = document.getElementById("post-type")?.value || "PG / Co-Living";
  const gender = String(document.getElementById("post-gender")?.value || "UNISEX").toUpperCase();
  const description = document.getElementById("post-desc")?.value.trim();
  const checkedAmens = Array.from(document.querySelectorAll("input[name='post-amenities']:checked")).map(el => el.value);

  if (!title || title.length < 5) {
    notify("Listing headline must be at least 5 characters.", "warning");
    return;
  }
  if (!city || !area || area.length < 2) {
    notify("Please provide a valid city and locality.", "warning");
    return;
  }
  if (!rent || rent <= 0) {
    notify("Please enter a valid positive monthly rent.", "warning");
    return;
  }

  const nextBtn = document.getElementById("post-next-btn");
  const origText = nextBtn ? nextBtn.textContent : "Publish Listing 🚀";
  if (nextBtn) {
    nextBtn.disabled = true;
    nextBtn.textContent = "Publishing...";
  }

  const payload = {
    title,
    tagline: `Zero brokerage ${type} in ${area}`,
    type,
    gender: ["UNISEX", "MALE", "FEMALE"].includes(gender) ? gender : "UNISEX",
    city,
    area,
    fullAddress: `${area}, ${city}`,
    rent,
    deposit: Number.isNaN(deposit) ? rent : Math.max(0, deposit),
    amenities: checkedAmens.length ? checkedAmens : ["High-Speed Wi-Fi", "Power Backup"],
    images: StayState.uploadedPgImageBase64
      ? [StayState.uploadedPgImageBase64]
      : [DEFAULT_PG_IMAGE]
  };

  if (description) payload.description = description;

  try {
    const createdPG = await createPG(payload);
    if (!createdPG || !createdPG.id) {
      throw new Error("Server did not return a valid listing ID.");
    }

    if (typeof confetti === "function") {
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.5 } });
    }

    const detailUrl = `detail.html?id=${encodeURIComponent(createdPG.id)}`;
    const successModal = document.getElementById("post-success-modal");
    if (successModal) {
      successModal.classList.remove("hidden");
      successModal.classList.add("flex");
      const viewBtn = document.getElementById("view-published-btn");
      if (viewBtn) viewBtn.href = detailUrl;
    } else {
      notify("Listing published successfully!", "success");
      setTimeout(() => {
        window.location.href = detailUrl;
      }, 900);
    }
  } catch (err) {
    console.error("Failed to publish listing:", err);
  } finally {
    if (nextBtn) {
      nextBtn.disabled = false;
      nextBtn.textContent = origText;
    }
  }
}

// Utility debounce
/**
 * Delays function execution until specified debounce threshold has elapsed.
 * @function debounce
 * @param {Function} fn - Target function
 * @param {number} [wait=200] - Wait threshold in ms
 * @returns {Function}
 */
function debounce(fn, wait = 200) {
  let timer;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

// =========================================================================
// 9. AUTOMATIC DOM READY ROUTING
// =========================================================================

document.addEventListener("DOMContentLoaded", () => {
  // Identify page by unique container
  if (document.getElementById("roommates-grid")) {
    initRoommateMatchPage();
  } else if (document.getElementById("browse-listings-grid")) {
    initBrowsePage();
  } else if (document.getElementById("pg-detail-container")) {
    initDetailPage();
  } else if (document.getElementById("post-listing-form")) {
    initPostPage();
  }
});
