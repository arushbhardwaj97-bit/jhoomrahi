/**
 * JhoomRahi — Dashboard, Chat & Community Logic
 * Phase 5 Foundation
 * 
 * Provides reactive data binding and event handlers for:
 * 1. Post-login Dashboard hub (Personalized stats, 3 pillars, near-you recommendations)
 * 2. In-App Chat (WhatsApp/Instagram style inbox + thread, PII regex blocker, Masked Call)
 * 3. Community Hub (College/City social feed, group join toggles, post interactions)
 */

/* ========================================================================= */
/* 1. SECURE PII REGEX PATTERNS & RED WARNING TOAST                          */
/* ========================================================================= */

// Catches 10-digit Indian numbers (with optional +91/91/0 & separators) + 10-digit generic formatted numbers
const INDIAN_PHONE_REGEX = /(?:^|[^\d])(?:\+?91[\s.-]?|0)?[6-9](?:[\s.-]?\d){9}(?=$|[^\d])/;
const GENERIC_PHONE_REGEX = /(?:^|[^\d])(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?=$|[^\d])/;

/**
 * HTML escape utility to strictly protect against XSS injection
 * @param {string} str 
 * @returns {string}
 */
function escapeHTML(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Checks if input text contains an Indian mobile number or external contact pattern
 * @param {string} text 
 * @returns {boolean}
 */
function containsPhonePII(text) {
  if (!text) return false;
  const trimmed = String(text).trim();
  return INDIAN_PHONE_REGEX.test(trimmed) || GENERIC_PHONE_REGEX.test(trimmed);
}

/**
 * Displays a high-contrast RED warning toast for safety / PII violations
 * @param {string} message 
 */
function showRedWarningToast(message = "⚠️ Number share not allowed for security reasons!") {
  let toastContainer = document.getElementById("toast-container");
  if (!toastContainer) {
    toastContainer = document.createElement("div");
    toastContainer.id = "toast-container";
    toastContainer.className = "fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none";
    document.body.appendChild(toastContainer);
  }

  const toast = document.createElement("div");
  toast.className = "toast show pointer-events-auto flex items-start gap-3 bg-rose-50 dark:bg-rose-950/90 border-2 border-rose-500/60 text-rose-900 dark:text-rose-100 px-4 py-3 rounded-2xl shadow-2xl text-sm font-semibold transition-all duration-300 max-w-md animate-shake";
  
  toast.innerHTML = `
    <div class="w-6 h-6 rounded-full bg-rose-500 text-white flex items-center justify-center flex-shrink-0 mt-0.5">
      <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>
    </div>
    <div class="flex-1">
      <p class="font-bold text-rose-700 dark:text-rose-300 leading-tight">Safety & Privacy Shield</p>
      <p class="text-xs text-rose-800 dark:text-rose-200 mt-0.5 leading-relaxed">${escapeHTML(message)}</p>
    </div>
  `;

  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.remove("show");
    toast.classList.add("opacity-0", "translate-y-4");
    setTimeout(() => toast.remove(), 350);
  }, 4500);
}

/**
 * Triggers simulated Masked Call with secure bridge notification
 * @param {string} contactName 
 */
function triggerMaskedCallBridge(contactName = "User") {
  if (typeof showToast === "function") {
    showToast(`Connecting securely to ${contactName} via JhoomRahi Masked Bridge... (No numbers exchanged)`, "success");
  }
}


/* ========================================================================= */
/* 2. DASHBOARD PAGE CONTROLLER                                              */
/* ========================================================================= */

/**
 * Alpine.js state controller for the main user dashboard (dashboard.html).
 * Manages user profile hydration, gamified streak badges, dynamic time-of-day
 * greeting, metric counters, and personalized recommendations across the three core pillars.
 *
 * @function dashboardApp
 * @returns {Object} Reactive Alpine.js dashboard model
 */
function dashboardApp() {
  return {
    currentUser: {
      name: "Member",
      firstName: "there",
      handle: "",
      role: "Member",
      city: "",
      avatar: "https://ui-avatars.com/api/?name=Member&background=6366f1&color=fff",
      verified: false,
      trustScore: 50,
      profileCompletion: 40
    },
    isLoadingDashboard: true,
    dashboardError: "",
    streakDays: 0,
    greeting: "Good evening",
    timeOfDayIcon: "sun",
    stats: {
      savedListings: 0,
      tripsJoined: 0,
      communitiesJoined: 0,
      connectionsCount: 0,
      pendingRequestsCount: 0,
      profileVisitsCount: 0,
      uniqueViewersCount: 0,
      trustScore: 50
    },
    unreadMessagesCount: 0,
    recentChats: [],
    nearYouStay: null,
    nearYouTrip: null,
    nearYouSpot: null,
    communityHighlights: [],

    showStreakToast() {
      if (typeof showToast === "function") {
        const msg = this.streakDays > 0
          ? `🔥 ${this.streakDays} Day Streak active! Message a friend daily to keep your streak alive.`
          : "🔥 Start a 1 Day Streak by sending your first message in Chat today!";
        showToast(msg, "warning");
      }
    },

    async init() {
      this.calculateGreeting();
      await this.loadDashboardData();
      if (window.lucide) window.lucide.createIcons();
    },

    calculateGreeting() {
      const hr = new Date().getHours();
      if (hr < 12) {
        this.greeting = "Good morning";
        this.timeOfDayIcon = "sun";
      } else if (hr < 17) {
        this.greeting = "Good afternoon";
        this.timeOfDayIcon = "sun";
      } else {
        this.greeting = "Good evening";
        this.timeOfDayIcon = "moon";
      }
    },

    async loadDashboardData() {
      this.isLoadingDashboard = true;
      this.dashboardError = "";
      try {
        // Hydrate real authenticated user via getCurrentUser / fetchCurrentAuthUser
        let authUser = null;
        try {
          if (typeof fetchCurrentAuthUser === "function") {
            authUser = await fetchCurrentAuthUser();
          } else if (typeof getCurrentUser === "function") {
            authUser = await getCurrentUser();
          }
        } catch (authErr) {
          authUser = window.__currentUser || null;
        }

        if (authUser) {
          const fullName = String(authUser.name || "Member").trim();
          const firstName = fullName.split(/\s+/)[0] || "there";
          const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName)}&background=6366f1&color=fff`;
          const roleLabel = typeof formatRoleLabel === "function"
            ? formatRoleLabel(authUser.role)
            : (authUser.role || "Member");
          const trust = typeof authUser.trustScore === "number" ? authUser.trustScore : 50;

          this.currentUser = {
            id: authUser.id,
            name: fullName,
            firstName,
            handle: authUser.email ? `@${authUser.email.split("@")[0]}` : "",
            role: roleLabel,
            city: authUser.city || "",
            avatar: authUser.avatar || fallbackAvatar,
            verified: Boolean(authUser.isVerified),
            trustScore: trust,
            profileCompletion: authUser.city && authUser.bio ? 85 : 50
          };
          this.stats.trustScore = trust;
          this.streakDays = typeof authUser.streakCount === "number" ? authUser.streakCount : 0;
        }

        if (authUser && typeof getSavedPGs === "function") {
          try {
            const savedPGs = await getSavedPGs();
            this.stats.savedListings = Array.isArray(savedPGs) ? savedPGs.length : 0;
          } catch (e) {
            this.stats.savedListings = 0;
          }
        } else {
          this.stats.savedListings = 0;
        }

        if (authUser && typeof getJoinedTrips === "function") {
          try {
            const joinedTrips = await getJoinedTrips();
            this.stats.tripsJoined = Array.isArray(joinedTrips) ? joinedTrips.length : 0;
          } catch (e) {
            this.stats.tripsJoined = 0;
          }
        } else {
          this.stats.tripsJoined = 0;
        }

        if (authUser && typeof getConnectionsWithMeta === "function") {
          try {
            const connRes = await getConnectionsWithMeta({ limit: 1 });
            this.stats.connectionsCount = connRes?.counts?.accepted ?? 0;
            this.stats.pendingRequestsCount = connRes?.counts?.pendingReceived ?? 0;
          } catch (e) {
            this.stats.connectionsCount = 0;
            this.stats.pendingRequestsCount = 0;
          }
        }

        if (authUser && typeof getMyProfileVisits === "function") {
          try {
            const visitRes = await getMyProfileVisits({ limit: 1 });
            this.stats.profileVisitsCount = visitRes?.totalVisits ?? 0;
            this.stats.uniqueViewersCount = visitRes?.uniqueViewers ?? 0;
          } catch (e) {
            this.stats.profileVisitsCount = 0;
            this.stats.uniqueViewersCount = 0;
          }
        }

        // Load real recent chats for authenticated user
        if (typeof getChats === "function") {
          try {
            const chats = await getChats();
            const currentId = authUser?.id || this.user?.id || null;
            this.recentChats = (Array.isArray(chats) ? chats : []).slice(0, 3).map((chat) => {
              const participants = Array.isArray(chat.participants) ? chat.participants : [];
              const other = participants.find((p) => p.id !== currentId) || participants[0] || null;
              const name = (chat.isGroup && chat.name)
                ? chat.name
                : (chat.name || other?.name || "JhoomRahi Member");
              const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=6366f1&color=fff`;
              const ts = chat.updatedAt || chat.lastMessageAt || chat.createdAt;
              const parsedDate = ts ? new Date(ts) : null;
              const timeLabel = parsedDate && !Number.isNaN(parsedDate.getTime())
                ? parsedDate.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true })
                : (chat.time || "Recent");
              const lastMsgText = typeof chat.lastMessage === "string"
                ? chat.lastMessage
                : (chat.lastMessage?.text || "Tap to open conversation");
              return {
                ...chat,
                name,
                avatar: chat.avatar || other?.avatar || fallbackAvatar,
                time: timeLabel,
                lastMessage: lastMsgText,
                unread: Number(chat.unread) || 0,
              };
            });
            this.unreadMessagesCount = this.recentChats.reduce((sum, c) => sum + (c.unread || 0), 0);
          } catch (chatErr) {
            this.recentChats = [];
            this.unreadMessagesCount = 0;
          }
        }

        // Clear mock Near You recommendations for fresh accounts
        this.nearYouStay = null;
        this.nearYouTrip = null;
        this.nearYouSpot = null;

        // Only display communities the user has actually joined
        if (typeof getCommunities === "function" && authUser) {
          try {
            const comms = await getCommunities();
            const joined = Array.isArray(comms)
              ? comms.filter((c) =>
                  Boolean(c.isJoined) ||
                  (Array.isArray(c.members) && c.members.some((m) => m.id === authUser.id))
                )
              : [];
            this.communityHighlights = joined.slice(0, 3);
            this.stats.communitiesJoined = joined.length;
          } catch (commErr) {
            this.communityHighlights = [];
            this.stats.communitiesJoined = 0;
          }
        } else {
          this.communityHighlights = [];
          this.stats.communitiesJoined = 0;
        }
      } catch (err) {
        console.error("Error loading dashboard data:", err);
        this.dashboardError = "Failed to load dashboard data. Please try again.";
      } finally {
        this.isLoadingDashboard = false;
      }
    }
  };
}


