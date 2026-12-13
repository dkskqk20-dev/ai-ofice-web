(() => {
  const CONFIG = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = (CONFIG.RELAY_URL || "").replace(/\/+$/, "");
  const CLIENT_ID = CONFIG.GOOGLE_CLIENT_ID || "";

  // Session keys
  const KEY_TOKEN = "ai_office_session_token";
  const KEY_USER = "ai_office_session_user";
  const KEY_ROOM_MODE = "ai_office_room_mode"; // "single" | "meeting"
  const KEY_ROOM_TURNS = "ai_office_room_turns"; // 4 | 6 | 8
  const KEY_ROOM_TARGET = "ai_office_room_target"; // "agent-room" | "pickle"
  const KEY_DIRECTIVE_TARGET = "ai_office_directive_target"; // "agent-room" | "pickle"

  // DOM Elements
  const elLoginGate = document.getElementById("login-gate");
  const elMainShell = document.getElementById("main-shell");
  const elLoginError = document.getElementById("login-error");
  const elUserEmail = document.getElementById("user-email");
  const elLogoutBtn = document.getElementById("logout-btn");

  const elTabDirective = document.getElementById("tab-directive");
  const elTabRoom = document.getElementById("tab-room");
  const elPanelDirective = document.getElementById("panel-directive");
  const elPanelRoom = document.getElementById("panel-room");

  // Directive Tab
  const elDirectiveForm = document.getElementById("directive-form");
  const elDirectiveInput = document.getElementById("directive-input");
  const elDirectiveList = document.getElementById("directive-list");
  const elDirectiveRefreshBtn = document.getElementById("directive-refresh-btn");
  const directivePills = document.querySelectorAll("[data-directive-target]");

  // Room Tab
  const elRoomFeed = document.getElementById("room-feed");
  const elRoomStatus = document.getElementById("room-status");
  const elRoomClearBtn = document.getElementById("room-clear-btn");
  const elRoomRestoreBtn = document.getElementById("room-restore-btn");
  const elRoomRefreshBtn = document.getElementById("room-refresh-btn");
  const elModeSingleBtn = document.getElementById("mode-single-btn");
  const elModeMeetingBtn = document.getElementById("mode-meeting-btn");
  const elTurnPills = document.getElementById("turn-pills");
  const elSingleTargetPills = document.getElementById("single-target-pills");
  const elModeGuide = document.getElementById("mode-guide");
  const elRoomForm = document.getElementById("room-form");
  const elRoomInput = document.getElementById("room-input");
  const turnButtons = document.querySelectorAll("[data-turns]");
  const singleTargetButtons = document.querySelectorAll("[data-room-target]");

  // In-memory UI state
  let sessionToken = sessionStorage.getItem(KEY_TOKEN) || "";
  let activeTab = "directive";
  let directiveTimer = null;
  let roomTimer = null;
  let isRoomCleared = false;
  let cachedFeedItems = [];

  // Helpers
  function setLoginError(msg) {
    if (!msg) {
      elLoginError.textContent = "";
      elLoginError.classList.add("hidden");
    } else {
      elLoginError.textContent = msg;
      elLoginError.classList.remove("hidden");
    }
  }

  function logout() {
    sessionStorage.removeItem(KEY_TOKEN);
    sessionStorage.removeItem(KEY_USER);
    sessionToken = "";
    clearInterval(directiveTimer);
    clearInterval(roomTimer);
    elMainShell.classList.add("hidden");
    elLoginGate.classList.remove("hidden");
    setLoginError("");
    renderGoogleButton();
  }

  async function apiFetch(path, options = {}) {
    if (!sessionToken) {
      logout();
      throw new Error("No session token");
    }
    const headers = Object.assign(
      {
        Accept: "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      options.headers || {}
    );
    if (options.body && typeof options.body === "object" && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }

    let resp;
    try {
      resp = await fetch(`${RELAY_URL}${path}`, Object.assign({}, options, { headers }));
    } catch (err) {
      throw new Error(`서버 통신 실패: ${err.message}`);
    }

    if (resp.status === 401) {
      logout();
      throw new Error("세션이 만료되었습니다. 다시 로그인해 주세요.");
    }

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = data.detail || `HTTP ${resp.status}`;
      throw new Error(msg);
    }
    return data;
  }

  // Google GSI Init
  function renderGoogleButton() {
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setTimeout(renderGoogleButton, 200);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: handleGoogleCredentialResponse,
      auto_select: false,
    });
    const btnContainer = document.getElementById("google-signin-btn");
    btnContainer.innerHTML = "";
    window.google.accounts.id.renderButton(btnContainer, {
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "pill",
      width: 260,
    });
  }

  async function handleGoogleCredentialResponse(response) {
    try {
      setLoginError("로그인 확인 중...");
      const res = await fetch(`${RELAY_URL}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ credential: response.credential }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "로그인 실패");
      }
      sessionToken = data.token;
      sessionStorage.setItem(KEY_TOKEN, data.token);
      sessionStorage.setItem(KEY_USER, JSON.stringify(data.user || {}));
      setLoginError("");
      enterMainApp(data.user);
    } catch (err) {
      setLoginError(err.message || "Google 로그인에 실패했습니다.");
    }
  }

  function enterMainApp(user) {
    elLoginGate.classList.add("hidden");
    elMainShell.classList.remove("hidden");
    elUserEmail.textContent = (user && user.email) || "";
    switchTab(activeTab);
    startPolling();
  }

  // Tabs
  function switchTab(tab) {
    activeTab = tab;
    if (tab === "directive") {
      elTabDirective.classList.add("active");
      elTabDirective.setAttribute("aria-selected", "true");
      elTabRoom.classList.remove("active");
      elTabRoom.setAttribute("aria-selected", "false");
      elPanelDirective.classList.remove("hidden");
      elPanelRoom.classList.add("hidden");
      fetchDirectiveData();
    } else {
      elTabRoom.classList.add("active");
      elTabRoom.setAttribute("aria-selected", "true");
      elTabDirective.classList.remove("active");
      elTabDirective.setAttribute("aria-selected", "false");
      elPanelRoom.classList.remove("hidden");
      elPanelDirective.classList.add("hidden");
      fetchRoomData();
    }
  }

  // Polling management
  function startPolling() {
    clearInterval(directiveTimer);
    clearInterval(roomTimer);
    // 25s polling for directives
    directiveTimer = setInterval(() => {
      if (sessionToken && activeTab === "directive") {
        fetchDirectiveData();
      }
    }, 25000);
    // 28s polling for room feed
    roomTimer = setInterval(() => {
      if (sessionToken && activeTab === "room") {
        fetchRoomData();
      }
    }, 28000);
  }

  // Tab 1: Directive logic
  function getDirectiveTarget() {
    return sessionStorage.getItem(KEY_DIRECTIVE_TARGET) || "agent-room";
  }

  function setDirectiveTarget(target) {
    sessionStorage.setItem(KEY_DIRECTIVE_TARGET, target);
    directivePills.forEach((p) => {
      p.classList.toggle("active", p.dataset.directiveTarget === target);
    });
  }

  async function fetchDirectiveData() {
    try {
      const [pendingRes, doneRes] = await Promise.all([
        apiFetch("/api/muse-chat/pending"),
        apiFetch("/api/muse-chat/replies?limit=30"),
      ]);
      const pendingItems = (pendingRes && pendingRes.items) || [];
      const doneItems = (doneRes && doneRes.items) || [];

      // Auto-ack pending/done items on screen
      const unackedDone = doneItems.filter((i) => !i.acked).map((i) => i.id);
      if (unackedDone.length > 0) {
        apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: { ids: unackedDone },
        }).catch(() => {});
      }

      renderDirectiveList(pendingItems, doneItems);
    } catch (err) {
      console.warn("Directive fetch error:", err);
    }
  }

  function renderDirectiveList(pending, done) {
    elDirectiveList.innerHTML = "";
    const all = [...pending, ...done];
    if (all.length === 0) {
      elDirectiveList.innerHTML = '<div class="empty-state">아직 전송된 지시가 없습니다.</div>';
      return;
    }

    all.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));

    all.forEach((item) => {
      const card = document.createElement("div");
      card.className = "directive-item";

      const targetLabel =
        item.source === "pickle" ? "🟢 피클AI" : item.source === "agent-room" ? "🟣 메타 뮤즈" : "🌐 웹";
      const isDone = item.status === "done";
      const statusBadge = isDone
        ? '<span class="badge done">답변 완료</span>'
        : '<span class="badge pending">답변 대기 중</span>';

      const timeStr = item.created_at ? new Date(item.created_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "";

      let answerHtml = "";
      if (isDone && item.reply) {
        answerHtml = `<div class="directive-a">${escapeHtml(item.reply)}</div>`;
      } else {
        answerHtml = '<div class="directive-a" style="color:var(--muted)">비서가 지시를 확인하고 답변을 준비하고 있습니다...</div>';
      }

      card.innerHTML = `
        <div class="directive-meta">
          <span>${targetLabel}</span>
          <div style="display:flex;align-items:center;gap:6px">
            ${statusBadge}
            <span>${timeStr}</span>
          </div>
        </div>
        <div class="directive-q">${escapeHtml(item.message || "")}</div>
        ${answerHtml}
      `;
      elDirectiveList.appendChild(card);
    });
  }

  // Tab 2: Room Logic
  function getRoomMode() {
    return sessionStorage.getItem(KEY_ROOM_MODE) || "meeting";
  }

  function getRoomTurns() {
    return parseInt(sessionStorage.getItem(KEY_ROOM_TURNS) || "4", 10);
  }

  function getRoomTarget() {
    return sessionStorage.getItem(KEY_ROOM_TARGET) || "agent-room";
  }

  function updateRoomModeUI() {
    const mode = getRoomMode();
    const turns = getRoomTurns();
    const target = getRoomTarget();

    elModeSingleBtn.classList.toggle("active", mode === "single");
    elModeMeetingBtn.classList.toggle("active", mode === "meeting");

    if (mode === "meeting") {
      elTurnPills.classList.remove("hidden");
      elSingleTargetPills.classList.add("hidden");
      turnButtons.forEach((b) => {
        b.classList.toggle("active", parseInt(b.dataset.turns, 10) === turns);
      });
      elModeGuide.textContent = `메타 뮤즈 ↔ 피클AI가 ${turns}턴 동안 자동으로 의견을 주고받아요.`;
      elRoomInput.placeholder = `${turns}턴 자동 회의 주제를 입력하세요...`;
    } else {
      elTurnPills.classList.add("hidden");
      elSingleTargetPills.classList.remove("hidden");
      singleTargetButtons.forEach((b) => {
        b.classList.toggle("active", b.dataset.roomTarget === target);
      });
      const targetLabel = target === "pickle" ? "피클AI" : "메타 뮤즈";
      elModeGuide.textContent = `${targetLabel}에게 바로 물어보고 1회 답변을 받아요.`;
      elRoomInput.placeholder = `${targetLabel}에게 질문할 내용을 입력하세요...`;
    }
  }

  async function fetchRoomData() {
    try {
      const data = await apiFetch("/api/agent-chat/feed?limit=100");
      cachedFeedItems = (data && data.items) || [];
      renderRoomFeed(cachedFeedItems);
      updateRoomStatusText(cachedFeedItems);
    } catch (err) {
      console.warn("Room feed fetch error:", err);
    }
  }

  function updateRoomStatusText(items) {
    const hasPending = items.some((i) => i.status === "pending");
    if (hasPending) {
      elRoomStatus.textContent = "다음 답변을 기다려요...";
      elRoomStatus.className = "status-text waiting";
    } else {
      elRoomStatus.textContent = "28초마다 동기화 중";
      elRoomStatus.className = "status-text";
    }
  }

  function cleanFirstTurnMessage(msg) {
    // Strip "[자동 회의 n/max] 주제: " prefix if present
    const regex = /^\[자동 회의 \d+\/\d+\] 주제:\s*/i;
    return msg.replace(regex, "");
  }

  function renderRoomFeed(items) {
    elRoomFeed.innerHTML = "";
    if (isRoomCleared || items.length === 0) {
      elRoomFeed.innerHTML = '<div class="empty-state">대화 내용이 없습니다. 새로운 질문이나 회의를 시작해 보세요!</div>';
      return;
    }

    items.forEach((item) => {
      const isMeeting = Boolean(item.meeting_id && item.max_turns > 1);
      const turnIndex = item.turn_index || 1;
      const maxTurns = item.max_turns || 1;

      // Turn 2+ relay message condition:
      // If it's a meeting turn >= 2 and it's currently pending, show as a centered status pill instead of a yellow question bubble!
      if (isMeeting && turnIndex >= 2) {
        const nextTarget = item.source === "pickle" ? "피클AI" : "메타 뮤즈";
        const relayPill = document.createElement("div");
        relayPill.className = "relay-pill-row";
        relayPill.innerHTML = `
          <div class="relay-pill">
            <span>🤝 회의 ${turnIndex}/${maxTurns}</span>
            <span>·</span>
            <span>${nextTarget}에게 전달 중</span>
          </div>
        `;
        elRoomFeed.appendChild(relayPill);
      } else {
        // Turn 1 question (me / user initiated)
        const userRow = document.createElement("div");
        userRow.className = "msg-row me";

        const badgeHtml = isMeeting ? `<span class="meeting-badge">회의 1/${maxTurns}</span>` : "";
        const cleanMsg = isMeeting ? cleanFirstTurnMessage(item.message) : item.message;
        const timeStr = item.created_at ? new Date(item.created_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "";

        userRow.innerHTML = `
          <div class="avatar me">나</div>
          <div class="msg-col">
            <div class="msg-header">
              <span class="sender-name">나</span>
              ${badgeHtml}
            </div>
            <div class="bubble me">${escapeHtml(cleanMsg)}</div>
            <span class="msg-time">${timeStr}</span>
          </div>
        `;
        elRoomFeed.appendChild(userRow);
      }

      // If item has a reply (done), render the answering assistant's bubble!
      if (item.status === "done" && item.reply) {
        // Answering party:
        // For turn 1 (source='agent-room'), respondent is Muse
        // For turn 2 (source='pickle'), respondent is Pickle
        const isPickle = item.source === "pickle";
        const assistantRow = document.createElement("div");
        assistantRow.className = "msg-row";

        const avatarClass = isPickle ? "pickle" : "muse";
        const avatarText = isPickle ? "ㅍ" : "M";
        const senderLabel = isPickle ? "피클AI" : "메타 뮤즈";
        const bubbleClass = isPickle ? "pickle" : "muse";
        const badgeHtml = isMeeting ? `<span class="meeting-badge">회의 ${turnIndex}/${maxTurns}</span>` : "";
        const timeStr = item.replied_at ? new Date(item.replied_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "";

        assistantRow.innerHTML = `
          <div class="avatar ${avatarClass}">${avatarText}</div>
          <div class="msg-col">
            <div class="msg-header">
              <span class="sender-name">${senderLabel}</span>
              ${badgeHtml}
            </div>
            <div class="bubble ${bubbleClass}">${escapeHtml(item.reply)}</div>
            <span class="msg-time">${timeStr}</span>
          </div>
        `;
        elRoomFeed.appendChild(assistantRow);
      }
    });

    elRoomFeed.scrollTop = elRoomFeed.scrollHeight;
  }

  function escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }

  // Event Listeners
  elLogoutBtn.addEventListener("click", logout);

  elTabDirective.addEventListener("click", () => switchTab("directive"));
  elTabRoom.addEventListener("click", () => switchTab("room"));

  // Directive tab pills & form
  directivePills.forEach((p) => {
    p.addEventListener("click", () => setDirectiveTarget(p.dataset.directiveTarget));
  });

  elDirectiveRefreshBtn.addEventListener("click", fetchDirectiveData);

  elDirectiveForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = elDirectiveInput.value.trim();
    if (!text) return;
    const target = getDirectiveTarget();
    try {
      elDirectiveInput.disabled = true;
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: {
          message: text,
          source: target,
          meeting_turns: 1,
        },
      });
      elDirectiveInput.value = "";
      fetchDirectiveData();
    } catch (err) {
      alert(err.message || "지시 전송 실패");
    } finally {
      elDirectiveInput.disabled = false;
      elDirectiveInput.focus();
    }
  });

  // Room tab mode & turns
  elModeSingleBtn.addEventListener("click", () => {
    sessionStorage.setItem(KEY_ROOM_MODE, "single");
    updateRoomModeUI();
  });

  elModeMeetingBtn.addEventListener("click", () => {
    sessionStorage.setItem(KEY_ROOM_MODE, "meeting");
    updateRoomModeUI();
  });

  turnButtons.forEach((b) => {
    b.addEventListener("click", () => {
      sessionStorage.setItem(KEY_ROOM_TURNS, b.dataset.turns);
      updateRoomModeUI();
    });
  });

  singleTargetButtons.forEach((b) => {
    b.addEventListener("click", () => {
      sessionStorage.setItem(KEY_ROOM_TARGET, b.dataset.roomTarget);
      updateRoomModeUI();
    });
  });

  elRoomClearBtn.addEventListener("click", () => {
    isRoomCleared = true;
    elRoomClearBtn.classList.add("hidden");
    elRoomRestoreBtn.classList.remove("hidden");
    renderRoomFeed(cachedFeedItems);
  });

  elRoomRestoreBtn.addEventListener("click", () => {
    isRoomCleared = false;
    elRoomRestoreBtn.classList.add("hidden");
    elRoomClearBtn.classList.remove("hidden");
    renderRoomFeed(cachedFeedItems);
  });

  elRoomRefreshBtn.addEventListener("click", fetchRoomData);

  elRoomForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = elRoomInput.value.trim();
    if (!text) return;

    const mode = getRoomMode();
    const turns = mode === "meeting" ? getRoomTurns() : 1;
    const target = mode === "single" ? getRoomTarget() : "agent-room";

    try {
      elRoomInput.disabled = true;
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: {
          message: text,
          source: target,
          meeting_turns: turns,
        },
      });
      elRoomInput.value = "";
      isRoomCleared = false;
      elRoomRestoreBtn.classList.add("hidden");
      elRoomClearBtn.classList.remove("hidden");
      await fetchRoomData();
    } catch (err) {
      alert(err.message || "메시지 전송 실패");
    } finally {
      elRoomInput.disabled = false;
      elRoomInput.focus();
    }
  });

  // Initialization
  setDirectiveTarget(getDirectiveTarget());
  updateRoomModeUI();

  if (sessionToken) {
    const savedUser = JSON.parse(sessionStorage.getItem(KEY_USER) || "{}");
    enterMainApp(savedUser);
  } else {
    renderGoogleButton();
  }
})();