/* ========================================================================= */
/* 3. IN-APP CHAT CONTROLLER                                                 */
/* ========================================================================= */

/**
 * Alpine.js state controller for the chat messaging hub (chat.html).
 * Features real-time thread switching, PII shielding, message action popup
 * (Edit, Delete for me, Delete for everyone), media & emoji picker, and mobile drawer.
 *
 * @function chatApp
 * @returns {Object} Reactive Alpine.js chat model
 */
function chatApp() {
  return {
    currentUser: null,
    socket: null,
    socketConnected: false,
    _hadConnectionError: false,
    _wasDisconnected: false,
    _sessionRevoked: false,
    _isRefreshingSocketToken: false,
    _reconnectTimer: null,
    isSendingMessage: false,
    isLoadingChats: true,
    chatsError: "",
    chats: [],
    activeChatId: null,
    activeChat: null,
    searchQuery: "",
    activeFilter: "all", // 'all' | 'unread' | 'stay' | 'travel'
    messageInput: "",
    mobileView: "inbox", // 'inbox' | 'thread'
    isTypingReply: false,
    typingByChat: {},
    typingEmitThrottleAt: 0,
    stopTypingTimer: null,
    seenNowTick: Date.now(),
    seenNowInterval: null,

    // Real WebRTC Audio Calling state (100% Masked — No Phone Numbers)
    callModalOpen: false,
    callState: "idle", // 'idle' | 'calling' | 'incoming' | 'active'
    callPeer: null,
    incomingOffer: null,
    peerConnection: null,
    localStream: null,
    pendingIceCandidates: [],
    isCallMuted: false,
    callDurationSeconds: 0,
    callTimerInterval: null,
    callRingTimeout: null,
    showNewChatModal: false,
    userSearchQuery: "",
    userSearchResults: [],
    isSearchingUsers: false,
    isCreatingChat: false,
    creatingChatUserId: null,
    userSearchTimer: null,
    inputShake: false,

    // Block & Mute, and Chat Themes state
    showChatDropdown: false,
    showThemePicker: false,
    selectedChatTheme: localStorage.getItem("jhoomrahi_chat_theme") || "mesh",

    // Phase 6 Message Actions state
    activeActionMenuMsgId: null,
    editingMessageId: null,
    editingOriginalText: "",
    longPressTimer: null,

    // Phase 6 Media & Emoji Picker state
    showMediaPicker: false,
    activePickerTab: "emojis", // 'emojis' | 'stickers' | 'gifs'

    // Curated standard unicode emojis
    emojiList: [
      "😀", "😂", "🤣", "😍", "😎", "🥳", "🤔", "🙌", "👍", "🔥",
      "✨", "🎉", "💯", "🏠", "🧳", "☕", "🍕", "🛵", "⛺", "🚆",
      "💡", "📍", "🤝", "💪", "💼", "🚀", "❤️", "🙏", "🤩", "🍻",
      "🏖️", "🏔️", "🚗", "🍜", "🏸", "🎧"
    ],

    // Curated high-energy student / flatmate stickers
    stickerList: [
      { id: "st-1", name: "Zero Brokerage", emoji: "🏠", tag: "VERIFIED", bg: "from-indigo-500 to-indigo-700", text: "Zero Brokerage 🏠" },
      { id: "st-2", name: "Chai Pe Charcha", emoji: "☕", tag: "MEETUP", bg: "from-amber-500 to-amber-700", text: "Chai Pe Charcha ☕" },
      { id: "st-3", name: "Spiti Squad", emoji: "🏔️", tag: "TRAVEL", bg: "from-cyan-500 to-blue-700", text: "Spiti Squad 🏔️" },
      { id: "st-4", name: "Midnight Maggi", emoji: "🍜", tag: "HOSTEL LIFE", bg: "from-rose-500 to-red-600", text: "Midnight Maggi 🍜" },
      { id: "st-5", name: "Roommate Match", emoji: "👯", tag: "100% MATCH", bg: "from-emerald-500 to-emerald-700", text: "Roommate Match 👯" },
      { id: "st-6", name: "Deal Locked!", emoji: "🤝", tag: "CONFIRMED", bg: "from-purple-500 to-indigo-700", text: "Deal Locked! 🤝" }
    ],

    // Curated student & travel loops (GIFs)
    gifList: [
      { id: "gif-1", title: "Pack Your Bags", url: "https://images.unsplash.com/photo-1488646953014-85cb44e25828?w=400&auto=format&fit=crop&q=80", tag: "Travel Time 🎒" },
      { id: "gif-2", title: "Chai Break", url: "https://images.unsplash.com/photo-1544787219-7f47ccb76574?w=400&auto=format&fit=crop&q=80", tag: "Chai Break ☕" },
      { id: "gif-3", title: "Squad High-Five", url: "https://images.unsplash.com/photo-1517486808906-6ca8b3f04846?w=400&auto=format&fit=crop&q=80", tag: "Squad Vibes 🙌" },
      { id: "gif-4", title: "Flat Celebration", url: "https://images.unsplash.com/photo-1529156069898-49953e39b3ac?w=400&auto=format&fit=crop&q=80", tag: "Flat Tour 🗝️" }
    ],

    async init() {
      // Hydrate authenticated user for sender ownership & participant display
      try {
        this.currentUser = window.__currentUser ||
          (typeof fetchCurrentAuthUser === "function" ? await fetchCurrentAuthUser() : null);
      } catch (err) {
        this.currentUser = window.__currentUser || null;
      }

      // Check URL search params for pre-selected chat
      const urlParams = new URLSearchParams(window.location.search);
      const preselectId = urlParams.get("id");

      await this.loadChats();
      this.initSocket();

      if (preselectId && this.chats.some(c => c.id === preselectId)) {
        await this.selectChat(preselectId);
      } else if (this.chats.length > 0) {
        await this.selectChat(this.chats[0].id);
      }

      // Responsive screen size listener for mobile / desktop sync
      window.addEventListener("resize", () => {
        if (window.innerWidth >= 768) {
          // Desktop always displays thread alongside inbox
          this.mobileView = "thread";
        }
      });

      if (window.innerWidth >= 768) {
        this.mobileView = "thread";
      }

      // Periodically refresh "Seen X mins ago" relative labels
      if (!this.seenNowInterval) {
        this.seenNowInterval = setInterval(() => {
          this.seenNowTick = Date.now();
        }, 30000);
      }

      // Mark messages seen when returning focus to an open chat tab
      window.addEventListener("focus", () => {
        if (this.activeChatId && this.isChatCurrentlyOpen(this.activeChatId)) {
          this.emitMarkSeen(this.activeChatId);
        }
      });

      // Gracefully notify peer if user closes tab during a call
      window.addEventListener("beforeunload", () => {
        if (this.callState !== "idle") {
          this.endCall(true);
        }
      });

      if (window.lucide) window.lucide.createIcons();
    },

    clearSocketDisconnectedToasts() {
      if (typeof dismissToast === "function") {
        dismissToast("socket-disconnected");
        dismissToast(null, "Real-time chat is disconnected");
        dismissToast(null, "Real-time chat connection failed");
        dismissToast(null, "Failed to connect to real-time chat");
        dismissToast(null, "Real-time server disconnected");
      }
    },

    async reconnectSocket() {
      if (!this.socket || this.socket.connected || this._sessionRevoked) return;

      if (!this._isRefreshingSocketToken && typeof trySilentRefresh === "function") {
        this._isRefreshingSocketToken = true;
        try {
          await trySilentRefresh();
        } catch (e) {
          // Ignore refresh failures and still attempt reconnect
        } finally {
          this._isRefreshingSocketToken = false;
        }
      }

      if (this.socket && !this.socket.connected && !this._sessionRevoked) {
        this.socket.connect();
      }
    },

    initSocket() {
      if (this.socket) return;

      if (typeof io !== "function") {
        if (typeof showToast === "function") {
          showToast("Real-time chat client failed to load. Please ensure the backend is running.", "error", {
            key: "socket-disconnected",
          });
        }
        return;
      }

      const socket =
        typeof createChatSocket === "function"
          ? createChatSocket()
          : io(
              typeof SOCKET_BASE_URL !== "undefined"
                ? SOCKET_BASE_URL
                : "https://jhoomrahi-backend.onrender.com",
              {
                withCredentials: true,
                transports: ["websocket", "polling"],
                reconnection: true,
                reconnectionAttempts: Infinity,
                reconnectionDelay: 1000,
                reconnectionDelayMax: 5000,
              }
            );
      if (!socket) return;
      this.socket = socket;

      if (!this._networkListenersBound) {
        this._networkListenersBound = true;
        window.addEventListener("online", () => {
          this.reconnectSocket();
        });
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            this.reconnectSocket();
          }
        });
      }

      socket.on("connect", () => {
        this.socketConnected = true;
        if (this._reconnectTimer) {
          clearTimeout(this._reconnectTimer);
          this._reconnectTimer = null;
        }
        this.clearSocketDisconnectedToasts();

        if (this._hadConnectionError || this._wasDisconnected) {
          this._hadConnectionError = false;
          this._wasDisconnected = false;
          if (typeof showToast === "function") {
            showToast("Connected to real-time chat!", "success", { key: "socket-reconnected" });
          }
        }
        if (this.activeChatId && this.isChatCurrentlyOpen(this.activeChatId)) {
          this.emitMarkSeen(this.activeChatId);
        }
      });

      socket.on("connect_error", async (err) => {
        this.socketConnected = false;
        this._wasDisconnected = true;

        const errMessage = String(err?.message || "");
        if (
          !this._isRefreshingSocketToken &&
          !this._sessionRevoked &&
          /expired|authentication|token/i.test(errMessage) &&
          typeof trySilentRefresh === "function"
        ) {
          this._isRefreshingSocketToken = true;
          try {
            const refreshed = await trySilentRefresh();
            if (refreshed && this.socket && !this.socket.connected) {
              this.socket.connect();
              return;
            }
          } finally {
            this._isRefreshingSocketToken = false;
          }
        }

        if (!this._hadConnectionError && typeof showToast === "function") {
          const msg = err?.message
            ? `Real-time chat connection failed: ${err.message}`
            : "Real-time chat is disconnected. Reconnecting...";
          showToast(msg, "error", { key: "socket-disconnected", persist: true });
        }
        this._hadConnectionError = true;
      });

      socket.on("disconnect", (reason) => {
        this.socketConnected = false;
        this._wasDisconnected = true;

        if (!this._sessionRevoked && reason !== "io client disconnect") {
          if (typeof showToast === "function") {
            showToast("Real-time chat is disconnected. Reconnecting...", "error", {
              key: "socket-disconnected",
              persist: true,
            });
          }
          if (reason === "io server disconnect" && !this._reconnectTimer) {
            this._reconnectTimer = setTimeout(() => {
              this._reconnectTimer = null;
              this.reconnectSocket();
            }, 1500);
          }
        }
      });

      socket.on("socket_error", (payload) => {
        if (typeof showToast === "function") {
          showToast(payload?.message || "Real-time socket error occurred.", "error");
        }
      });

      socket.on("message_error", (payload) => {
        if (typeof showToast === "function") {
          showToast(payload?.message || "Failed to deliver message.", "error");
        }
      });

      socket.on("receive_message", (message) => {
        this.handleIncomingMessage(message);
      });

      socket.on("message_blocked", (payload) => {
        this.handleMessageBlocked(payload);
      });

      socket.on("typing", (payload) => {
        this.handleIncomingTyping(payload);
      });

      socket.on("messages_seen", (payload) => {
        this.handleMessagesSeen(payload);
      });

      // WebRTC Audio Calling signaling events
      socket.on("incoming_call", (payload) => {
        this.handleIncomingCall(payload);
      });

      socket.on("accept_call", (payload) => {
        this.handleCallAccepted(payload);
      });

      socket.on("reject_call", (payload) => {
        this.handleCallRejected(payload);
      });

      socket.on("ice_candidate", (payload) => {
        this.handleRemoteIceCandidate(payload);
      });

      socket.on("end_call", (payload) => {
        this.handleRemoteEndCall(payload);
      });

      socket.on("call_unavailable", (payload) => {
        this.handleCallUnavailable(payload);
      });

      socket.on("call_answered_elsewhere", (payload) => {
        this.handleCallAnsweredElsewhere(payload);
      });

      socket.on("streak_updated", (payload) => {
        if (payload && typeof payload.streakCount === "number") {
          if (this.currentUser) {
            this.currentUser.streakCount = payload.streakCount;
          }
          if (window.__currentUser) {
            window.__currentUser.streakCount = payload.streakCount;
          }
        }
      });

      socket.on("session_revoked", (payload) => {
        this._sessionRevoked = true;
        if (typeof showToast === "function") {
          showToast(
            payload?.message || "Your session was logged out from another device.",
            "warning"
          );
        }
        if (typeof window.logout === "function") {
          setTimeout(() => window.logout(), 1200);
        }
      });
    },

    formatTimeLabel(dateInput) {
      if (!dateInput) {
        return new Date().toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
      }
      const date = new Date(dateInput);
      if (Number.isNaN(date.getTime())) return String(dateInput);
      return date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
    },

    normalizeMessage(rawMsg) {
      if (!rawMsg) return null;
      const currentUserId = this.currentUser?.id;
      const senderUserId = rawMsg.senderId || (typeof rawMsg.sender === "object" ? rawMsg.sender?.id : null);
      const senderSide = (rawMsg.sender === "me" || rawMsg.sender === "them")
        ? rawMsg.sender
        : (currentUserId && senderUserId === currentUserId ? "me" : "them");

      const normalizedType = String(rawMsg.type || "text").toLowerCase();
      let matchedSticker = rawMsg.sticker || null;
      if (normalizedType === "sticker" && !matchedSticker) {
        matchedSticker = this.stickerList.find(s => s.text === rawMsg.text || s.name === rawMsg.text) || null;
      }

      let matchedGif = rawMsg.gif || null;
      if (normalizedType === "gif" && !matchedGif) {
        matchedGif = this.gifList.find(g => g.url === rawMsg.text || g.title === rawMsg.text) ||
          (typeof rawMsg.text === "string" && rawMsg.text.startsWith("http")
            ? { url: rawMsg.text, title: "GIF" }
            : null);
      }

      const senderObj = typeof rawMsg.sender === "object" && rawMsg.sender ? rawMsg.sender : null;
      const senderName = senderObj?.name || "";
      const senderAvatar = senderObj?.avatar || (senderName ? `https://ui-avatars.com/api/?name=${encodeURIComponent(senderName)}&background=6366f1&color=fff` : null);

      return {
        ...rawMsg,
        id: rawMsg.id || ("msg-" + Date.now()),
        sender: senderSide,
        senderId: senderUserId || null,
        senderName,
        senderAvatar,
        senderProfile: senderObj,
        type: normalizedType,
        sticker: matchedSticker,
        gif: matchedGif,
        time: rawMsg.time || this.formatTimeLabel(rawMsg.createdAt),
        status: String(rawMsg.status || "sent").toLowerCase(),
        seenAt: rawMsg.seenAt || null,
        deletedForMe: Boolean(rawMsg.deletedForMe),
        deletedForEveryone: Boolean(rawMsg.deletedForEveryone),
        isEdited: Boolean(rawMsg.isEdited)
      };
    },

    normalizeChat(rawChat) {
      if (!rawChat) return null;
      const currentUserId = this.currentUser?.id;
      const participants = Array.isArray(rawChat.participants) ? rawChat.participants : [];
      const otherParticipant = participants.find(p => p.id !== currentUserId) || participants[0] || null;
      const otherUserId = (!rawChat.isGroup && otherParticipant?.id && otherParticipant.id !== currentUserId)
        ? otherParticipant.id
        : (otherParticipant?.id && otherParticipant.id !== currentUserId ? otherParticipant.id : null);

      const displayName = (rawChat.isGroup && rawChat.name)
        ? rawChat.name
        : (rawChat.name || otherParticipant?.name || "JhoomRahi Member");

      const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=6366f1&color=fff`;
      const formattedRole = rawChat.role ||
        (otherParticipant?.role && typeof formatRoleLabel === "function"
          ? formatRoleLabel(otherParticipant.role)
          : otherParticipant?.role) ||
        rawChat.contextTag ||
        "Verified Member";

      const hasMessagesArray = Array.isArray(rawChat.messages);
      const normalizedMessages = hasMessagesArray
        ? rawChat.messages.map(m => this.normalizeMessage(m)).filter(Boolean)
        : [];

      return {
        ...rawChat,
        otherUserId,
        name: displayName,
        avatar: rawChat.avatar || otherParticipant?.avatar || fallbackAvatar,
        role: formattedRole,
        verified: rawChat.verified !== undefined ? Boolean(rawChat.verified) : Boolean(otherParticipant?.isVerified),
        online: rawChat.online !== undefined ? Boolean(rawChat.online) : false,
        contextTag: rawChat.contextTag || (rawChat.isGroup ? "Group Squad" : "Direct Chat"),
        lastMessage: rawChat.lastMessage || "No messages yet. Say hi!",
        time: rawChat.time || this.formatTimeLabel(rawChat.updatedAt || rawChat.createdAt),
        unread: typeof rawChat.unread === "number" ? rawChat.unread : 0,
        messages: normalizedMessages,
        messagesLoaded: hasMessagesArray,
        isMuted: Boolean(rawChat.isMuted),
        isBlocked: Boolean(rawChat.isBlocked)
      };
    },

    async loadChats() {
      this.isLoadingChats = true;
      this.chatsError = "";
      try {
        const rawChats = typeof getChats === "function" ? await getChats() : [];
        this.chats = (Array.isArray(rawChats) ? rawChats : [])
          .map(c => this.normalizeChat(c))
          .filter(Boolean);
      } catch (err) {
        console.error("Error loading chats:", err);
        this.chats = [];
        this.chatsError = "Failed to load conversations. Please try again.";
      } finally {
        this.isLoadingChats = false;
      }
    },

    get chatThemeClass() {
      if (this.selectedChatTheme === "doodle") return "chat-theme-doodle";
      if (this.selectedChatTheme === "midnight") return "chat-theme-midnight";
      return "chat-theme-mesh";
    },

    setChatTheme(theme) {
      this.selectedChatTheme = theme;
      localStorage.setItem("jhoomrahi_chat_theme", theme);
      this.showThemePicker = false;
      const label = theme === "doodle" ? "WhatsApp Doodle" : (theme === "midnight" ? "Midnight Dark Tech" : "Modern Minimalist Mesh");
      if (typeof showToast === "function") {
        showToast(`Chat theme changed to ${label}`, "info");
      }
    },

    toggleMuteUser() {
      if (!this.activeChat) return;
      this.activeChat.isMuted = !this.activeChat.isMuted;
      this.showChatDropdown = false;

      if (typeof showToast === "function") {
        showToast(this.activeChat.isMuted ? `🔕 Notifications muted for ${this.activeChat.name}` : `🔔 Notifications unmuted for ${this.activeChat.name}`, "info");
      }
      this.$nextTick(() => { if (window.lucide) window.lucide.createIcons(); });
    },

    async toggleBlockUser() {
      if (!this.activeChat) return;
      const targetId = this.activeChat.otherUserId || null;
      const prevBlocked = Boolean(this.activeChat.isBlocked);
      const nextBlocked = !prevBlocked;
      this.activeChat.isBlocked = nextBlocked;
      this.showChatDropdown = false;

      if (targetId && typeof blockUser === "function" && typeof unblockUser === "function") {
        try {
          if (nextBlocked) {
            await blockUser(targetId, "Blocked from chat");
          } else {
            await unblockUser(targetId);
          }
          if (typeof showToast === "function") {
            showToast(nextBlocked ? `🚫 ${this.activeChat.name} has been blocked.` : `✓ ${this.activeChat.name} has been unblocked.`, "warning");
          }
        } catch (err) {
          this.activeChat.isBlocked = prevBlocked;
          if (typeof showToast === "function") {
            showToast(err?.message || "Failed to update block status. Reverted.", "error");
          }
        }
      } else if (typeof showToast === "function") {
        showToast(nextBlocked ? `🚫 ${this.activeChat.name} has been blocked.` : `✓ ${this.activeChat.name} has been unblocked.`, "warning");
      }
      this.$nextTick(() => { if (window.lucide) window.lucide.createIcons(); });
    },

    async reportActiveUser() {
      if (!this.activeChat || !this.activeChat.otherUserId) return;
      this.showChatDropdown = false;
      if (typeof submitReport !== "function") return;
      try {
        await submitReport({
          targetType: "USER",
          targetId: this.activeChat.otherUserId,
          reason: "Safety concern from chat",
          details: `Reported from conversation ${this.activeChat.id}`,
        });
        if (typeof showToast === "function") {
          showToast("Report submitted. Our safety team will review it.", "success");
        }
      } catch (err) {
        if (typeof showToast === "function") {
          showToast(err?.message || "Could not submit report.", "error");
        }
      }
    },

    profileUrlFor(userId) {
      if (!userId) return "";
      return `user.html?id=${encodeURIComponent(userId)}`;
    },

    get unreadChatsCount() {
      return (this.chats || []).filter(c => (c.unread || 0) > 0).length;
    },

    get typingIndicatorText() {
      if (!this.activeChatId || !this.typingByChat[this.activeChatId]) return "";
      const info = this.typingByChat[this.activeChatId];
      const firstName = String(info?.userName || "User").trim().split(/\s+/)[0] || "User";
      return `${firstName} is typing...`;
    },

    get lastSentMessageId() {
      if (!this.activeChat || !Array.isArray(this.activeChat.messages)) return null;
      const visibleSent = this.activeChat.messages.filter(
        m => !m.deletedForMe && !m.deletedForEveryone && m.sender === "me"
      );
      return visibleSent.length ? visibleSent[visibleSent.length - 1].id : null;
    },

    get formattedCallDuration() {
      const total = Math.max(0, Number(this.callDurationSeconds) || 0);
      const mins = String(Math.floor(total / 60)).padStart(2, "0");
      const secs = String(total % 60).padStart(2, "0");
      return `${mins}:${secs}`;
    },

    formatSeenAgo(seenAt) {
      if (!seenAt) return "";
      const seenTime = new Date(seenAt).getTime();
      if (Number.isNaN(seenTime)) return "";
      const now = this.seenNowTick || Date.now();
      const diffMins = Math.max(0, Math.floor((now - seenTime) / 60000));
      if (diffMins < 1) return "Seen just now";
      if (diffMins === 1) return "Seen 1 min ago";
      if (diffMins < 60) return `Seen ${diffMins} mins ago`;
      const diffHours = Math.floor(diffMins / 60);
      if (diffHours === 1) return "Seen 1 hr ago";
      if (diffHours < 24) return `Seen ${diffHours} hrs ago`;
      const diffDays = Math.floor(diffHours / 24);
      return diffDays === 1 ? "Seen 1 day ago" : `Seen ${diffDays} days ago`;
    },

    get filteredChats() {
      let list = this.chats || [];

      // Filter tabs
      if (this.activeFilter === "unread") {
        list = list.filter(c => c.unread > 0);
      } else if (this.activeFilter === "stay") {
        list = list.filter(c => (c.contextTag && c.contextTag.toLowerCase().includes("stay")));
      } else if (this.activeFilter === "travel") {
        list = list.filter(c => (c.contextTag && (c.contextTag.toLowerCase().includes("travel") || c.contextTag.toLowerCase().includes("trip"))));
      }

      // Substring search across name, role, lastMessage
      if (this.searchQuery && this.searchQuery.trim()) {
        const q = this.searchQuery.toLowerCase().trim();
        list = list.filter(c =>
          c.name.toLowerCase().includes(q) ||
          (c.role && c.role.toLowerCase().includes(q)) ||
          (c.lastMessage && c.lastMessage.toLowerCase().includes(q))
        );
      }

      return list;
    },

    isChatCurrentlyOpen(chatId) {
      if (!chatId || this.activeChatId !== chatId || !this.activeChat || this.activeChat.id !== chatId) {
        return false;
      }
      if (window.innerWidth < 768 && this.mobileView !== "thread") {
        return false;
      }
      return true;
    },

    async selectChat(id) {
      if (this.activeChatId && this.activeChatId !== id) {
        this.stopTypingEmit(this.activeChatId);
      }

      this.activeChatId = id;
      const found = this.chats.find(c => c.id === id);
      if (found) {
        this.activeChat = found;
        found.unread = 0; // mark as read
      }
      this.mobileView = "thread";
      this.scrollToBottom();
      this.emitMarkSeen(id);

      // Load full persisted message history from backend if not yet loaded
      if (found && !found.messagesLoaded && typeof getChatById === "function") {
        try {
          const fullChat = await getChatById(id);
          if (fullChat && Array.isArray(fullChat.messages)) {
            const loadedMsgs = fullChat.messages.map(m => this.normalizeMessage(m)).filter(Boolean);
            const existingIds = new Set(loadedMsgs.map(m => m.id));
            const liveOnlyMsgs = (found.messages || []).filter(m => !existingIds.has(m.id));
            found.messages = [...loadedMsgs, ...liveOnlyMsgs];
            found.messagesLoaded = true;
            if (this.activeChatId === id) {
              this.scrollToBottom();
              this.emitMarkSeen(id);
            }
          }
        } catch (err) {
          console.error("Failed to fetch chat messages:", err);
        }
      }

      setTimeout(() => {
        if (window.lucide) window.lucide.createIcons();
      }, 50);
    },

    backToInbox() {
      this.mobileView = "inbox";
    },

    isPrevSameSender(idx) {
      if (idx <= 0 || !this.activeChat || !this.activeChat.messages) return false;
      const msgs = this.activeChat.messages;
      const curr = msgs[idx];
      const prev = msgs[idx - 1];
      if (!prev || prev.deletedForMe || prev.deletedForEveryone) return false;
      return prev.sender === curr.sender;
    },

    isNextSameSender(idx) {
      if (!this.activeChat || !this.activeChat.messages || idx >= this.activeChat.messages.length - 1) return false;
      const msgs = this.activeChat.messages;
      const curr = msgs[idx];
      const next = msgs[idx + 1];
      if (!next || next.deletedForMe || next.deletedForEveryone) return false;
      return next.sender === curr.sender;
    },

    getBubbleRadius(msg, idx) {
      const isMe = msg.sender === 'me';
      const prevSame = this.isPrevSameSender(idx);
      const nextSame = this.isNextSameSender(idx);

      if (isMe) {
        if (!prevSame && !nextSame) return 'rounded-[24px] rounded-br-[6px]';
        if (!prevSame && nextSame) return 'rounded-[24px] rounded-br-[10px]';
        if (prevSame && nextSame) return 'rounded-[24px] rounded-r-[10px]';
        if (prevSame && !nextSame) return 'rounded-[24px] rounded-tr-[10px] rounded-br-[6px]';
      } else {
        if (!prevSame && !nextSame) return 'rounded-[24px] rounded-bl-[6px]';
        if (!prevSame && nextSame) return 'rounded-[24px] rounded-bl-[10px]';
        if (prevSame && nextSame) return 'rounded-[24px] rounded-l-[10px]';
        if (prevSame && !nextSame) return 'rounded-[24px] rounded-tl-[10px] rounded-bl-[6px]';
      }
      return 'rounded-[24px]';
    },

    getMessageSpacing(idx) {
      if (idx === 0) return 'mt-1';
      return this.isPrevSameSender(idx) ? 'mt-1' : 'mt-3.5 sm:mt-4';
    },

    scrollToBottom() {
      this.$nextTick(() => {
        const container = document.getElementById("chat-messages-container");
        if (container) {
          container.scrollTop = container.scrollHeight;
        }
      });
    },

    openActionMenu(msgId) {
      this.activeActionMenuMsgId = msgId;
    },

    closeActionMenu() {
      this.activeActionMenuMsgId = null;
    },

    handleTouchStart(msg) {
      if (!msg || msg.sender !== "me" || msg.deletedForEveryone) return;
      if (this.longPressTimer) clearTimeout(this.longPressTimer);
      this.longPressTimer = setTimeout(() => {
        this.openActionMenu(msg.id);
      }, 450);
    },

    handleTouchEnd() {
      if (this.longPressTimer) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
    },

    startEditMessage(msg) {
      if (!msg || msg.sender !== "me" || msg.deletedForEveryone) return;
      this.editingMessageId = msg.id;
      this.editingOriginalText = msg.text;
      this.messageInput = msg.text;
      this.closeActionMenu();
      this.showMediaPicker = false;
      this.$nextTick(() => {
        const input = document.getElementById("chat-message-input");
        if (input) input.focus();
      });
    },

    cancelEditMessage() {
      this.editingMessageId = null;
      this.editingOriginalText = "";
      this.messageInput = "";
    },

    async saveEditMessage() {
      const text = this.messageInput ? this.messageInput.trim() : "";
      if (!text || !this.activeChat || !this.editingMessageId) return;

      // STRICT PII CHECK on edit
      if (containsPhonePII(text)) {
        this.inputShake = true;
        setTimeout(() => {
          this.inputShake = false;
        }, 500);
        showRedWarningToast("⚠️ Number share not allowed! For safety and scam protection, phone numbers cannot be added via edit.");
        return;
      }

      const msg = this.activeChat.messages.find(m => m.id === this.editingMessageId);
      if (msg) {
        msg.text = text;
        msg.isEdited = true;
        const visibleMsgs = this.activeChat.messages.filter(m => !m.deletedForMe);
        if (visibleMsgs.length && visibleMsgs[visibleMsgs.length - 1].id === msg.id) {
          this.activeChat.lastMessage = text;
        }
        this.saveChatsToStorage();
        if (typeof showToast === "function") {
          showToast("Message updated! (edited)", "success");
        }
      }

      this.editingMessageId = null;
      this.editingOriginalText = "";
      this.messageInput = "";
      this.scrollToBottom();
    },

    deleteMessageForMe(msgId) {
      if (!this.activeChat) return;
      const msg = this.activeChat.messages.find(m => m.id === msgId);
      if (msg) {
        msg.deletedForMe = true;
        this.closeActionMenu();
        const visibleMsgs = this.activeChat.messages.filter(m => !m.deletedForMe);
        if (visibleMsgs.length) {
          const last = visibleMsgs[visibleMsgs.length - 1];
          this.activeChat.lastMessage = last.text;
        }
        this.saveChatsToStorage();
        if (typeof showToast === "function") {
          showToast("Message deleted for you", "info");
        }
      }
    },

    deleteMessageForEveryone(msgId) {
      if (!this.activeChat) return;
      const msg = this.activeChat.messages.find(m => m.id === msgId);
      if (msg) {
        msg.deletedForEveryone = true;
        msg.text = "🚫 This message was deleted";
        msg.type = "text";
        this.closeActionMenu();
        const visibleMsgs = this.activeChat.messages.filter(m => !m.deletedForMe);
        if (visibleMsgs.length && visibleMsgs[visibleMsgs.length - 1].id === msg.id) {
          this.activeChat.lastMessage = "🚫 This message was deleted";
        }
        this.saveChatsToStorage();
        if (typeof showToast === "function") {
          showToast("Message deleted for everyone", "info");
        }
      }
    },

    toggleMediaPicker() {
      this.showMediaPicker = !this.showMediaPicker;
    },

    selectEmoji(emoji) {
      this.messageInput += emoji;
      const input = document.getElementById("chat-message-input");
      if (input) input.focus();
    },

    sendSticker(sticker) {
      if (!this.activeChat || !sticker) return;
      this.showMediaPicker = false;
      this.sendMessage(this.activeChat.id, sticker.text, "STICKER");
    },

    sendGif(gif) {
      if (!this.activeChat || !gif) return;
      this.showMediaPicker = false;
      this.sendMessage(this.activeChat.id, gif.url, "GIF");
    },

    saveChatsToStorage() {
      // Chat state is persisted via PostgreSQL + Socket.io
    },

    /**
     * Emits a real-time message over Socket.io with acknowledgment callback.
     * @param {string} chatId
     * @param {string} text
     * @param {"TEXT"|"STICKER"|"GIF"|"IMAGE"} [type="TEXT"]
     */
    sendMessage(chatId = this.activeChat?.id, text = this.messageInput, type = "TEXT") {
      const cleanText = typeof text === "string" ? text.trim() : "";
      if (!chatId || !cleanText) return;

      const normalizedType = String(type || "TEXT").toUpperCase();
      if (normalizedType === "TEXT" && containsPhonePII(cleanText)) {
        this.handleMessageBlocked({ chatId });
        return;
      }

      if (!this.socket || !this.socket.connected) {
        this._wasDisconnected = true;
        this.reconnectSocket();
        if (typeof showToast === "function") {
          showToast("Real-time chat is disconnected. Reconnecting...", "error", {
            key: "socket-disconnected",
            persist: true,
          });
        }
        return;
      }

      this.isSendingMessage = true;

      this.socket.emit("send_message", { chatId, text: cleanText, type: normalizedType }, (ack) => {
        this.isSendingMessage = false;

        if (ack && ack.success) {
          if (normalizedType === "TEXT") {
            this.messageInput = "";
          }
          this.stopTypingEmit(chatId);

          if (ack.data && ack.data.message) {
            this.handleIncomingMessage(ack.data.message);
          }
          if (ack.data && typeof ack.data.streakCount === "number") {
            if (this.currentUser) this.currentUser.streakCount = ack.data.streakCount;
            if (window.__currentUser) window.__currentUser.streakCount = ack.data.streakCount;
          }

          if (typeof showToast === "function") {
            showToast("Message sent", "success");
          }
          return;
        }

        // PII blocks also emit `message_blocked` which handles input clear, shake & red toast
        if (ack && ack.blocked) {
          return;
        }

        if (typeof showToast === "function") {
          showToast(ack?.message || "Failed to send message. Please try again.", "error");
        }
      });
    },

    /**
     * Handles form submission: edits existing message or dispatches via Socket.io `sendMessage`.
     */
    async handleSendMessage() {
      // If currently editing, route to saveEditMessage
      if (this.editingMessageId) {
        await this.saveEditMessage();
        return;
      }

      if (this.activeChat && this.activeChat.isBlocked) {
        if (typeof showToast === "function") {
          showToast("You have blocked this contact. Unblock in options (⋮) to send messages.", "warning");
        }
        return;
      }

      const text = this.messageInput ? this.messageInput.trim() : "";
      if (!text || !this.activeChat) return;

      if (typeof detectClientChatSafetyViolations === "function") {
        const violations = detectClientChatSafetyViolations(text);
        if (violations.length > 0) {
          const msg = `Sharing ${violations.join(", ")} is blocked on JhoomRahi to prevent scams. Repeated attempts trigger warnings & account suspension. Use Masked Call instead.`;
          if (typeof this.showRedWarningToast === "function") {
            this.showRedWarningToast(msg);
          } else if (typeof showToast === "function") {
            showToast(msg, "error");
          }
          return;
        }
      }

      this.sendMessage(this.activeChat.id, text, "TEXT");
    },

    async handleIncomingMessage(rawMsg) {
      const normalizedMsg = this.normalizeMessage(rawMsg);
      if (!normalizedMsg) return;

      const chatId = normalizedMsg.chatId || rawMsg?.chatId;
      if (!chatId) return;

      let targetChat = this.chats.find(c => c.id === chatId);

      // If a new chat was started remotely and isn't in the sidebar yet, fetch it
      if (!targetChat && typeof getChatById === "function") {
        try {
          const fetched = await getChatById(chatId);
          if (fetched) {
            targetChat = this.normalizeChat(fetched);
            if (targetChat) {
              this.chats.unshift(targetChat);
            }
          }
        } catch (err) {
          console.error("Failed to load newly created chat:", err);
        }
      }

      if (!targetChat) return;
      if (!Array.isArray(targetChat.messages)) {
        targetChat.messages = [];
      }

      const alreadyExists = targetChat.messages.some(m => m.id === normalizedMsg.id);
      if (!alreadyExists) {
        targetChat.messages.push(normalizedMsg);
      }

      // Format sidebar preview text
      let previewText = normalizedMsg.text;
      if (normalizedMsg.type === "sticker") {
        previewText = `[Sticker: ${normalizedMsg.sticker?.name || normalizedMsg.text}]`;
      } else if (normalizedMsg.type === "gif") {
        previewText = `[GIF: ${normalizedMsg.gif?.title || "Animation"}]`;
      }

      targetChat.lastMessage = previewText;
      targetChat.time = normalizedMsg.time || "Just now";

      // Move active/updated chat to top of sidebar
      const idx = this.chats.findIndex(c => c.id === chatId);
      if (idx > 0) {
        this.chats.splice(idx, 1);
        this.chats.unshift(targetChat);
      }

      // Clear typing indicator for this chat when peer sends a message
      if (normalizedMsg.sender === "them" && this.typingByChat[chatId]) {
        clearTimeout(this.typingByChat[chatId].timeoutId);
        const updatedTyping = { ...this.typingByChat };
        delete updatedTyping[chatId];
        this.typingByChat = updatedTyping;
      }

      if (this.isChatCurrentlyOpen(chatId)) {
        targetChat.unread = 0;
        this.scrollToBottom();
        if (normalizedMsg.sender === "them") {
          this.emitMarkSeen(chatId);
        }
      } else if (!alreadyExists && normalizedMsg.sender !== "me") {
        targetChat.unread = (targetChat.unread || 0) + 1;
      }
    },

    emitMarkSeen(chatId = this.activeChatId) {
      if (!chatId || !this.socket || !this.socket.connected) return;
      if (!this.isChatCurrentlyOpen(chatId)) return;

      const targetChat = this.chats.find(c => c.id === chatId);
      if (targetChat && targetChat.messagesLoaded && Array.isArray(targetChat.messages)) {
        const hasUnseenIncoming = targetChat.messages.some(
          m => m.sender === "them" && !m.seenAt && m.status !== "read"
        );
        if (!hasUnseenIncoming) return;
      }

      this.socket.emit("mark_seen", { chatId }, (ack) => {
        if (ack && ack.success && targetChat && Array.isArray(targetChat.messages)) {
          const seenAt = ack.data?.seenAt || new Date().toISOString();
          targetChat.messages.forEach((m) => {
            if (m.sender === "them" && !m.seenAt) {
              m.seenAt = seenAt;
              m.status = "read";
            }
          });
        }
      });
    },

    handleMessagesSeen(payload) {
      const chatId = payload?.chatId;
      if (!chatId) return;
      if (payload?.seenByUserId && this.currentUser?.id && payload.seenByUserId === this.currentUser.id) {
        return;
      }

      const targetChat = this.chats.find(c => c.id === chatId);
      if (!targetChat || !Array.isArray(targetChat.messages)) return;

      const seenTimestamp = payload?.seenAt || new Date().toISOString();
      let didUpdate = false;

      targetChat.messages.forEach((msg) => {
        if (msg.sender === "me" && (!msg.seenAt || msg.status !== "read")) {
          if (!msg.seenAt) {
            msg.seenAt = seenTimestamp;
          }
          msg.status = "read";
          didUpdate = true;
        }
      });

      if (didUpdate && this.activeChat && this.activeChat.id === chatId) {
        this.activeChat.messages = [...targetChat.messages];
      }
    },

    handleMessageBlocked(payload) {
      // 1. Clear input field immediately
      this.messageInput = "";
      this.stopTypingEmit(payload?.chatId || this.activeChatId);

      // 2. Re-trigger shake animation on the input box
      this.inputShake = false;
      this.$nextTick(() => {
        this.inputShake = true;
        setTimeout(() => {
          this.inputShake = false;
        }, 500);
      });

      // 3. Show high-contrast Red PII Warning Toast
      showRedWarningToast(
        payload?.message ||
        "⚠️ Number share not allowed! For safety and scam protection, phone numbers are masked. Please use Masked Call."
      );
    },

    handleTypingInput() {
      if (!this.socket || !this.socket.connected || !this.activeChatId || this.activeChat?.isBlocked) {
        return;
      }

      const chatId = this.activeChatId;
      if (!this.messageInput || !this.messageInput.trim()) {
        this.stopTypingEmit(chatId);
        return;
      }

      const now = Date.now();
      if (now - this.typingEmitThrottleAt >= 1200) {
        this.typingEmitThrottleAt = now;
        this.socket.emit("typing", { chatId, isTyping: true });
      }

      if (this.stopTypingTimer) {
        clearTimeout(this.stopTypingTimer);
      }
      this.stopTypingTimer = setTimeout(() => {
        this.stopTypingEmit(chatId);
      }, 2000);
    },

    stopTypingEmit(chatId = this.activeChatId) {
      if (this.stopTypingTimer) {
        clearTimeout(this.stopTypingTimer);
        this.stopTypingTimer = null;
      }
      this.typingEmitThrottleAt = 0;
      if (this.socket && this.socket.connected && chatId) {
        this.socket.emit("stop_typing", { chatId });
      }
    },

    handleIncomingTyping(payload) {
      const chatId = payload?.chatId;
      const senderId = payload?.userId;
      if (!chatId) return;
      if (senderId && this.currentUser?.id && senderId === this.currentUser.id) return;

      const existing = this.typingByChat[chatId];
      if (existing && existing.timeoutId) {
        clearTimeout(existing.timeoutId);
      }

      if (payload?.isTyping === false) {
        const updated = { ...this.typingByChat };
        delete updated[chatId];
        this.typingByChat = updated;
        return;
      }

      const timeoutId = setTimeout(() => {
        const updated = { ...this.typingByChat };
        delete updated[chatId];
        this.typingByChat = updated;
      }, 3000);

      this.typingByChat = {
        ...this.typingByChat,
        [chatId]: {
          userName: payload?.userName || "User",
          timeoutId
        }
      };
    },

    getActiveCallTarget() {
      if (!this.activeChat) return null;
      const participants = Array.isArray(this.activeChat.participants) ? this.activeChat.participants : [];
      const currentUserId = this.currentUser?.id;
      const other = participants.find(p => p.id !== currentUserId) || participants[0] || null;
      if (!other || !other.id || other.id === currentUserId) return null;

      return {
        id: other.id,
        name: other.name || this.activeChat.name || "JhoomRahi Member",
        avatar: other.avatar || this.activeChat.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(other.name || "User")}&background=6366f1&color=fff`,
        chatId: this.activeChat.id
      };
    },

    createPeerConnection(targetUserId, chatId) {
      const pc = new RTCPeerConnection({
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" }
        ]
      });

      pc.onicecandidate = (event) => {
        if (event.candidate && this.socket && this.socket.connected && targetUserId) {
          this.socket.emit("ice_candidate", {
            targetId: targetUserId,
            chatId,
            candidate: typeof event.candidate.toJSON === "function"
              ? event.candidate.toJSON()
              : {
                  candidate: event.candidate.candidate,
                  sdpMid: event.candidate.sdpMid,
                  sdpMLineIndex: event.candidate.sdpMLineIndex
                }
          });
        }
      };

      pc.ontrack = (event) => {
        const audioEl = document.getElementById("webrtc-remote-audio");
        if (!audioEl) return;
        audioEl.srcObject = (event.streams && event.streams[0])
          ? event.streams[0]
          : new MediaStream([event.track]);
        audioEl.play().catch(() => {});
      };

      pc.onconnectionstatechange = () => {
        if (!this.peerConnection) return;
        const state = this.peerConnection.connectionState;
        if (state === "connected") {
          this.transitionToActiveCall();
        } else if (state === "failed" || state === "closed") {
          if (this.callState !== "idle") {
            if (typeof showToast === "function") {
              showToast("Masked audio connection lost.", "warning");
            }
            this.endCall(false);
          }
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (!this.peerConnection) return;
        const iceState = this.peerConnection.iceConnectionState;
        if (iceState === "connected" || iceState === "completed") {
          this.transitionToActiveCall();
        } else if (iceState === "failed") {
          if (this.callState !== "idle") {
            if (typeof showToast === "function") {
              showToast("Unable to establish peer audio connection.", "error");
            }
            this.endCall(false);
          }
        }
      };

      this.peerConnection = pc;
      return pc;
    },

    async flushPendingIceCandidates() {
      if (!this.peerConnection || !this.peerConnection.remoteDescription) return;
      const queued = [...this.pendingIceCandidates];
      this.pendingIceCandidates = [];
      for (const candidate of queued) {
        try {
          await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn("Failed to add queued ICE candidate:", err);
        }
      }
    },

    async triggerMaskedCall() {
      if (!this.activeChat) return;

      if (this.activeChat.isBlocked) {
        if (typeof showToast === "function") {
          showToast("Unblock this contact before starting a Masked Call.", "warning");
        }
        return;
      }

      if (this.activeChat.isGroup && (this.activeChat.participants?.length || 0) > 2) {
        if (typeof showToast === "function") {
          showToast("Masked Voice Calling is supported for 1-on-1 chats.", "info");
        }
        return;
      }

      if (!this.socket || !this.socket.connected) {
        this._wasDisconnected = true;
        this.reconnectSocket();
        if (typeof showToast === "function") {
          showToast("Real-time server disconnected. Reconnecting...", "error", {
            key: "socket-disconnected",
            persist: true,
          });
        }
        return;
      }

      if (this.callState !== "idle") {
        if (typeof showToast === "function") {
          showToast("A call is already in progress.", "warning");
        }
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (typeof showToast === "function") {
          showToast("Your browser does not support WebRTC microphone audio.", "error");
        }
        return;
      }

      const target = this.getActiveCallTarget();
      if (!target) {
        if (typeof showToast === "function") {
          showToast("Could not identify call recipient.", "error");
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.localStream = stream;
        this.callPeer = target;
        this.pendingIceCandidates = [];
        this.isCallMuted = false;
        this.callDurationSeconds = 0;
        this.callState = "calling";
        this.callModalOpen = true;

        const pc = this.createPeerConnection(target.id, target.chatId);
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        this.socket.emit(
          "call_user",
          {
            receiverId: target.id,
            chatId: target.chatId,
            offer: { type: offer.type, sdp: offer.sdp }
          },
          (ack) => {
            if (ack && !ack.success) {
              if (typeof showToast === "function") {
                showToast(ack.message || "Could not reach user.", "warning");
              }
              this.cleanupCallState();
            }
          }
        );

        this.callRingTimeout = setTimeout(() => {
          if (this.callState === "calling") {
            if (typeof showToast === "function") {
              showToast(`${target.name} did not answer.`, "info");
            }
            this.endCall(true);
          }
        }, 45000);

        this.$nextTick(() => {
          if (window.lucide) window.lucide.createIcons();
        });
      } catch (err) {
        console.error("Failed to start Masked Call:", err);
        this.cleanupCallState();
        if (typeof showToast === "function") {
          showToast(
            err?.name === "NotAllowedError"
              ? "Microphone permission denied. Please allow mic access for Masked Calls."
              : "Could not access microphone for Masked Call.",
            "error"
          );
        }
      }
    },

    handleIncomingCall(payload) {
      if (!payload?.callerId || !payload?.offer) return;

      if (this.callState === "incoming" && this.callPeer?.id === payload.callerId) {
        return;
      }

      if (this.callState !== "idle") {
        if (this.socket && this.socket.connected) {
          this.socket.emit("reject_call", {
            callerId: payload.callerId,
            chatId: payload.chatId,
            reason: "busy"
          });
        }
        return;
      }

      const callerName = payload.callerName || "JhoomRahi Member";
      this.callPeer = {
        id: payload.callerId,
        name: callerName,
        avatar: payload.callerAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(callerName)}&background=6366f1&color=fff`,
        chatId: payload.chatId
      };
      this.incomingOffer = payload.offer;
      this.pendingIceCandidates = [];
      this.isCallMuted = false;
      this.callDurationSeconds = 0;
      this.callState = "incoming";
      this.callModalOpen = true;

      this.callRingTimeout = setTimeout(() => {
        if (this.callState === "incoming") {
          this.rejectIncomingCall("timeout");
        }
      }, 45000);

      this.$nextTick(() => {
        if (window.lucide) window.lucide.createIcons();
      });
    },

    async acceptIncomingCall() {
      if (this.callState !== "incoming" || !this.callPeer || !this.incomingOffer) return;

      if (this.callRingTimeout) {
        clearTimeout(this.callRingTimeout);
        this.callRingTimeout = null;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (typeof showToast === "function") {
          showToast("Your browser does not support WebRTC microphone audio.", "error");
        }
        this.rejectIncomingCall("unsupported");
        return;
      }

      const callerId = this.callPeer.id;
      const chatId = this.callPeer.chatId;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.localStream = stream;
        this.isCallMuted = false;

        const pc = this.createPeerConnection(callerId, chatId);
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        await pc.setRemoteDescription(new RTCSessionDescription(this.incomingOffer));
        this.incomingOffer = null;
        await this.flushPendingIceCandidates();

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (this.socket && this.socket.connected) {
          this.socket.emit(
            "accept_call",
            {
              callerId,
              chatId,
              answer: { type: answer.type, sdp: answer.sdp }
            },
            (ack) => {
              if (ack && !ack.success) {
                if (typeof showToast === "function") {
                  showToast(ack.message || "Caller disconnected.", "warning");
                }
                this.cleanupCallState();
              }
            }
          );
        }

        this.transitionToActiveCall();
      } catch (err) {
        console.error("Failed to accept Masked Call:", err);
        if (typeof showToast === "function") {
          showToast(
            err?.name === "NotAllowedError"
              ? "Microphone permission denied. Cannot answer call."
              : "Failed to answer Masked Call.",
            "error"
          );
        }
        this.rejectIncomingCall("mic_error");
      }
    },

    rejectIncomingCall(reason = "rejected") {
      if (this.socket && this.socket.connected && this.callPeer?.id) {
        this.socket.emit("reject_call", {
          callerId: this.callPeer.id,
          chatId: this.callPeer.chatId,
          reason
        });
      }
      this.cleanupCallState();
    },

    async handleCallAccepted(payload) {
      if (this.callState !== "calling" || !this.peerConnection || !payload?.answer) return;

      if (this.callRingTimeout) {
        clearTimeout(this.callRingTimeout);
        this.callRingTimeout = null;
      }

      try {
        await this.peerConnection.setRemoteDescription(
          new RTCSessionDescription(payload.answer)
        );
        await this.flushPendingIceCandidates();
        this.transitionToActiveCall();
      } catch (err) {
        console.error("Failed to apply remote WebRTC answer:", err);
        if (typeof showToast === "function") {
          showToast("Failed to establish audio call.", "error");
        }
        this.endCall(true);
      }
    },

    handleCallRejected(payload) {
      if (this.callState === "idle") return;
      if (payload?.cancelledElsewhere) {
        if (payload?.callerId && this.callPeer?.id && payload.callerId !== this.callPeer.id) {
          return;
        }
        if (typeof showToast === "function") {
          showToast("Call declined on another device.", "info");
        }
        this.cleanupCallState();
        return;
      }
      const peerName = payload?.receiverName || this.callPeer?.name || "User";
      let msg = `${peerName} declined the call.`;
      if (payload?.reason === "busy") {
        msg = `${peerName} is currently on another call.`;
      } else if (payload?.reason === "timeout") {
        msg = `${peerName} did not answer.`;
      }
      if (typeof showToast === "function") {
        showToast(msg, "info");
      }
      this.cleanupCallState();
    },

    handleCallAnsweredElsewhere(payload) {
      if (this.callState !== "incoming") return;
      if (payload?.callerId && this.callPeer?.id && payload.callerId !== this.callPeer.id) {
        return;
      }
      if (typeof showToast === "function") {
        showToast(payload?.message || "Call answered on another device", "info");
      }
      this.cleanupCallState();
    },

    handleCallUnavailable(payload) {
      if (this.callState !== "calling") return;
      if (typeof showToast === "function") {
        showToast(payload?.message || "User is currently offline.", "warning");
      }
      this.cleanupCallState();
    },

    async handleRemoteIceCandidate(payload) {
      if (!payload?.candidate) return;
      if (payload?.fromUserId && this.callPeer?.id && payload.fromUserId !== this.callPeer.id) {
        return;
      }

      if (this.peerConnection && this.peerConnection.remoteDescription) {
        try {
          await this.peerConnection.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch (err) {
          console.warn("Error adding remote ICE candidate:", err);
        }
      } else if (this.callState !== "idle") {
        this.pendingIceCandidates.push(payload.candidate);
      }
    },

    handleRemoteEndCall(payload) {
      if (this.callState === "idle") return;
      if (payload?.syncedFromOtherDevice) {
        if (payload?.targetId && this.callPeer?.id && payload.targetId !== this.callPeer.id) {
          return;
        }
        this.cleanupCallState();
        return;
      }
      if (payload?.fromUserId && this.callPeer?.id && payload.fromUserId !== this.callPeer.id) {
        return;
      }
      if (typeof showToast === "function") {
        showToast(
          payload?.reason === "disconnected"
            ? "Call ended because the other user disconnected."
            : "Masked call ended.",
          "info"
        );
      }
      this.cleanupCallState();
    },

    transitionToActiveCall() {
      if (this.callState === "idle") return;
      if (this.callRingTimeout) {
        clearTimeout(this.callRingTimeout);
        this.callRingTimeout = null;
      }
      this.callState = "active";
      if (!this.callTimerInterval) {
        this.callDurationSeconds = 0;
        this.callTimerInterval = setInterval(() => {
          this.callDurationSeconds += 1;
        }, 1000);
      }
      this.$nextTick(() => {
        if (window.lucide) window.lucide.createIcons();
      });
    },

    toggleCallMute() {
      if (!this.localStream) return;
      this.isCallMuted = !this.isCallMuted;
      this.localStream.getAudioTracks().forEach((track) => {
        track.enabled = !this.isCallMuted;
      });
      this.$nextTick(() => {
        if (window.lucide) window.lucide.createIcons();
      });
    },

    endCall(emitSignal = true) {
      if (emitSignal && this.socket && this.socket.connected && this.callPeer?.id) {
        if (this.callState === "incoming") {
          this.socket.emit("reject_call", {
            callerId: this.callPeer.id,
            chatId: this.callPeer.chatId,
            reason: "rejected"
          });
        } else {
          this.socket.emit("end_call", {
            targetId: this.callPeer.id,
            chatId: this.callPeer.chatId,
            reason: "ended"
          });
        }
      }
      this.cleanupCallState();
    },

    cleanupCallState() {
      if (this.callTimerInterval) {
        clearInterval(this.callTimerInterval);
        this.callTimerInterval = null;
      }
      if (this.callRingTimeout) {
        clearTimeout(this.callRingTimeout);
        this.callRingTimeout = null;
      }
      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => track.stop());
        this.localStream = null;
      }
      if (this.peerConnection) {
        this.peerConnection.onicecandidate = null;
        this.peerConnection.ontrack = null;
        this.peerConnection.onconnectionstatechange = null;
        this.peerConnection.oniceconnectionstatechange = null;
        try {
          this.peerConnection.close();
        } catch (e) {}
        this.peerConnection = null;
      }
      const audioEl = document.getElementById("webrtc-remote-audio");
      if (audioEl) {
        audioEl.srcObject = null;
      }
      this.callModalOpen = false;
      this.callState = "idle";
      this.callPeer = null;
      this.incomingOffer = null;
      this.pendingIceCandidates = [];
      this.isCallMuted = false;
      this.callDurationSeconds = 0;
    },

    async openNewChatModal() {
      this.showNewChatModal = true;
      this.userSearchQuery = "";
      this.$nextTick(() => {
        const input = document.getElementById("new-chat-user-search");
        if (input) input.focus();
        if (window.lucide) window.lucide.createIcons();
      });
      await this.fetchUserSearchResults();
    },

    closeNewChatModal() {
      this.showNewChatModal = false;
      this.userSearchQuery = "";
      if (this.userSearchTimer) {
        clearTimeout(this.userSearchTimer);
        this.userSearchTimer = null;
      }
    },

    onUserSearchInput() {
      if (this.userSearchTimer) {
        clearTimeout(this.userSearchTimer);
      }
      this.userSearchTimer = setTimeout(() => {
        this.fetchUserSearchResults();
      }, 250);
    },

    async fetchUserSearchResults() {
      this.isSearchingUsers = true;
      try {
        if (typeof searchUsers === "function") {
          const users = await searchUsers(this.userSearchQuery || "");
          this.userSearchResults = Array.isArray(users) ? users : [];
        } else {
          this.userSearchResults = [];
        }
      } catch (err) {
        console.error("Error searching users:", err);
        this.userSearchResults = [];
      } finally {
        this.isSearchingUsers = false;
        this.$nextTick(() => {
          if (window.lucide) window.lucide.createIcons();
        });
      }
    },

    async startChatWithUser(user) {
      if (!user || !user.id || this.isCreatingChat) return;
      if (typeof createChat !== "function") return;

      this.isCreatingChat = true;
      this.creatingChatUserId = user.id;

      try {
        const createdChat = await createChat({ participantId: user.id });
        if (!createdChat || !createdChat.id) {
          throw new Error("Invalid chat response from server.");
        }

        this.closeNewChatModal();
        await this.loadChats();
        await this.selectChat(createdChat.id);

        if (typeof showToast === "function") {
          showToast(`Chat with ${user.name} is ready!`, "success");
        }
      } catch (err) {
        console.error("Failed to start new chat:", err);
        if (typeof showToast === "function") {
          showToast(err?.message || "Could not start conversation.", "error");
        }
      } finally {
        this.isCreatingChat = false;
        this.creatingChatUserId = null;
      }
    }
  };
}


/* ========================================================================= */
/* 4. COMMUNITY PAGE CONTROLLER                                              */
/* ========================================================================= */

/**
 * Alpine.js state controller for the community hubs page (community.html).
 * Manages campus tribes and city chapter feeds, interactive membership toggling,
 * category filtering (Joined, Campus, City), and feed post creation.
 *
 * @function communityApp
 * @returns {Object} Reactive Alpine.js community model
 */
function communityApp() {
  return {
    communities: [],
    activeCommunityId: null,
    activeCommunity: null,
    activeTab: "all", // 'all' | 'joined' | 'campus' | 'city'
    searchQuery: "",
    isLoadingCommunities: true,
    communitiesError: "",
    newPostContent: "",
    newPostTag: "#Update",
    newPostImage: null,
    isSubmittingPost: false,
    showCreateCommunityModal: false,
    isCreatingCommunity: false,
    newComm: {
      name: "",
      category: "Campus Tribe",
      city: "Bengaluru",
      description: ""
    },
    connectionStatuses: {},

    async init() {
      if (typeof fetchCurrentAuthUser === "function") {
        try {
          await fetchCurrentAuthUser();
        } catch (e) {}
      }
      await this.loadCommunities();
      await this.syncConnectionStatuses();
      if (window.lucide) window.lucide.createIcons();
    },

    formatRelativeTime(isoStr) {
      if (!isoStr) return "Just now";
      const date = new Date(isoStr);
      if (Number.isNaN(date.getTime())) return "Just now";
      const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
      if (diffSec < 60) return "Just now";
      const mins = Math.floor(diffSec / 60);
      if (mins < 60) return `${mins}m ago`;
      const hrs = Math.floor(mins / 60);
      if (hrs < 24) return `${hrs}h ago`;
      const days = Math.floor(hrs / 24);
      if (days < 7) return `${days}d ago`;
      return date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    },

    normalizeCommunityPost(rawPost) {
      if (!rawPost) return null;
      const authorObj = rawPost.author || {};
      const authorName = authorObj.name || "JhoomRahi Member";
      const authorAvatar = authorObj.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(authorName)}&background=6366f1&color=fff`;
      const authorRole = authorObj.role
        ? (typeof formatRoleLabel === "function" ? formatRoleLabel(authorObj.role) : authorObj.role)
        : "Member";

      return {
        id: rawPost.id,
        content: rawPost.content || "",
        image: rawPost.image || null,
        tags: Array.isArray(rawPost.tags) ? rawPost.tags : [],
        likes: typeof rawPost.likesCount === "number" ? rawPost.likesCount : (rawPost.likes || 0),
        isLiked: Boolean(rawPost.isLiked),
        commentsCount: rawPost.commentsCount || 0,
        timeAgo: rawPost.timeAgo || this.formatRelativeTime(rawPost.createdAt),
        author: {
          id: authorObj.id || rawPost.authorId || null,
          name: authorName,
          role: authorRole,
          avatar: authorAvatar,
          verified: Boolean(authorObj.isVerified || authorObj.verified)
        }
      };
    },

    normalizeCommunity(rawComm) {
      if (!rawComm) return null;
      const currentUserId = window.__currentUser?.id || null;
      const count = typeof rawComm.membersCount === "number"
        ? rawComm.membersCount
        : (typeof rawComm.members === "number" ? rawComm.members : (Array.isArray(rawComm.members) ? rawComm.members.length : 0));

      const isJoined = rawComm.isJoined !== undefined
        ? Boolean(rawComm.isJoined)
        : Boolean(currentUserId && Array.isArray(rawComm.members) && rawComm.members.some((m) => m.id === currentUserId));

      const membersDisplay = count >= 1000
        ? `${(count / 1000).toFixed(1)}k members`
        : `${count} member${count === 1 ? "" : "s"}`;

      const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(rawComm.name || "Community")}&background=6366f1&color=fff`;
      const posts = Array.isArray(rawComm.posts)
        ? rawComm.posts.map((p) => this.normalizeCommunityPost(p)).filter(Boolean)
        : [];

      return {
        ...rawComm,
        membersCount: count,
        membersDisplay,
        isJoined,
        avatar: rawComm.avatar || fallbackAvatar,
        coverImg: rawComm.coverImg || "https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?w=800",
        description: rawComm.description || `${rawComm.category || "Community"} in ${rawComm.city || "India"}`,
        posts
      };
    },

    messagingAuthorKey: null,

    async messageAuthor(author) {
      if (typeof requireLogin === "function" && !requireLogin("chat")) {
        return;
      }
      if (!author) {
        window.location.href = "chat.html";
        return;
      }

      const key = author.id || author.name || "user";
      if (this.messagingAuthorKey === key) return;
      this.messagingAuthorKey = key;

      try {
        let targetUserId = author.id || null;

        if (!targetUserId && author.name && typeof searchUsers === "function") {
          const matches = await searchUsers(author.name);
          const exact = (matches || []).find(
            (u) => u.name && u.name.toLowerCase() === author.name.toLowerCase()
          );
          targetUserId = exact?.id || matches?.[0]?.id || null;
        }

        if (targetUserId && typeof createChat === "function") {
          const chat = await createChat({ participantId: targetUserId });
          if (chat && chat.id) {
            window.location.href = `chat.html?id=${encodeURIComponent(chat.id)}`;
            return;
          }
        }

        if (typeof showToast === "function") {
          showToast(`Opening messages to chat with ${author.name || "member"}...`, "info");
        }
        window.location.href = "chat.html";
      } catch (err) {
        console.error("Failed to start chat with author:", err);
        if (typeof showToast === "function") {
          showToast(err?.message || "Unable to open chat right now.", "error");
        }
      } finally {
        this.messagingAuthorKey = null;
      }
    },

    async syncConnectionStatuses() {
      const authUser = window.__currentUser;
      if (!authUser || typeof getConnections !== "function") {
        this.connectionStatuses = {};
        return;
      }
      try {
        const rows = await getConnections();
        const map = {};
        (Array.isArray(rows) ? rows : []).forEach((row) => {
          const isSender = row.senderId === authUser.id;
          const peer = isSender ? row.receiver : row.sender;
          if (!peer) return;
          const state = row.status === "ACCEPTED" ? "connected" : (row.status === "PENDING" ? "pending" : null);
          if (state) {
            if (peer.name) map[peer.name] = state;
            if (peer.id) map[peer.id] = state;
          }
        });
        this.connectionStatuses = map;
      } catch (e) {
        this.connectionStatuses = {};
      }
    },

    async connectWith(author) {
      if (typeof requireLogin === "function" && !requireLogin("connect")) {
        return;
      }
      if (!author || !author.name) return;
      const statusKey = author.id || author.name;
      const currentStatus = this.connectionStatuses[author.id] || this.connectionStatuses[author.name];
      if (currentStatus === "pending" || currentStatus === "connected") {
        return;
      }
      if (!author.id || typeof sendConnectionRequest !== "function") {
        if (typeof showToast === "function") {
          showToast("Cannot send connection request to this user.", "warning");
        }
        return;
      }

      const prevStatuses = { ...this.connectionStatuses };
      // Optimistic update
      this.connectionStatuses = {
        ...this.connectionStatuses,
        [author.name]: "pending",
        [author.id]: "pending"
      };

      try {
        await sendConnectionRequest(author.id);
        if (typeof showToast === "function") {
          showToast(`Connection request sent to ${author.name}!`, "success");
        }
      } catch (err) {
        if (err && err.status === 409) {
          this.connectionStatuses = {
            ...this.connectionStatuses,
            [author.name]: "pending",
            [author.id]: "pending"
          };
        } else {
          // Rollback on failure
          this.connectionStatuses = prevStatuses;
          if (typeof showToast === "function") {
            showToast(err?.message || "Could not send request. Reverted.", "error");
          }
        }
        console.error("Connection request failed:", err);
      }

      this.$nextTick(() => {
        if (window.lucide) window.lucide.createIcons();
      });
    },

    async loadCommunities() {
      this.isLoadingCommunities = true;
      this.communitiesError = "";
      try {
        const raw = typeof getCommunities === "function" ? await getCommunities({ limit: 50 }) : [];
        this.communities = (Array.isArray(raw) ? raw : [])
          .map((c) => this.normalizeCommunity(c))
          .filter(Boolean);

        if (this.communities.length > 0) {
          const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
          const requestedId = urlParams ? urlParams.get("id") : null;
          const hasRequested = requestedId && this.communities.some((c) => c.id === requestedId);
          const stillExists = this.activeCommunityId && this.communities.some((c) => c.id === this.activeCommunityId);
          this.selectCommunity(hasRequested ? requestedId : stillExists ? this.activeCommunityId : this.communities[0].id);
        } else {
          this.activeCommunityId = null;
          this.activeCommunity = null;
        }
      } catch (err) {
        console.error("Error loading communities:", err);
        this.communities = [];
        this.activeCommunity = null;
        this.communitiesError = "Failed to load communities. Please try again.";
      } finally {
        this.isLoadingCommunities = false;
        this.$nextTick(() => {
          if (window.lucide) window.lucide.createIcons();
        });
      }
    },

    get filteredCommunities() {
      let list = this.communities || [];

      if (this.activeTab === "joined") {
        list = list.filter(c => c.isJoined);
      } else if (this.activeTab === "campus") {
        list = list.filter(c => c.category === "Campus Tribe");
      } else if (this.activeTab === "city") {
        list = list.filter(c => c.category === "City Chapter" || c.category === "Housing Network");
      }

      if (this.searchQuery && this.searchQuery.trim()) {
        const q = this.searchQuery.toLowerCase().trim();
        list = list.filter(c =>
          c.name.toLowerCase().includes(q) ||
          c.city.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q)
        );
      }

      return list;
    },

    async selectCommunity(id) {
      this.activeCommunityId = id;
      this.activeCommunity = this.communities.find(c => c.id === id) || null;
      if (typeof getCommunityById === "function" && id) {
        try {
          const fresh = await getCommunityById(id);
          if (fresh) {
            const normalized = this.normalizeCommunity(fresh);
            const idx = this.communities.findIndex(c => c.id === id);
            if (idx > -1) this.communities[idx] = normalized;
            if (this.activeCommunityId === id) {
              this.activeCommunity = normalized;
            }
          }
        } catch (e) {}
      }
      this.$nextTick(() => {
        if (window.lucide) window.lucide.createIcons();
      });
    },

    async createNewCommunity() {
      if (typeof requireAuth === "function" && !requireAuth()) return;
      const name = (this.newComm.name || "").trim();
      const city = (this.newComm.city || "").trim();
      if (name.length < 3 || city.length < 2) {
        if (typeof showToast === "function") showToast("Please provide community name (3+ chars) and city.", "warning");
        return;
      }

      this.isCreatingCommunity = true;
      try {
        const payload = {
          name,
          category: this.newComm.category || "Campus Tribe",
          city
        };
        if (this.newComm.description && this.newComm.description.trim()) {
          payload.description = this.newComm.description.trim();
        }
        const createdRaw = await createCommunity(payload);
        if (!createdRaw || !createdRaw.id) {
          throw new Error("Server did not return a valid community ID.");
        }
        const normalized = this.normalizeCommunity({ ...createdRaw, isJoined: true });
        this.communities.unshift(normalized);
        this.showCreateCommunityModal = false;
        this.newComm = { name: "", category: "Campus Tribe", city: "Bengaluru", description: "" };
        await this.selectCommunity(normalized.id);
        if (typeof showToast === "function") {
          showToast(`Community "${normalized.name}" created!`, "success");
        }
      } catch (err) {
        console.error("Failed to create community:", err);
      } finally {
        this.isCreatingCommunity = false;
      }
    },

    async toggleMembership(comm) {
      if (typeof requireAuth === "function" && !requireAuth()) {
        return;
      }
      if (!comm || typeof toggleCommunityJoin !== "function") return;
      const wasJoined = Boolean(comm.isJoined);

      try {
        const updatedRaw = await toggleCommunityJoin(comm.id, wasJoined);
        comm.isJoined = !wasJoined;
        const nextCount = typeof updatedRaw?.membersCount === "number"
          ? updatedRaw.membersCount
          : (comm.isJoined ? comm.membersCount + 1 : Math.max(0, comm.membersCount - 1));
        comm.membersCount = nextCount;
        comm.membersDisplay = nextCount >= 1000
          ? `${(nextCount / 1000).toFixed(1)}k members`
          : `${nextCount} member${nextCount === 1 ? "" : "s"}`;

        if (typeof showToast === "function") {
          if (comm.isJoined) {
            showToast(`Welcome! You joined ${comm.name} 🎉`, "success");
          } else {
            showToast(`You left ${comm.name}`, "info");
          }
        }
      } catch (err) {
        console.error("Failed to toggle community membership:", err);
      }
    },

    async handlePostImageSelect(event) {
      const file = event?.target?.files?.[0];
      if (!file) return;
      try {
        if (typeof readImageFileAsBase64 === "function") {
          this.newPostImage = await readImageFileAsBase64(file);
        }
      } catch (err) {
        if (typeof showToast === "function") {
          showToast(err?.message || "Failed to load selected image.", "error");
        }
        event.target.value = "";
        this.newPostImage = null;
      }
    },

    clearPostImage() {
      this.newPostImage = null;
      const fileInput = document.getElementById("community-post-image-input");
      if (fileInput) fileInput.value = "";
    },

    async submitPost() {
      if (typeof requireAuth === "function" && !requireAuth()) {
        return;
      }
      const content = this.newPostContent ? this.newPostContent.trim() : "";
      if (!content || !this.activeCommunity) return;

      if (containsPhonePII(content)) {
        showRedWarningToast("⚠️ Phone numbers cannot be posted publicly in community feeds. Use masked in-app chat!");
        return;
      }

      this.isSubmittingPost = true;

      const payload = {
        content,
        tags: [this.newPostTag || "#Update"]
      };
      if (this.newPostImage) {
        payload.image = this.newPostImage;
      }

      try {
        const createdRaw = await createCommunityPost(this.activeCommunity.id, payload);
        const createdPost = this.normalizeCommunityPost(createdRaw);

        if (!this.activeCommunity.posts) {
          this.activeCommunity.posts = [];
        }
        if (createdPost) {
          this.activeCommunity.posts.unshift(createdPost);
        }

        this.newPostContent = "";
        this.clearPostImage();

        if (typeof confetti === "function") {
          confetti({
            particleCount: 50,
            spread: 60,
            origin: { y: 0.7 }
          });
        }

        if (typeof showToast === "function") {
          showToast("Post shared with community feed!", "success");
        }
      } catch (err) {
        console.error("Failed to publish community post:", err);
      } finally {
        this.isSubmittingPost = false;
        this.$nextTick(() => {
          if (window.lucide) window.lucide.createIcons();
        });
      }
    },

    async togglePostLike(post) {
      if (!post || !this.activeCommunity) return;
      if (typeof requireAuth === "function" && !requireAuth()) return;

      const nextAction = post.isLiked ? "unlike" : "like";
      post.isLiked = !post.isLiked;
      post.likes = post.isLiked ? post.likes + 1 : Math.max(0, post.likes - 1);

      if (typeof toggleCommunityPostLike === "function") {
        try {
          const updated = await toggleCommunityPostLike(this.activeCommunity.id, post.id, nextAction);
          if (updated && typeof updated.likesCount === "number") {
            post.likes = updated.likesCount;
          }
        } catch (e) {}
      }
    }
  };
}


/* ========================================================================= */
/* 5. ROUTE UNBLOCKER FOR PHASE 5 PAGES                                      */
/* ========================================================================= */
// Ensures clicking dashboard, chat, or community links anywhere in the app never triggers placeholder toasts
document.addEventListener("DOMContentLoaded", () => {
  setTimeout(() => {
    document.querySelectorAll('a[href*="dashboard.html"], a[href*="chat.html"], a[href*="community.html"]').forEach((link) => {
      const clone = link.cloneNode(true);
      if (link.parentNode) {
        link.parentNode.replaceChild(clone, link);
      }
    });
  }, 10);
});
