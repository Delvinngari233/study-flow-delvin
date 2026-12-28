const STORAGE_KEY = "studyflow-v1";
const TIMER_KEY = "studyflow-timer-v1";
const ENCRYPTION_KEY_PREFIX = "studyflow-key-";
const supabaseConfig = window.STUDYFLOW_SUPABASE || {};
const cloudEnabled = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseConfig.url || "") &&
  typeof supabaseConfig.anonKey === "string" && supabaseConfig.anonKey.length > 20;
let supabaseClient = null;
let currentUser = null;
let localOnly = false;
const LOCAL_ONLY_KEY = "studyflow-local-mode";
let authMode = "signin";
let cloudSaveQueue = Promise.resolve();
let loadedUserId = null;
let authRequestId = 0;
let activeNote = null;
const aiConversation = [];
let aiSubjectId = null;
let timerInterval = null;
let timerRunning = false;
let timerRemaining = 3600;
let timerTotal = 3600;
let selectedPersona = "coach";
let encryptionKey = null;

// Web Crypto helpers
async function getOrCreateEncryptionKey(userId) {
  const keyName = ENCRYPTION_KEY_PREFIX + userId;
  let keyData = localStorage.getItem(keyName);
  if (keyData) {
    const rawKey = Uint8Array.from(atob(keyData), c => c.charCodeAt(0));
    return await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }
  // Generate new key
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const exported = await crypto.subtle.exportKey("raw", key);
  localStorage.setItem(keyName, btoa(String.fromCharCode(...new Uint8Array(exported))));
  return key;
}

async function encryptData(plaintext, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(plaintext));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  const result = new Uint8Array(iv.length + ciphertext.byteLength);
  result.set(iv);
  result.set(new Uint8Array(ciphertext), iv.length);
  return btoa(String.fromCharCode(...result));
}

async function decryptData(ciphertextB64, key) {
  const data = Uint8Array.from(atob(ciphertextB64), c => c.charCodeAt(0));
  const iv = data.slice(0, 12);
  const ciphertext = data.slice(12);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(decrypted));
}

// Apply user theme and accent color
function applyTheme() {
  const theme = data.profile?.theme || "system";
  const accent = normalizeHexColor(data.profile?.accentColor) || "#6659d9";
  if (theme === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
  const { r, g, b } = hexToRgb(accent);
  const dark = mixHex(accent, "#000000", 0.18);
  const light = mixHex(accent, "#ffffff", 0.86);
  const soft = mixHex(accent, "#ffffff", 0.72);
  const glow = `rgba(${r}, ${g}, ${b}, 0.28)`;

  document.documentElement.style.setProperty("--user-primary", accent);
  document.documentElement.style.setProperty("--user-primary-dark", dark);
  document.documentElement.style.setProperty("--user-primary-light", light);
  document.documentElement.style.setProperty("--user-primary-soft", soft);
  document.documentElement.style.setProperty("--user-primary-glow", glow);
  document.documentElement.style.setProperty("--user-primary-rgb", `${r}, ${g}, ${b}`);

  // Keep legacy variable names used by older styles.
  document.documentElement.style.setProperty("--primary", accent);
  document.documentElement.style.setProperty("--primary-dark", dark);
  document.documentElement.style.setProperty("--primary-light", light);

  // Update theme-color meta for PWA
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", accent);
}

function normalizeHexColor(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null;
}

function hexToRgb(hex) {
  const clean = normalizeHexColor(hex) || "#6659d9";
  return {
    r: parseInt(clean.slice(1, 3), 16),
    g: parseInt(clean.slice(3, 5), 16),
    b: parseInt(clean.slice(5, 7), 16),
  };
}

function mixHex(hexA, hexB, amount) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, amount));
  const channel = (key) => Math.round(a[key] + (b[key] - a[key]) * t);
  return `#${channel("r").toString(16).padStart(2, "0")}${channel("g").toString(16).padStart(2, "0")}${channel("b").toString(16).padStart(2, "0")}`;
}

// Generate accent color swatches
function renderAccentColorOptions() {
  const container = document.getElementById("accentColorOptions");
  if (!container) return;
  const presets = [
    "#6659d9", "#ec9a62", "#50a68d", "#d87183", "#4d8ec9", "#c58a3d",
    "#7a9b68", "#a855f7", "#ec4899", "#f97316", "#14b8a6", "#84cc16",
  ];
  const current = data.profile?.accentColor || "#6659d9";
  container.innerHTML = "";
  presets.forEach((color) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "color-option" + (color === current ? " selected" : "");
    btn.dataset.color = color;
    btn.style.setProperty("--swatch", color);
    btn.setAttribute("aria-label", color);
    btn.setAttribute("aria-pressed", color === current ? "true" : "false");
    btn.onclick = () => {
      document.querySelectorAll("#accentColorOptions .color-option").forEach((b) => {
        b.classList.remove("selected");
        b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("selected");
      btn.setAttribute("aria-pressed", "true");
      document.getElementById("customAccentColor").value = color;
      // Trigger live preview
      const evt = new Event("input", { bubbles: true });
      document.getElementById("customAccentColor").dispatchEvent(evt);
    };
    container.appendChild(btn);
  });
  // Custom color picker
  const customInput = document.getElementById("customAccentColor");
  customInput.value = current;
  customInput.oninput = () => {
    document.querySelectorAll("#accentColorOptions .color-option").forEach((b) => {
      b.classList.remove("selected");
      b.setAttribute("aria-pressed", "false");
    });
  };
}

try {
  const savedTimer = JSON.parse(localStorage.getItem(TIMER_KEY));
  if (savedTimer && Number.isFinite(savedTimer.remaining) && Number.isFinite(savedTimer.total)) {
    timerRemaining = Math.max(0, savedTimer.remaining);
    timerTotal = Math.max(1, savedTimer.total);
  }
} catch (_) {}

const defaultData = {
  profile: { name: "Alex Kim", role: "Student", weeklyGoalMinutes: 1140, theme: "system", accentColor: "#6659d9", remindersEnabled: false, reminderMinutes: 15 },
  studyAvailability: null,
  generatedWeeks: {},
  subjects: [
    { id: "math115", name: "Calculus", course: "MATH 115", color: "#6659d9", notes: [] },
    { id: "math116", name: "Discrete Maths", course: "MATH 116", color: "#50a68d", notes: [] },
    { id: "com114", name: "System Hardware", course: "COM 114", color: "#ec9a62", notes: [] },
    { id: "com112", name: "Introduction to Computer Science", course: "COM 112", color: "#4d8ec9", notes: [] },
    { id: "sta111", name: "Probability and Statistics", course: "STA 111", color: "#d87183", notes: [] },
    { id: "ucc100", name: "Information Literacy", course: "UCC 100", color: "#c58a3d", notes: [] },
    { id: "phy115", name: "Introduction to Electronics", course: "PHY 115", color: "#7a9b68", notes: [] },
  ],
  sessions: [],
};

let data = loadData();
applyTheme();
let selectedDate = new Date();
let progressDate = new Date();
let progressPeriod = "week";
let progressMetric = "minutes";
let selectedColor = "#6659d9";

function loadData() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.subjects) && Array.isArray(saved.sessions)) {
      saved.subjects = saved.subjects.filter((subject) =>
        subject && typeof subject.id === "string" && typeof subject.name === "string"
      );
      saved.sessions = saved.sessions.filter((session) =>
        session && typeof session.id === "string" && typeof session.subjectId === "string" &&
        typeof session.date === "string" && typeof session.time === "string"
      );
      const knownIds = defaultData.subjects.map((subject) => subject.id);
      const legacyIds = ["math", "biology", "history"];
      const hasLegacyUnits = saved.subjects.some((subject) => legacyIds.includes(subject.id));
      if (hasLegacyUnits) {
        const customSubjects = saved.subjects.filter((subject) => !legacyIds.includes(subject.id) && !knownIds.includes(subject.id));
        const validSessionSubjectIds = new Set([
          ...knownIds,
          ...customSubjects.map((subject) => subject.id),
        ]);
        saved.subjects = [...JSON.parse(JSON.stringify(defaultData.subjects)), ...customSubjects];
        saved.sessions = saved.sessions.filter((session) => validSessionSubjectIds.has(session.subjectId));
      }
      const subjectIds = new Set(saved.subjects.map((subject) => subject.id));
      saved.sessions = saved.sessions.filter((session) => subjectIds.has(session.subjectId));
      saved.subjects.forEach((subject) => {
        if (!Array.isArray(subject.notes)) subject.notes = [];
        subject.course = typeof subject.course === "string" ? subject.course : "";
        subject.color = /^#[0-9a-f]{6}$/i.test(subject.color) ? subject.color : "#6659d9";
      });
      saved.profile = {
        name: typeof saved.profile?.name === "string" && saved.profile.name.trim() ? saved.profile.name.trim() : defaultData.profile.name,
        role: typeof saved.profile?.role === "string" ? saved.profile.role.trim() : defaultData.profile.role,
        weeklyGoalMinutes: Number.isFinite(saved.profile?.weeklyGoalMinutes)
          ? Math.max(60, Math.min(10080, saved.profile.weeklyGoalMinutes))
          : defaultData.profile.weeklyGoalMinutes,
        theme: typeof saved.profile?.theme === "string" && ["system", "light", "dark"].includes(saved.profile.theme) ? saved.profile.theme : "system",
        accentColor: typeof saved.profile?.accentColor === "string" && /^#[0-9a-f]{6}$/i.test(saved.profile.accentColor) ? saved.profile.accentColor : "#6659d9",
        remindersEnabled: Boolean(saved.profile?.remindersEnabled),
        reminderMinutes: Number.isFinite(saved.profile?.reminderMinutes)
          ? Math.max(1, Math.min(180, Math.round(saved.profile.reminderMinutes)))
          : 15,
      };
      saved.studyAvailability = normalizeStudyAvailability(saved.studyAvailability);
      saved.generatedWeeks = saved.generatedWeeks &&
        typeof saved.generatedWeeks === "object" &&
        !Array.isArray(saved.generatedWeeks)
        ? saved.generatedWeeks
        : {};
      normalizeSessionProgress(saved.sessions);
      normalizeGeneratedPlans(saved);
      return saved;
    }
  } catch (_) {}
  const result = JSON.parse(JSON.stringify(defaultData));
  return result;
}

function normalizeCloudData(saved, user) {
  if (!saved || !Array.isArray(saved.subjects) || !Array.isArray(saved.sessions)) {
    saved = JSON.parse(JSON.stringify(defaultData));
  }
  saved.subjects = saved.subjects.filter((subject) =>
    subject && typeof subject.id === "string" && typeof subject.name === "string"
  );
  saved.sessions = saved.sessions.filter((session) =>
    session && typeof session.id === "string" && typeof session.subjectId === "string" &&
    typeof session.date === "string" && typeof session.time === "string"
  );
  saved.subjects.forEach((subject) => {
    if (!Array.isArray(subject.notes)) subject.notes = [];
    subject.course = typeof subject.course === "string" ? subject.course : "";
    subject.color = /^#[0-9a-f]{6}$/i.test(subject.color) ? subject.color : "#6659d9";
  });
  const accountName = user.user_metadata?.full_name;
  saved.profile = {
    name: typeof saved.profile?.name === "string" && saved.profile.name.trim()
      ? saved.profile.name.trim()
      : (typeof accountName === "string" && accountName.trim() ? accountName.trim() : defaultData.profile.name),
    role: typeof saved.profile?.role === "string" ? saved.profile.role.trim() : defaultData.profile.role,
    weeklyGoalMinutes: Number.isFinite(saved.profile?.weeklyGoalMinutes)
      ? Math.max(60, Math.min(10080, saved.profile.weeklyGoalMinutes))
      : defaultData.profile.weeklyGoalMinutes,
    theme: typeof saved.profile?.theme === "string" && ["system", "light", "dark"].includes(saved.profile.theme) ? saved.profile.theme : "system",
    accentColor: typeof saved.profile?.accentColor === "string" && /^#[0-9a-f]{6}$/i.test(saved.profile.accentColor) ? saved.profile.accentColor : "#6659d9",
    remindersEnabled: Boolean(saved.profile?.remindersEnabled),
    reminderMinutes: Number.isFinite(saved.profile?.reminderMinutes)
      ? Math.max(1, Math.min(180, Math.round(saved.profile.reminderMinutes)))
      : 15,
  };
  saved.studyAvailability = normalizeStudyAvailability(saved.studyAvailability);
  saved.generatedWeeks = saved.generatedWeeks &&
    typeof saved.generatedWeeks === "object" &&
    !Array.isArray(saved.generatedWeeks)
    ? saved.generatedWeeks
    : {};
  normalizeSessionProgress(saved.sessions);
  normalizeGeneratedPlans(saved);
  return saved;
}

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (_) {
    showToast("Storage is full; remove some notes or sessions");
  }

  if (!cloudEnabled || localOnly) return;

  if (!currentUser || !supabaseClient || !encryptionKey) return;
  const ownerId = currentUser.id;
  const snapshot = JSON.parse(JSON.stringify(data));
  cloudSaveQueue = cloudSaveQueue.then(async () => {
    if (currentUser?.id !== ownerId) return;
    try {
      const encrypted = await encryptData(snapshot, encryptionKey);
      const { error } = await supabaseClient
        .from("studyflow_data")
        .upsert({ user_id: ownerId, data: encrypted, updated_at: new Date().toISOString() });
      if (error) throw error;
    } catch (e) {
      throw new Error(`Encryption/sync failed: ${e.message}`);
    }
  }).catch((error) => {
    showToast(`Cloud sync failed: ${error.message || "Please try again"}`);
  });
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekStart(date) {
  const monday = new Date(date);
  const day = monday.getDay();
  monday.setDate(monday.getDate() - (day === 0 ? 6 : day - 1));
  monday.setHours(12, 0, 0, 0);
  return monday;
}

function getWeekKey(date) {
  return toDateKey(getWeekStart(date));
}

function normalizeStudyAvailability(availability) {
  const allowedLengths = [30, 45, 60, 90, 120];
  if (!availability || !Array.isArray(availability.days) || !allowedLengths.includes(availability.sessionLength)) return null;
  const seenDays = new Set();
  const days = availability.days.filter((day) => {
    if (
      !day || !Number.isInteger(day.day) || day.day < 1 || day.day > 7 ||
      typeof day.start !== "string" || typeof day.end !== "string" ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(day.start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(day.end) ||
      timeToMinutes(day.end) <= timeToMinutes(day.start) ||
      seenDays.has(day.day)
    ) return false;
    seenDays.add(day.day);
    return true;
  });
  return days.length ? { days, sessionLength: availability.sessionLength } : null;
}

function normalizeSessionProgress(sessions) {
  sessions.forEach((session) => {
    session.pagesRead = Number.isFinite(session.pagesRead)
      ? Math.max(0, Math.min(1000000, Math.floor(session.pagesRead)))
      : 0;
    session.chaptersCovered = Number.isFinite(session.chaptersCovered)
      ? Math.round(Math.max(0, Math.min(1000, session.chaptersCovered)) * 2) / 2
      : 0;
  });
}

function normalizeGeneratedPlans(saved) {
  const generatedWeeks = saved.generatedWeeks &&
    typeof saved.generatedWeeks === "object" &&
    !Array.isArray(saved.generatedWeeks)
    ? saved.generatedWeeks
    : {};
  const sessionsByWeek = {};
  saved.sessions.forEach((session) => {
    if (!session.generatedWeekKey && session.id.startsWith("generated-")) {
      const sessionDate = new Date(`${session.date}T12:00:00`);
      if (!Number.isNaN(sessionDate.getTime())) session.generatedWeekKey = getWeekKey(sessionDate);
    }
    if (typeof session.generatedWeekKey === "string") {
      if (!sessionsByWeek[session.generatedWeekKey]) sessionsByWeek[session.generatedWeekKey] = [];
      sessionsByWeek[session.generatedWeekKey].push(session.id);
    }
  });
  Object.entries(sessionsByWeek).forEach(([weekKey, sessionIds]) => {
    const savedIds = Array.isArray(generatedWeeks[weekKey]?.sessionIds)
      ? generatedWeeks[weekKey].sessionIds
      : [];
    generatedWeeks[weekKey] = {
      ...generatedWeeks[weekKey],
      sessionIds: [...new Set([...savedIds, ...sessionIds])],
    };
  });
  saved.generatedWeeks = generatedWeeks;
  return saved;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
}

function getSubject(id) {
  return data.subjects.find((subject) => subject.id === id);
}

function formatTime(time) {
  const [hour, minute] = time.split(":").map(Number);
  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function durationLabel(minutes) {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

function formatHours(minutes) {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

function setDateLabel() {
  document.getElementById("dateLabel").textContent = selectedDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  document.getElementById("dayEyebrow").textContent = selectedDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }).toUpperCase();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const firstName = data.profile.name.trim().split(/\s+/)[0] || defaultData.profile.name.split(" ")[0];
  document.getElementById("greeting").textContent = `${greeting}, ${firstName}`;
  renderProfile();
}

function renderProfile() {
  const name = data.profile.name.trim() || defaultData.profile.name;
  const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  document.querySelector("#profileButton .avatar").textContent = initials;
  document.querySelector("#profileButton strong").textContent = name;
  document.querySelector("#profileButton small").textContent = data.profile.role || " ";
}

function getSessionsForDate(date) {
  return data.sessions.filter((session) => session.date === toDateKey(date)).sort((a, b) => a.time.localeCompare(b.time));
}

function renderOnboarding() {
  const card = document.getElementById("onboardingCard");
  const stepsEl = document.getElementById("onboardingSteps");
  if (!card || !stepsEl) return;
  const U = window.StudyflowUtils;
  const steps = U ? U.getOnboardingSteps(data) : [];
  const doneCount = steps.filter((s) => s.done).length;
  const allDone = steps.length > 0 && doneCount === steps.length;
  card.classList.toggle("hidden", allDone);
  if (allDone) return;
  stepsEl.innerHTML = steps.map((s) => `
    <div class="onboarding-step ${s.done ? "done" : ""}">
      <span class="step-dot">${s.done ? "✓" : ""}</span>
      <span>${escapeHtml(s.label)}</span>
    </div>
  `).join("") + `
    <div class="onboarding-actions">
      <button type="button" class="secondary-button" id="onboardingAddSubject">Add course</button>
      <button type="button" class="secondary-button" id="onboardingAddSession">Add session</button>
      <button type="button" class="primary-button" id="onboardingGoPlanner">Plan week</button>
    </div>
  `;
  document.getElementById("onboardingAddSubject").onclick = () => openSubjectModal();
  document.getElementById("onboardingAddSession").onclick = () => openSessionModal();
  document.getElementById("onboardingGoPlanner").onclick = () => switchView("planner");
}

function renderReviewSuggestions() {
  const container = document.getElementById("reviewSuggestions");
  const card = document.getElementById("reviewSuggestionsCard");
  if (!container) return;
  const U = window.StudyflowUtils;
  const todayKey = U ? U.toDateKey(new Date()) : toDateKey(new Date());
  const suggestions = U ? U.getReviewSuggestions(data.sessions, data.subjects, todayKey, 4) : [];
  if (!suggestions.length) {
    container.innerHTML = `<div class="review-empty">Complete a few sessions and I’ll suggest what to review next.</div>`;
    if (card) card.classList.remove("hidden");
    return;
  }
  container.innerHTML = suggestions.map((s) => `
    <div class="review-item">
      <div>
        <strong>${escapeHtml(s.topic)}</strong>
        <div class="review-meta">
          <span class="review-dot" style="background:${s.subjectColor}"></span>
          <small>${escapeHtml(s.subjectName)} • ${escapeHtml(s.reason)}</small>
        </div>
      </div>
      <button type="button" class="review-btn" data-review-subject="${escapeHtml(s.subjectId || "")}" data-review-topic="${escapeHtml(s.topic)}">Review</button>
    </div>
  `).join("");
  container.querySelectorAll("[data-review-subject]").forEach((btn) => {
    btn.onclick = () => {
      const subjectId = btn.getAttribute("data-review-subject");
      const topic = btn.getAttribute("data-review-topic") || "Review";
      if (subjectId) {
        switchView("study");
        const sel = document.getElementById("studySubject");
        if (sel) sel.value = subjectId;
        renderStudy();
        const prompt = document.getElementById("aiPrompt");
        const mode = document.getElementById("aiStudyMode");
        if (mode) mode.value = "quiz";
        if (prompt) prompt.value = `Quiz me on: ${topic}`;
        updateStudyTaskControls();
        showToast("Review prompt ready - press Ask Study Flow AI.");
      } else {
        openSessionModal();
      }
    };
  });
}

function renderToday() {
  setDateLabel();
  const sessions = getSessionsForDate(selectedDate);
  const container = document.getElementById("todaySchedule");
  if (!sessions.length) {
    container.innerHTML = `<div class="empty-state"><strong>No study sessions yet</strong>Add a session and build a clear plan for the day.</div>`;
  } else {
    container.innerHTML = sessions.map((session) => {
      const subject = getSubject(session.subjectId) || { name: "Subject", course: "", color: "#8b92a1" };
      return `<article class="session-card ${session.completed ? "completed" : ""}" data-session-id="${session.id}">
        <div class="session-time"><strong>${formatTime(session.time).replace(" ", "<br>")}</strong></div>
        <div class="session-accent" style="background:${subject.color}"></div>
        <div class="session-info">
          <h3>${escapeHtml(session.topic)}</h3><p>${escapeHtml(session.notes || subject.course)}</p>
          <div class="session-meta"><span class="subject-pill" style="background:${subject.color}18;color:${subject.color}">${escapeHtml(subject.name)}</span><span class="duration-pill">${durationLabel(session.duration)}</span></div>
        </div>
        <div class="session-actions">
          <button class="icon-button small edit-session" title="Edit session" aria-label="Edit session">•••</button>
          <button class="delete-button delete-session" title="Delete session" aria-label="Delete session">×</button>
          <button class="complete-button" title="${session.completed ? "Mark incomplete" : "Mark complete"}" aria-label="${session.completed ? "Mark incomplete" : "Mark complete"}"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 7"/></svg></button>
        </div>
      </article>`;
    }).join("");
  }

  const next = sessions.find((session) => !session.completed) || sessions[0];
  const nextUp = document.getElementById("nextUp");
  if (next) {
    const subject = getSubject(next.subjectId) || { name: "Subject", course: "", color: "#8b92a1" };
    nextUp.innerHTML = `<div class="next-content"><span class="subject-pill" style="background:${subject.color}18;color:${subject.color}">${escapeHtml(subject.name)}</span><h4>${escapeHtml(next.topic)}</h4><p>${escapeHtml(next.notes || "Review your course material")}</p><strong>${formatTime(next.time)} · ${durationLabel(next.duration)}</strong></div>`;
  } else {
    nextUp.innerHTML = `<div class="next-content"><h4>Your day is open</h4><p>Add a study session to get started.</p></div>`;
  }
  renderSubjectSummary();
  renderOnboarding();
  renderReviewSuggestions();
  bindSessionActions();
  updateWeeklyProgress();
}

function renderSubjectSummary() {
  document.getElementById("subjectSummary").innerHTML = data.subjects.map((subject) => {
    const count = data.sessions.filter((session) => session.subjectId === subject.id).length;
    return `<div class="subject-summary-row"><span class="subject-dot" style="background:${subject.color}"></span><span>${escapeHtml(subject.name)}</span><small>${count} sessions</small></div>`;
  }).join("");
}

function updateWeeklyProgress() {
  const monday = new Date(selectedDate);
  const day = monday.getDay();
  monday.setDate(monday.getDate() - (day === 0 ? 6 : day - 1));
  let completedMinutes = 0;
  for (let i = 0; i < 7; i++) {
    const date = new Date(monday);
    date.setDate(monday.getDate() + i);
    getSessionsForDate(date).forEach((session) => {
      if (session.completed) completedMinutes += session.duration;
    });
  }
  const goalMinutes = data.profile.weeklyGoalMinutes;
  const percent = Math.min(100, Math.round(completedMinutes / goalMinutes * 100));
  document.getElementById("progressPercent").textContent = `${percent}%`;
  document.getElementById("progressRing").style.setProperty("--p", percent);
  document.getElementById("weeklyProgressLabel").textContent = `${formatHours(completedMinutes)} of ${formatHours(goalMinutes)} hours`;
}

function dateFromKey(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12);
  return toDateKey(date) === key ? date : null;
}

function getProgressDayStats(date) {
  const sessions = getSessionsForDate(date).filter((session) => session.completed);
  return {
    sessions,
    minutes: sessions.reduce((sum, session) => sum + session.duration, 0),
    topics: new Set(sessions
      .map((session) => typeof session.topic === "string" ? `${session.subjectId}:${session.topic.trim().toLowerCase()}` : "")
      .filter(Boolean)).size,
    pages: sessions.reduce((sum, session) => sum + session.pagesRead, 0),
    chapters: sessions.reduce((sum, session) => sum + session.chaptersCovered, 0),
  };
}

function formatProgressValue(value, metric) {
  if (metric === "minutes") return durationLabel(Math.round(value));
  if (metric === "topics") return `${value} topic${value === 1 ? "" : "s"}`;
  if (metric === "pages") return `${value.toLocaleString()} page${value === 1 ? "" : "s"}`;
  const chapters = Number(value.toFixed(1));
  return `${chapters} chapter${chapters === 1 ? "" : "s"}`;
}

function formatCompactProgressValue(value, metric) {
  if (!value) return "";
  if (metric === "minutes") return value < 60 ? `${value}m` : `${(value / 60).toFixed(value % 60 ? 1 : 0)}h`;
  if (metric === "topics") return `${value}t`;
  if (metric === "pages") return `${value}p`;
  return `${Number(value.toFixed(1))}ch`;
}

function getProgressDates() {
  if (progressPeriod === "week") {
    const monday = getWeekStart(progressDate);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(monday);
      date.setDate(monday.getDate() + index);
      return date;
    });
  }
  if (progressPeriod === "month") {
    const daysInMonth = new Date(progressDate.getFullYear(), progressDate.getMonth() + 1, 0, 12).getDate();
    return Array.from({ length: daysInMonth }, (_, index) =>
      new Date(progressDate.getFullYear(), progressDate.getMonth(), index + 1, 12)
    );
  }
  const year = progressDate.getFullYear();
  const dates = [];
  const date = new Date(year, 0, 1, 12);
  while (date.getFullYear() === year) {
    dates.push(new Date(date));
    date.setDate(date.getDate() + 1);
  }
  return dates;
}

function renderStudyStreak() {
  const activeDates = new Set(data.sessions
    .filter((session) => session.completed && dateFromKey(session.date))
    .map((session) => session.date));
  const sortedDates = [...activeDates].sort();
  const today = new Date();
  let cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  if (!activeDates.has(toDateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let current = 0;
  while (activeDates.has(toDateKey(cursor))) {
    current += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  let best = 0;
  let run = 0;
  let previousDate = null;
  sortedDates.forEach((key) => {
    const date = dateFromKey(key);
    if (!date) return;
    if (previousDate && toDateKey(new Date(previousDate.getFullYear(), previousDate.getMonth(), previousDate.getDate() + 1, 12)) === key) {
      run += 1;
    } else {
      run = 1;
    }
    best = Math.max(best, run);
    previousDate = date;
  });

  document.getElementById("currentStreak").textContent = `${current} day${current === 1 ? "" : "s"}`;
  document.getElementById("bestStreak").textContent = `${best} day${best === 1 ? "" : "s"}`;
  document.getElementById("currentStreakHint").textContent = current === 0
    ? "Complete a study session to begin."
    : activeDates.has(toDateKey(today))
      ? "Great work. Study tomorrow to keep it going."
      : "Study today to keep your streak going.";
}

function renderProgressCalendar() {
  const year = progressDate.getFullYear();
  const month = progressDate.getMonth();
  const firstDay = new Date(year, month, 1, 12);
  const daysInMonth = new Date(year, month + 1, 0, 12).getDate();
  const mondayOffset = (firstDay.getDay() + 6) % 7;
  const calendar = document.getElementById("progressCalendar");
  document.getElementById("progressMonthLabel").textContent =
    progressDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  calendar.replaceChildren();

  for (let index = 0; index < mondayOffset; index++) {
    const blank = document.createElement("span");
    blank.className = "calendar-day-empty";
    blank.setAttribute("aria-hidden", "true");
    calendar.appendChild(blank);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const date = new Date(year, month, day, 12);
    const key = toDateKey(date);
    const stats = getProgressDayStats(date);
    const metricValue = stats[progressMetric];
    const button = document.createElement("button");
    button.type = "button";
    button.className = "calendar-day";
    if (stats.sessions.length) button.classList.add("has-study");
    if (key === toDateKey(progressDate)) button.classList.add("selected");
    if (key === toDateKey(new Date())) button.classList.add("today");
    button.setAttribute(
      "aria-label",
      `${date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}: ${durationLabel(stats.minutes)} studied, ${stats.topics} topics covered, ${stats.pages} pages read, ${stats.chapters} chapters covered`
    );
    button.title = button.getAttribute("aria-label");
    button.innerHTML = `<span class="calendar-day-number">${day}</span><span class="calendar-day-value">${formatCompactProgressValue(metricValue, progressMetric)}</span>`;
    button.onclick = () => {
      progressDate = date;
      renderProgress();
    };
    calendar.appendChild(button);
  }
}

function renderProgressDayDetails() {
  const key = toDateKey(progressDate);
  const stats = getProgressDayStats(progressDate);
  document.getElementById("progressSelectedDate").textContent =
    progressDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  document.getElementById("progressSelectedSummary").textContent =
    `${durationLabel(stats.minutes)} studied · ${stats.topics} topics · ${stats.pages} pages · ${Number(stats.chapters.toFixed(1))} chapters`;
  const topics = document.getElementById("progressDayTopics");
  topics.innerHTML = stats.sessions.length
    ? stats.sessions.map((session) => {
      const subject = getSubject(session.subjectId);
      const details = [
        subject?.name || "Course",
        durationLabel(session.duration),
        session.pagesRead ? `${session.pagesRead} pages` : "",
        session.chaptersCovered ? `${session.chaptersCovered} chapters` : "",
      ].filter(Boolean).join(" · ");
      return `<li><strong>${escapeHtml(session.topic)}</strong><small>${escapeHtml(details)}</small></li>`;
    }).join("")
    : `<li class="progress-no-sessions">No completed study sessions for this day yet.</li>`;
  document.getElementById("viewProgressDayButton").dataset.date = key;
}

function renderProgressChart() {
  const dates = getProgressDates();
  const dailyStats = dates.map((date) => ({ date, stats: getProgressDayStats(date) }));
  const metricNames = { minutes: "Study time", topics: "Topics covered", pages: "Pages read", chapters: "Chapters covered" };
  const values = dailyStats.map(({ stats }) => stats[progressMetric]);
  const total = values.reduce((sum, value) => sum + value, 0);
  const activeDays = dailyStats.filter(({ stats }) => stats.sessions.length).length;
  const metricMaximum = Math.max(1, ...values);
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];
  const rangeTitle = progressPeriod === "week"
    ? `${firstDate.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${lastDate.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
    : progressPeriod === "month"
      ? progressDate.toLocaleDateString("en-US", { month: "long", year: "numeric" })
      : String(progressDate.getFullYear());

  document.getElementById("progressChartTitle").textContent = rangeTitle;
  document.getElementById("progressRangeTotal").textContent = formatProgressValue(total, progressMetric);
  document.getElementById("progressRangeSummary").textContent =
    `${activeDays} active day${activeDays === 1 ? "" : "s"} · ${metricNames[progressMetric].toLowerCase()}`;
  document.querySelectorAll("[data-progress-period]").forEach((button) =>
    button.classList.toggle("active", button.dataset.progressPeriod === progressPeriod)
  );
  document.querySelectorAll("[data-progress-metric]").forEach((button) =>
    button.classList.toggle("active", button.dataset.progressMetric === progressMetric)
  );

  const chart = document.getElementById("progressChart");
  chart.className = `progress-chart period-${progressPeriod}`;
  chart.replaceChildren();
  dailyStats.forEach(({ date, stats }, index) => {
    const value = values[index];
    const column = document.createElement("button");
    column.type = "button";
    column.className = "progress-chart-column";
    const dateLabel = date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    column.setAttribute("aria-label", `${dateLabel}: ${formatProgressValue(value, progressMetric)}`);
    column.title = column.getAttribute("aria-label");
    if (toDateKey(date) === toDateKey(progressDate)) column.classList.add("selected");
    const track = document.createElement("span");
    track.className = "progress-bar-track";
    const fill = document.createElement("span");
    fill.className = "progress-bar-fill";
    fill.style.height = value ? `${Math.max(4, value / metricMaximum * 100)}%` : "0";
    track.appendChild(fill);
    const label = document.createElement("small");
    label.className = "progress-chart-label";
    label.textContent = progressPeriod === "week"
      ? date.toLocaleDateString("en-US", { weekday: "short" })
      : progressPeriod === "month"
        ? (date.getDate() === 1 || date.getDate() % 5 === 0 ? String(date.getDate()) : "")
        : (date.getDate() === 1 ? date.toLocaleDateString("en-US", { month: "short" }) : "");
    column.append(track, label);
    column.onclick = () => {
      progressDate = new Date(date);
      renderProgress();
    };
    chart.appendChild(column);
  });
}

function renderProgress() {
  renderStudyStreak();
  renderProgressCalendar();
  renderProgressDayDetails();
  renderProgressChart();
}

function bindSessionActions() {
  document.querySelectorAll(".complete-button").forEach((button) => {
    button.onclick = () => {
      const card = button.closest(".session-card");
      const session = data.sessions.find((item) => item.id === card.dataset.sessionId);
      if (!session) return;
      const markingComplete = !session.completed;
      if (markingComplete) {
        const pagesRaw = window.prompt("Pages read in this session? (optional)", String(session.pagesRead || 0));
        if (pagesRaw !== null) {
          const pages = Number(pagesRaw);
          if (Number.isFinite(pages) && pages >= 0) session.pagesRead = Math.round(pages);
        }
        const chaptersRaw = window.prompt("Chapters covered? (optional, e.g. 1 or 0.5)", String(session.chaptersCovered || 0));
        if (chaptersRaw !== null) {
          const chapters = Number(chaptersRaw);
          if (Number.isFinite(chapters) && chapters >= 0) session.chaptersCovered = Math.round(chapters * 2) / 2;
        }
      }
      session.completed = markingComplete;
      saveData();
      renderToday();
      renderPlanner();
      renderProgress();
      if (markingComplete) showToast("Session completed. Progress updated.");
    };
  });
  document.querySelectorAll(".edit-session").forEach((button) => {
    button.onclick = () => openSessionModal(button.closest(".session-card").dataset.sessionId);
  });
  document.querySelectorAll(".delete-session").forEach((button) => {
    button.onclick = () => {
      const card = button.closest(".session-card");
      const session = data.sessions.find((item) => item.id === card.dataset.sessionId);
      if (session && window.confirm(`Delete "${session.topic}"?`)) {
        data.sessions = data.sessions.filter((item) => item.id !== session.id);
        saveData();
        renderToday();
        renderPlanner();
        showToast("Study session deleted");
      }
    };
  });
}

function renderPlanner() {
  const monday = getWeekStart(selectedDate);
  const grid = document.getElementById("weekGrid");
  grid.innerHTML = "";
  for (let i = 0; i < 7; i++) {
    const date = new Date(monday);
    date.setDate(monday.getDate() + i);
    const sessions = getSessionsForDate(date);
    const column = document.createElement("div");
    column.className = `day-column ${toDateKey(date) === toDateKey(new Date()) ? "today" : ""}`;
    column.innerHTML = `<div class="day-header"><small>${date.toLocaleDateString("en-US", { weekday: "short" })}</small><strong>${date.getDate()}</strong></div>
      <div class="day-sessions">${sessions.length ? sessions.map((session) => {
        const subject = getSubject(session.subjectId) || { name: "Subject", color: "#8b92a1" };
        return `<button class="planner-session" data-session-id="${session.id}" style="border-color:${subject.color};width:100%;text-align:left;background:${subject.color}12"><strong>${escapeHtml(session.topic)}</strong><small>${formatTime(session.time)} · ${durationLabel(session.duration)}</small></button>`;
      }).join("") : `<div class="planner-empty">Open</div>`}</div>`;
    grid.appendChild(column);
  }
  document.querySelectorAll(".planner-session").forEach((button) => button.onclick = () => openSessionModal(button.dataset.sessionId));
  updatePlanButton();
}

function getSavedPlan(date) {
  const key = getWeekKey(date);
  const plan = data.generatedWeeks?.[key];
  if (!plan || !Array.isArray(plan.sessionIds)) return null;
  const existingIds = new Set(data.sessions.map((session) => session.id));
  const sessionIds = plan.sessionIds.filter((id) => existingIds.has(id));
  return sessionIds.length ? { ...plan, sessionIds } : null;
}

function updatePlanButton() {
  const hasSavedPlan = Boolean(getSavedPlan(selectedDate));
  document.getElementById("planButtonText").textContent = hasSavedPlan
    ? "Edit availability"
    : "Set availability & plan study";
}

function renderSubjects() {
  document.getElementById("subjectGrid").innerHTML = data.subjects.map((subject) => {
    const sessions = data.sessions.filter((session) => session.subjectId === subject.id);
    const minutes = sessions.reduce((sum, session) => sum + session.duration, 0);
    const noteCount = Array.isArray(subject.notes) ? subject.notes.length : 0;
    return `<article class="subject-card"><div class="subject-card-top"><div><span class="subject-dot" style="background:${subject.color};display:block"></span><h3>${escapeHtml(subject.name)}</h3><p>${escapeHtml(subject.course || "No course code")}</p></div><div class="subject-card-actions"><button class="icon-button small edit-subject" data-subject-id="${subject.id}" title="Edit subject" aria-label="Edit ${escapeHtml(subject.name)}">•••</button><button class="delete-button delete-subject" data-subject-id="${subject.id}" title="Delete subject" aria-label="Delete ${escapeHtml(subject.name)}">×</button></div></div><div class="subject-stats"><div><small>Sessions</small><strong>${sessions.length}</strong></div><div><small>Study time</small><strong>${durationLabel(minutes)}</strong></div></div><button class="subject-note-button open-unit-study" data-subject-id="${subject.id}">${noteCount ? `${noteCount} note${noteCount === 1 ? "" : "s"} · ` : ""}Study & add notes →</button></article>`;
  }).join("");
  document.querySelectorAll(".edit-subject").forEach((button) => button.onclick = () => openSubjectModal(button.dataset.subjectId));
  document.querySelectorAll(".delete-subject").forEach((button) => {
    button.onclick = () => {
      const subject = getSubject(button.dataset.subjectId);
      if (!subject) return;
      const sessionCount = data.sessions.filter((session) => session.subjectId === subject.id).length;
      const warning = sessionCount ? ` This will also remove ${sessionCount} planned session${sessionCount === 1 ? "" : "s"}.` : "";
      if (window.confirm(`Delete "${subject.name}"?${warning}`)) {
        data.subjects = data.subjects.filter((item) => item.id !== subject.id);
        data.sessions = data.sessions.filter((session) => session.subjectId !== subject.id);
        saveData();
        renderSubjects();
        renderToday();
        renderPlanner();
        showToast("Subject deleted");
      }
    };
  });
  document.querySelectorAll(".open-unit-study").forEach((button) => {
    button.onclick = () => {
      switchView("study");
      document.getElementById("studySubject").value = button.dataset.subjectId;
      renderStudyNotes();
      renderStudyFocus();
    };
  });
}

function switchView(view) {
  document.querySelectorAll(".nav-item[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  document.getElementById("todayView").classList.toggle("hidden", view !== "today");
  document.getElementById("plannerView").classList.toggle("hidden", view !== "planner");
  document.getElementById("progressView").classList.toggle("hidden", view !== "progress");
  document.getElementById("subjectsView").classList.toggle("hidden", view !== "subjects");
  document.getElementById("studyView").classList.toggle("hidden", view !== "study");
  if (view === "today") renderToday();
  if (view === "planner") renderPlanner();
  if (view === "progress") renderProgress();
  if (view === "subjects") renderSubjects();
  if (view === "study") renderStudy();
  document.querySelector(".sidebar").classList.remove("open");
}

function populateSubjectSelect(selectedId) {
  document.getElementById("sessionSubject").innerHTML = data.subjects.map((subject) => `<option value="${subject.id}" ${subject.id === selectedId ? "selected" : ""}>${escapeHtml(subject.name)}${subject.course ? ` — ${escapeHtml(subject.course)}` : ""}</option>`).join("");
}

function renderStudy() {
  const select = document.getElementById("studySubject");
  const previous = select.value;
  select.innerHTML = data.subjects.map((subject) => `<option value="${subject.id}" ${subject.id === previous ? "selected" : ""}>${escapeHtml(subject.course)} — ${escapeHtml(subject.name)}</option>`).join("");
  if (!previous && data.subjects.length) select.value = data.subjects[0].id;
  renderStudyNotes();
  renderStudyFocus();
  renderStudyAI();
  updateTimerDisplay();
}

function appendAIMessage(role, text) {
  const message = document.createElement("div");
  message.className = `ai-message ${role}`;
  message.textContent = text;
  document.getElementById("aiChatMessages").appendChild(message);
  const list = document.getElementById("aiChatMessages");
  list.scrollTop = list.scrollHeight;
}

async function getStudyTutorErrorMessage(error) {
  const fallback = error?.message || "Please check the AI setup and try again.";
  if (!(error?.context instanceof Response)) return fallback;
  try {
    const payload = await error.context.clone().json();
    return typeof payload?.error === "string" && payload.error.trim()
      ? payload.error
      : fallback;
  } catch {
    return fallback;
  }
}

function renderStudyAI(resetConversation = false) {
  const subjectId = document.getElementById("studySubject").value;
  const subject = getSubject(subjectId);
  const needsReset = resetConversation || aiSubjectId !== subjectId;
  if (needsReset) {
    aiConversation.length = 0;
    aiSubjectId = subjectId;
    document.getElementById("aiChatMessages").replaceChildren();
    const course = subject ? `${subject.course ? `${subject.course} — ` : ""}${subject.name}` : "your studies";
    appendAIMessage("assistant", `Hi! I'm your Study Flow tutor for ${course}. Ask a question or choose a practice mode, and I'll guide you step by step.`);
  }

  updateStudyTaskControls();
  const available = cloudEnabled && Boolean(currentUser) && Boolean(supabaseClient);
  const prompt = document.getElementById("aiPrompt");
  const askButton = document.getElementById("askAIButton");
  prompt.disabled = !available;
  askButton.disabled = !available;
  const status = document.getElementById("aiTutorStatus");
  status.classList.remove("error");
  status.textContent = available
    ? "Ready. Your messages include this course and focus topic, not your uploaded notes."
    : cloudEnabled
      ? "Sign in to use your Study Flow AI tutor."
      : "Connect Supabase and sign in to enable the AI tutor.";
}

function updateStudyTaskControls() {
  const generatingTasks = document.getElementById("aiStudyMode").value === "generate_tasks";
  document.getElementById("aiTaskDifficultyControl").classList.toggle("hidden", !generatingTasks);
  document.getElementById("askAIButton").textContent = generatingTasks ? "Generate study tasks" : "Ask Study Flow AI";
  document.getElementById("aiPrompt").placeholder = generatingTasks
    ? "Describe the topic and what you want to practice..."
    : "Ask a question or describe what you want to practice...";
}

function renderStudyFocus() {
  const subjectId = document.getElementById("studySubject").value;
  const subject = getSubject(subjectId);
  const sessions = getSessionsForDate(selectedDate).filter((session) => session.subjectId === subjectId);
  const session = sessions.find((item) => !item.completed) || sessions[0];
  const personaMessages = {
    coach: "Choose one clear goal and take the first small step.",
    tutor: "Break the topic into concepts, examples, and practice.",
    quiet: "Stay with this unit and reduce distractions until the timer ends.",
  };
  document.getElementById("studyFocusContent").innerHTML = subject
    ? `<div class="study-focus-item"><span class="subject-pill" style="background:${subject.color}18;color:${subject.color}">${escapeHtml(subject.course)}</span><h4>${escapeHtml(session?.topic || subject.name)}</h4><p>${escapeHtml(session?.notes || personaMessages[selectedPersona])}</p></div>`
    : `<div class="study-focus-item"><p>Add a subject to start studying.</p></div>`;
}

function renderStudyNotes() {
  const subjectId = document.getElementById("studySubject").value;
  const subject = getSubject(subjectId);
  const notes = subject?.notes || [];
  document.getElementById("studyNotesList").innerHTML = notes.length
    ? notes.map((note, index) => `<div class="note-row ${note.content ? "clickable" : ""}" data-note-index="${index}" role="${note.content ? "button" : "group"}" tabindex="${note.content ? "0" : "-1"}"><div class="note-row-icon">${escapeHtml((note.name.split(".").pop() || "FILE").slice(0, 4).toUpperCase())}</div><span title="${escapeHtml(note.name)}">${escapeHtml(note.name)}</span><button class="remove-note" data-index="${index}" title="Remove note" aria-label="Remove ${escapeHtml(note.name)}">×</button></div>`).join("")
    : `<div class="study-focus-item"><p>No notes uploaded for this unit yet.</p></div>`;
  document.querySelectorAll(".note-row.clickable").forEach((row) => {
    const openNote = () => openNoteModal(notes[Number(row.dataset.noteIndex)]);
    row.onclick = (event) => {
      if (!event.target.closest(".remove-note")) openNote();
    };
    row.onkeydown = (event) => {
      if (event.key === "Enter" || event.key === " ") openNote();
    };
  });
  document.querySelectorAll(".remove-note").forEach((button) => {
    button.onclick = async () => {
      const noteIndex = Number(button.dataset.index);
      const note = subject.notes[noteIndex];
      if (note?.storagePath && supabaseClient) {
        const { error } = await supabaseClient.storage.from("studyflow-notes").remove([note.storagePath]);
        if (error) {
          showToast(`Could not delete note file: ${error.message}`);
          return;
        }
      }
      subject.notes.splice(noteIndex, 1);
      saveData();
      renderStudyNotes();
      renderSubjects();
      showToast("Note removed");
    };
  });
}

function formatTimer(seconds) {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
}

function updateTimerDisplay() {
  document.getElementById("timerTime").textContent = formatTimer(timerRemaining);
  const circumference = 339.292;
  const offset = circumference * (1 - timerRemaining / timerTotal);
  document.getElementById("timerProgress").style.strokeDashoffset = String(offset);
}

function saveTimerState() {
  try {
    localStorage.setItem(TIMER_KEY, JSON.stringify({
      remaining: timerRemaining,
      total: timerTotal,
      running: timerRunning,
    }));
  } catch (_) {}
}

function setTimerMinutes(minutes) {
  stopTimer(false);
  timerTotal = minutes * 60;
  timerRemaining = timerTotal;
  updateTimerDisplay();
  saveTimerState();
}

function stopTimer(resetButton = true) {
  clearInterval(timerInterval);
  timerInterval = null;
  timerRunning = false;
  document.getElementById("timerButtonIcon").textContent = "▶";
  document.getElementById("timerButtonText").textContent = "Start focus";
  if (resetButton) updateTimerDisplay();
  saveTimerState();
}

function openSessionModal(sessionId) {
  if (!data.subjects.length) {
    openSubjectModal();
    showToast("Add a subject before creating a session");
    return;
  }
  const session = sessionId ? data.sessions.find((item) => item.id === sessionId) : null;
  populateSubjectSelect(session?.subjectId);
  document.getElementById("modalTitle").textContent = session ? "Edit study session" : "Add study session";
  document.getElementById("sessionId").value = session?.id || "";
  document.getElementById("sessionDate").value = session?.date || toDateKey(selectedDate);
  document.getElementById("sessionTime").value = session?.time || "09:00";
  document.getElementById("sessionDuration").value = String(session?.duration || 60);
  document.getElementById("sessionPagesRead").value = String(session?.pagesRead || 0);
  document.getElementById("sessionChaptersCovered").value = String(session?.chaptersCovered || 0);
  document.getElementById("sessionTopic").value = session?.topic || "";
  document.getElementById("sessionNotes").value = session?.notes || "";
  document.getElementById("modalBackdrop").classList.remove("hidden");
  document.getElementById("sessionTopic").focus();
}

function closeSessionModal() {
  document.getElementById("modalBackdrop").classList.add("hidden");
  document.getElementById("sessionForm").reset();
}

function openSubjectModal(subjectId) {
  const subject = subjectId ? data.subjects.find((item) => item.id === subjectId) : null;
  document.getElementById("subjectId").value = subject?.id || "";
  document.getElementById("subjectName").value = subject?.name || "";
  document.getElementById("subjectCourse").value = subject?.course || "";
  selectedColor = subject?.color || "#6659d9";
  document.querySelectorAll(".color-option").forEach((button) => button.classList.toggle("selected", button.dataset.color === selectedColor));
  document.getElementById("subjectModalBackdrop").classList.remove("hidden");
  document.getElementById("subjectName").focus();
}

function closeSubjectModal() {
  document.getElementById("subjectModalBackdrop").classList.add("hidden");
  document.getElementById("subjectForm").reset();
}

function openSettingsModal() {
  document.getElementById("weeklyGoalHours").value = String(data.profile.weeklyGoalMinutes / 60);
  document.getElementById("themeSelect").value = data.profile.theme || "system";
  const remEnabled = document.getElementById("studyRemindersEnabled");
  const remMins = document.getElementById("reminderMinutes");
  if (remEnabled) remEnabled.checked = Boolean(data.profile.remindersEnabled);
  if (remMins) remMins.value = String(data.profile.reminderMinutes ?? 15);
  updateReminderStatusText();
  renderAccentColorOptions();
  document.getElementById("signOutButton").classList.toggle("hidden", !cloudEnabled || localOnly);
  document.getElementById("settingsModalBackdrop").classList.remove("hidden");
  document.getElementById("weeklyGoalHours").focus();
  loadCloudStorage();
}

async function listCloudFiles() {
  const bucket = supabaseClient.storage.from("studyflow-notes");
  const { data: entries, error } = await bucket.list(currentUser.id, { limit: 1000 });
  if (error) throw error;
  const files = [];
  for (const entry of entries || []) {
    if (entry.id) { files.push(entry); continue; }
    const { data: inner, error: innerError } = await bucket.list(`${currentUser.id}/${entry.name}`);
    if (innerError) throw innerError;
    for (const file of inner || []) files.push({ ...file, name: `${entry.name}/${file.name}` });
  }
  return files;
}

async function loadCloudStorage() {
  const infoEl = document.getElementById("storageInfo");
  const filesEl = document.getElementById("storageFiles");
  const emptyEl = document.getElementById("storageFilesEmpty");
  const barEl = document.getElementById("storageBar");
  const textEl = document.getElementById("storageText");

  if (!cloudEnabled || localOnly || !currentUser || !supabaseClient) {
    infoEl.style.display = "none";
    return;
  }
  infoEl.style.display = "block";

  try {
    const files = await listCloudFiles();

    let totalSize = 0;
    filesEl.innerHTML = "";
    if (!files || files.length === 0) {
      emptyEl.style.display = "block";
      barEl.style.width = "0%";
      textEl.textContent = "0 B / 100 MB";
      return;
    }
    emptyEl.style.display = "none";

    for (const file of files) {
      totalSize += file.metadata?.size || 0;
      const row = document.createElement("div");
      row.style.cssText = "display:flex; align-items:center; gap:8px; padding:8px 10px; border-bottom:1px solid var(--line);";
      row.innerHTML = `
        <span style="flex:1; min-width:0; font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(file.name.split("/").pop())}</span>
        <span style="font-size:11px; color:var(--muted); white-space:nowrap;">${formatBytes(file.metadata?.size || 0)}</span>
        <button type="button" class="icon-button small" aria-label="Download" data-download="${escapeHtml(file.name)}" style="width:28px; height:28px;"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>
        <button type="button" class="icon-button small" aria-label="Delete" data-delete="${escapeHtml(file.name)}" style="width:28px; height:28px; color:#b94a58;"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
      `;
      filesEl.appendChild(row);
    }

    const maxBytes = 100 * 1024 * 1024; // 100 MB bucket limit
    const pct = Math.min(100, (totalSize / maxBytes) * 100);
    barEl.style.width = pct + "%";
    textEl.textContent = `${formatBytes(totalSize)} / ${formatBytes(maxBytes)}`;
  } catch (e) {
    console.error("Failed to load cloud storage:", e);
    textEl.textContent = "Error loading";
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

function closeSettingsModal() {
  document.getElementById("settingsModalBackdrop").classList.add("hidden");
}

function notificationPermission() {
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission;
}

async function ensureNotificationPermission() {
  if (!("Notification" in window)) {
    showToast("Notifications are not supported in this browser.");
    return false;
  }
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    const result = await Notification.requestPermission();
    return result === "granted";
  } catch {
    return false;
  }
}

function updateReminderStatusText() {
  const el = document.getElementById("reminderStatusText");
  if (!el) return;
  const perm = notificationPermission();
  if (perm === "unsupported") { el.textContent = "This browser does not support notifications."; return; }
  if (perm === "denied") { el.textContent = "Notifications are blocked in browser settings."; return; }
  if (perm === "granted") { el.textContent = "Notifications are enabled. You'll get a reminder before your next session."; return; }
  el.textContent = "Get a reminder before your next planned study session.";
}

let reminderIntervalId = null;
const notifiedSessionKeys = new Set();

function nextUpcomingSession() {
  const now = new Date();
  const upcoming = data.sessions
    .filter((s) => !s.completed)
    .map((s) => ({ ...s, start: new Date(`${s.date}T${s.time}:00`) }))
    .filter((s) => s.start instanceof Date && !Number.isNaN(s.start.getTime()) && s.start > now)
    .sort((a, b) => a.start - b.start);
  return upcoming[0] || null;
}

async function showStudyReminder(session) {
  const subject = data.subjects.find((x) => x.id === session.subjectId);
  const title = "Study reminder";
  const body = `${session.topic || "Study session"}${subject ? " - " + subject.name : ""} starts at ${formatTime(session.time)}.`;
  try {
    const reg = ("serviceWorker" in navigator) ? await navigator.serviceWorker.getRegistration() : null;
    if (reg && reg.showNotification) {
      await reg.showNotification(title, { body, icon: "./icon-192.png", badge: "./icon-192.png", tag: `studyflow-${session.id}-${session.date}-${session.time}` });
      return;
    }
  } catch {}
  if (notificationPermission() === "granted") {
    try { new Notification(title, { body }); return; } catch {}
  }
  showToast(body);
}

function checkStudyReminders() {
  if (!data.profile?.remindersEnabled) return;
  if (notificationPermission() !== "granted") return;
  const next = nextUpcomingSession();
  if (!next) return;
  const mins = Number(data.profile.reminderMinutes || 15);
  const diffMs = next.start.getTime() - Date.now();
  const diffMin = diffMs / 60000;
  const key = `${next.id}|${next.date}|${next.time}|${mins}`;
  if (diffMin > 0 && diffMin <= mins && !notifiedSessionKeys.has(key)) {
    notifiedSessionKeys.add(key);
    showStudyReminder(next);
  }
}

function scheduleStudyReminderCheck() {
  if (reminderIntervalId) clearInterval(reminderIntervalId);
  reminderIntervalId = null;
  if (!data.profile?.remindersEnabled) return;
  checkStudyReminders();
  reminderIntervalId = setInterval(checkStudyReminders, 30000);
}

function openProfileModal() {
  document.getElementById("profileName").value = data.profile.name;
  document.getElementById("profileRole").value = data.profile.role;
  document.getElementById("profileModalBackdrop").classList.remove("hidden");
  document.getElementById("profileName").focus();
}

function closeProfileModal() {
  document.getElementById("profileModalBackdrop").classList.add("hidden");
}

function openNoteModal(note) {
  if (!note) return;
  activeNote = note;
  document.getElementById("noteModalTitle").textContent = note.name;
  document.getElementById("noteModalContent").textContent = note.content || "This file has no readable text preview.";
  document.getElementById("downloadNoteButton").classList.toggle("hidden", !(note.storagePath || note.dataUrl));
  document.getElementById("noteModalBackdrop").classList.remove("hidden");
}

function closeNoteModal() {
  document.getElementById("noteModalBackdrop").classList.add("hidden");
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.add("hidden"), 2600);
}

function showAuthMessage(message, isError = false) {
  const element = document.getElementById("authMessage");
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function showAuthView(message = "") {
  authRequestId += 1;
  currentUser = null;
  loadedUserId = null;
  document.body.classList.add("auth-required");
  document.getElementById("authView").classList.remove("hidden");
  showAuthMessage(message);
}

function isNetworkFailure(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return error?.name === "AuthRetryableFetchError" ||
    /failed to fetch|network ?error|network request failed|load failed|fetch failed|name_not_resolved|err_internet_disconnected|timed out/.test(message);
}

function showOfflineOption(visible) {
  document.getElementById("offlineModeButton").classList.toggle("hidden", !visible);
}

function enterLocalMode(message = "") {
  localOnly = true;
  encryptionKey = null;
  try {
    localStorage.setItem(LOCAL_ONLY_KEY, "1");
  } catch (_) {}
  authRequestId += 1;
  currentUser = null;
  loadedUserId = null;
  document.body.classList.remove("auth-required");
  document.getElementById("authView").classList.add("hidden");
  document.getElementById("offlineModeButton").classList.add("hidden");
  document.getElementById("localModeChip").classList.remove("hidden");
  const tutorStatus = document.getElementById("aiTutorStatus");
  if (tutorStatus) {
    tutorStatus.textContent = "AI tutor needs cloud sync. The planner, sessions and notes still work locally.";
  }
  applyTheme();
  renderAll();
  if (message) showToast(message);
}

async function cloudReachable() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    await fetch(`${supabaseConfig.url}/auth/v1/health`, {
      mode: "no-cors",
      cache: "no-store",
      signal: controller.signal,
    });
    return true;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function setAuthMode(mode) {
  authMode = mode;
  const signingUp = mode === "signup";
  document.getElementById("authNameLabel").classList.toggle("hidden", !signingUp);
  document.getElementById("authName").required = signingUp;
  document.getElementById("authName").autocomplete = signingUp ? "name" : "off";
  document.getElementById("authPassword").autocomplete = signingUp ? "new-password" : "current-password";
  document.getElementById("authTitle").textContent = signingUp ? "Create your account" : "Welcome back";
  document.getElementById("authSubmit").textContent = signingUp ? "Create account" : "Sign in";
  document.getElementById("authModeToggle").textContent = signingUp ? "Already have an account? Sign in" : "Create an account";
  document.getElementById("resetPasswordButton").classList.toggle("hidden", signingUp);
  showAuthMessage("");
}

async function loadCloudUser(user) {
  if (loadedUserId === user.id) return;
  const requestId = ++authRequestId;
  showAuthMessage("Loading your study space...");
  const { data: row, error } = await supabaseClient
    .from("studyflow_data")
    .select("data")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  if (requestId !== authRequestId) return;

  const key = await getOrCreateEncryptionKey(user.id);

  let cloudData = row?.data;
  let cloudUsable = false;

  if (cloudData) {
    // Check if data is encrypted (our format: base64 string starting with iv+ciphertext)
    if (typeof cloudData === "string" && cloudData.length > 20) {
      try {
        cloudData = await decryptData(cloudData, key);
      } catch (e) {
        // Stop here: continuing would overwrite the cloud copy with this device's data.
        showOfflineOption(true);
        throw new Error("This device doesn't have the key for your cloud data. Sign in on your original device and export a backup.");
      }
    }
    // Check if decrypted/legacy data is usable
    if (!cloudUsable && cloudData &&
      Array.isArray(cloudData.subjects) &&
      Array.isArray(cloudData.sessions)) {
      cloudUsable = true;
    }
  }

  currentUser = user;
  encryptionKey = key;

  // A missing or malformed cloud copy must not wipe the data already on this device.
  data = normalizeCloudData(cloudUsable ? cloudData : data, user);
  loadedUserId = user.id;
  document.getElementById("authView").classList.add("hidden");
  document.body.classList.remove("auth-required");
  applyTheme();
  renderAll();
  if (!cloudUsable) saveData();
}

let deferredInstallPrompt = null;

function isStandaloneMode() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

function syncInstallUi() {
  const btn = document.getElementById("installAppBtn");
  const status = document.getElementById("installAppStatusText");
  if (!btn || !status) return;
  if (isStandaloneMode()) {
    btn.disabled = true;
    btn.textContent = "App installed";
    status.textContent = "Study Flow is installed and running as an app.";
    return;
  }
  const isiOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (deferredInstallPrompt) {
    btn.disabled = false;
    btn.textContent = "Install app";
    status.textContent = "Ready to install. Tap Install app for a full-screen mobile/desktop app.";
    return;
  }
  if (isiOS) {
    btn.disabled = true;
    btn.textContent = "Install from Safari Share";
    status.textContent = "On iPhone/iPad, open in Safari, tap Share, then Add to Home Screen.";
    return;
  }
  btn.disabled = true;
  btn.textContent = "Install app";
  status.textContent = "Install becomes available when your browser supports it (use HTTPS).";
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  syncInstallUi();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  showToast("Study Flow installed");
  syncInstallUi();
});

async function installApp() {
  if (!deferredInstallPrompt) {
    syncInstallUi();
    showToast("Use your browser menu: Install app / Add to Home Screen");
    return;
  }
  deferredInstallPrompt.prompt();
  try { await deferredInstallPrompt.userChoice; } catch {}
  deferredInstallPrompt = null;
  syncInstallUi();
}

document.getElementById("installAppBtn")?.addEventListener("click", installApp);

function renderAll() {
  renderProfile();
  renderToday();
  renderPlanner();
  renderProgress();
  renderSubjects();
  renderStudy();
  scheduleStudyReminderCheck();
  syncInstallUi();
}

function initializeApplication() {
  if (!cloudEnabled) {
    applyTheme();
    renderAll();
    return;
  }

  if (localStorage.getItem(LOCAL_ONLY_KEY) === "1") {
    enterLocalMode();
    return;
  }

  showAuthView();
  setAuthMode("signin");
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    showAuthMessage("Could not load cloud sign-in. You can continue in local mode.", true);
    showOfflineOption(true);
    return;
  }

  try {
    supabaseClient = window.supabase.createClient(supabaseConfig.url, supabaseConfig.anonKey);
  } catch (error) {
    showAuthMessage(`Cloud setup is invalid: ${error.message}`, true);
    showOfflineOption(true);
    return;
  }
  supabaseClient.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") showAuthView();
  });
  showAuthView("Checking your session...");
  cloudReachable().then(async (reachable) => {
    if (!reachable) {
      showAuthMessage("Cloud sync can't be reached right now. Continue in local mode to keep studying; your data will be saved in this browser.", true);
      showOfflineOption(true);
      return;
    }
    const { data: result, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    if (result.session) await loadCloudUser(result.session.user);
    else showAuthView();
  }).catch((error) => {
    if (isNetworkFailure(error)) {
      showAuthMessage("Cloud sync can't be reached right now. Continue in local mode to keep studying; your data will be saved in this browser.", true);
      showOfflineOption(true);
    } else {
      showAuthMessage(`Could not connect to your account: ${error.message || "Please check your Supabase setup"}`, true);
    }
  });
}

function timeToMinutes(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function minutesToTime(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(remainingMinutes).padStart(2, "0")}`;
}

function openAvailabilityModal() {
  if (!data.subjects.length) {
    openSubjectModal();
    showToast("Add a course or unit before creating a study plan");
    return;
  }

  const availability = data.studyAvailability;
  document.querySelectorAll("[data-availability-enabled]").forEach((checkbox) => {
    const day = Number(checkbox.value);
    const savedDay = availability?.days.find((item) => item.day === day);
    checkbox.checked = Boolean(savedDay);
    const start = document.querySelector(`[data-availability-start="${day}"]`);
    const end = document.querySelector(`[data-availability-end="${day}"]`);
    if (savedDay) {
      start.value = savedDay.start;
      end.value = savedDay.end;
    } else {
      start.value = day <= 5 ? "16:00" : "10:00";
      end.value = day <= 5 ? "20:00" : "14:00";
    }
    start.disabled = !checkbox.checked;
    end.disabled = !checkbox.checked;
  });
  document.getElementById("availabilitySessionLength").value = String(availability?.sessionLength || 60);
  document.getElementById("availabilityGoal").textContent = `Your weekly study goal is ${formatHours(data.profile.weeklyGoalMinutes)} hours. We’ll spread sessions across your available days.`;
  const savedPlan = getSavedPlan(selectedDate);
  document.getElementById("availabilityStatus").textContent = savedPlan
    ? `This week already has ${savedPlan.sessionIds.length} saved generated sessions. Saving availability will not change them.`
    : "";
  document.getElementById("saveAvailabilityButton").textContent = savedPlan ? "Save availability" : "Generate saved plan";
  document.getElementById("replacePlanButton").classList.toggle("hidden", !savedPlan);
  document.getElementById("availabilityModalBackdrop").classList.remove("hidden");
}

function closeAvailabilityModal() {
  document.getElementById("availabilityModalBackdrop").classList.add("hidden");
}

function collectAvailability() {
  const days = [];
  for (const checkbox of document.querySelectorAll("[data-availability-enabled]")) {
    if (!checkbox.checked) continue;
    const day = Number(checkbox.value);
    const start = document.querySelector(`[data-availability-start="${day}"]`).value;
    const end = document.querySelector(`[data-availability-end="${day}"]`).value;
    if (!start || !end || timeToMinutes(end) <= timeToMinutes(start)) {
      document.getElementById("availabilityStatus").textContent = "For each selected day, choose an end time after the start time.";
      return null;
    }
    days.push({ day, start, end });
  }
  if (!days.length) {
    document.getElementById("availabilityStatus").textContent = "Select at least one day when you are available.";
    return null;
  }
  return {
    days,
    sessionLength: Number(document.getElementById("availabilitySessionLength").value),
  };
}

function createStudyPlan(availability) {
  const monday = getWeekStart(selectedDate);
  const weekKey = toDateKey(monday);
  const savedPlan = getSavedPlan(selectedDate);
  const oldPlanIds = new Set((savedPlan?.sessionIds || []).filter(
    (id) => !data.sessions.find((session) => session.id === id)?.completed
  ));
  const existingSessions = data.sessions.filter((session) => !oldPlanIds.has(session.id));
  const slotsByDay = availability.days.map((availableDay) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + availableDay.day - 1);
    const dateKey = toDateKey(date);
    if (dateKey < toDateKey(new Date())) return [];
    const start = timeToMinutes(availableDay.start);
    const end = timeToMinutes(availableDay.end);
    const daySessions = existingSessions.filter((session) => session.date === dateKey);
    const slots = [];
    let cursor = start;

    while (cursor + 15 <= end) {
      const duration = Math.floor(Math.min(availability.sessionLength, end - cursor) / 15) * 15;
      if (duration < 15) break;
      const conflict = daySessions.find((session) => {
        const sessionStart = timeToMinutes(session.time);
        const sessionEnd = sessionStart + (Number(session.duration) || 60);
        return cursor < sessionEnd && cursor + duration > sessionStart;
      });
      if (conflict) {
        cursor = Math.max(cursor + 15, timeToMinutes(conflict.time) + (Number(conflict.duration) || 60) + 15);
        continue;
      }
      slots.push({ date: dateKey, time: minutesToTime(cursor), capacity: duration });
      cursor += duration + 15;
    }
    return slots;
  });

  const goalMinutes = data.profile.weeklyGoalMinutes;
  const availableMinutes = slotsByDay.flat().reduce((sum, slot) => sum + slot.capacity, 0);
  if (availableMinutes < goalMinutes) {
    data.studyAvailability = availability;
    saveData();
    document.getElementById("availabilityStatus").textContent =
      `Your selected times fit ${formatHours(availableMinutes)} hours, below your ${formatHours(goalMinutes)}-hour goal. Add availability or lower your goal.`;
    return;
  }

  const selectedSlots = [];
  let remaining = goalMinutes;
  for (let round = 0; remaining > 0; round++) {
    let foundSlot = false;
    for (const daySlots of slotsByDay) {
      const slot = daySlots[round];
      if (!slot) continue;
      const duration = Math.min(slot.capacity, remaining);
      if (duration < 15) continue;
      selectedSlots.push({ ...slot, duration });
      remaining -= duration;
      foundSlot = true;
      if (remaining <= 0) break;
    }
    if (!foundSlot) break;
  }
  if (remaining > 0) {
    document.getElementById("availabilityStatus").textContent = "Could not fit the full weekly goal into those times. Add another available window.";
    return;
  }

  const templates = [
    { name: "Active recall", notes: "Close your notes and quiz yourself on the key definitions and concepts." },
    { name: "Practice problems", notes: "Complete one set of problems without notes, then review mistakes." },
    { name: "Chapter review", notes: "Read the key sections, summarize each one, and mark unclear topics." },
  ];
  const createdAt = Date.now();
  const newSessions = selectedSlots.map((slot, index) => {
    const subject = data.subjects[index % data.subjects.length];
    const template = templates[index % templates.length];
    return {
      id: `generated-${weekKey}-${createdAt}-${index}`,
      generatedWeekKey: weekKey,
      subjectId: subject.id,
      date: slot.date,
      time: slot.time,
      duration: slot.duration,
      pagesRead: 0,
      chaptersCovered: 0,
      topic: `${subject.name} — ${template.name}`,
      notes: template.notes,
      completed: false,
    };
  });
  data.sessions = existingSessions.concat(newSessions);
  data.studyAvailability = availability;
  data.generatedWeeks[weekKey] = {
    sessionIds: newSessions.map((session) => session.id),
    createdAt: new Date().toISOString(),
    goalMinutes,
  };
  saveData();
  closeAvailabilityModal();
  renderPlanner();
  renderToday();
  showToast(`Saved ${newSessions.length} study sessions for this week`);
}

function saveAvailability() {
  const availability = collectAvailability();
  if (!availability) return;
  if (getSavedPlan(selectedDate)) {
    data.studyAvailability = availability;
    saveData();
    closeAvailabilityModal();
    showToast("Availability saved; your existing plan was left unchanged");
    return;
  }
  createStudyPlan(availability);
}

function replaceStudyPlan() {
  const availability = collectAvailability();
  if (!availability) return;
  const savedPlan = getSavedPlan(selectedDate);
  if (!savedPlan || !window.confirm("Replace this week's generated sessions with a new plan? Manual sessions will be kept.")) return;
  createStudyPlan(availability);
}

document.querySelectorAll(".nav-item[data-view]").forEach((button) => button.onclick = () => switchView(button.dataset.view));
document.getElementById("addSessionButton").onclick = () => openSessionModal();
document.getElementById("addSubjectButton").onclick = () => openSubjectModal();
document.getElementById("viewPlannerButton").onclick = () => switchView("planner");
document.getElementById("openSubjectsButton").onclick = () => switchView("subjects");
document.getElementById("previousProgressMonth").onclick = () => {
  progressDate = new Date(progressDate.getFullYear(), progressDate.getMonth() - 1, 1, 12);
  renderProgress();
};
document.getElementById("nextProgressMonth").onclick = () => {
  progressDate = new Date(progressDate.getFullYear(), progressDate.getMonth() + 1, 1, 12);
  renderProgress();
};
document.getElementById("progressTodayButton").onclick = () => {
  progressDate = new Date();
  renderProgress();
};
document.querySelectorAll("[data-progress-period]").forEach((button) => {
  button.onclick = () => {
    progressPeriod = button.dataset.progressPeriod;
    renderProgressChart();
  };
});
document.querySelectorAll("[data-progress-metric]").forEach((button) => {
  button.onclick = () => {
    progressMetric = button.dataset.progressMetric;
    renderProgressCalendar();
    renderProgressChart();
  };
});
document.getElementById("viewProgressDayButton").onclick = () => {
  const date = dateFromKey(document.getElementById("viewProgressDayButton").dataset.date);
  if (!date) return;
  selectedDate = date;
  switchView("today");
};
document.getElementById("generatePlanButton").onclick = openAvailabilityModal;
document.getElementById("closeAvailabilityModal").onclick = closeAvailabilityModal;
document.getElementById("cancelAvailabilityModal").onclick = closeAvailabilityModal;
document.getElementById("replacePlanButton").onclick = replaceStudyPlan;
document.getElementById("availabilityForm").onsubmit = (event) => {
  event.preventDefault();
  saveAvailability();
};
document.querySelectorAll("[data-availability-enabled]").forEach((checkbox) => {
  checkbox.onchange = () => {
    const day = checkbox.value;
    document.querySelector(`[data-availability-start="${day}"]`).disabled = !checkbox.checked;
    document.querySelector(`[data-availability-end="${day}"]`).disabled = !checkbox.checked;
  };
});
document.getElementById("closeModal").onclick = closeSessionModal;
document.getElementById("cancelModal").onclick = closeSessionModal;
document.getElementById("closeSubjectModal").onclick = closeSubjectModal;
document.getElementById("cancelSubjectModal").onclick = closeSubjectModal;
document.querySelector(".menu-button").onclick = () => document.querySelector(".sidebar").classList.toggle("open");
document.getElementById("settingsButton").onclick = openSettingsModal;
document.getElementById("profileButton").onclick = openProfileModal;
document.getElementById("profileButton").onkeydown = (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    openProfileModal();
  }
};
document.getElementById("closeSettingsModal").onclick = closeSettingsModal;
document.getElementById("cancelSettingsModal").onclick = closeSettingsModal;
document.getElementById("closeProfileModal").onclick = closeProfileModal;
document.getElementById("cancelProfileModal").onclick = closeProfileModal;
document.getElementById("previousDay").onclick = () => { selectedDate.setDate(selectedDate.getDate() - 1); renderToday(); };
document.getElementById("nextDay").onclick = () => { selectedDate.setDate(selectedDate.getDate() + 1); renderToday(); };
document.getElementById("modalBackdrop").onclick = (event) => { if (event.target === event.currentTarget) closeSessionModal(); };
document.getElementById("availabilityModalBackdrop").onclick = (event) => { if (event.target === event.currentTarget) closeAvailabilityModal(); };
document.getElementById("subjectModalBackdrop").onclick = (event) => { if (event.target === event.currentTarget) closeSubjectModal(); };
document.getElementById("settingsModalBackdrop").onclick = (event) => { if (event.target === event.currentTarget) closeSettingsModal(); };
document.getElementById("profileModalBackdrop").onclick = (event) => { if (event.target === event.currentTarget) closeProfileModal(); };
document.getElementById("noteModalBackdrop").onclick = (event) => { if (event.target === event.currentTarget) closeNoteModal(); };
document.getElementById("closeNoteModal").onclick = closeNoteModal;

// Storage event handlers (delegated)
const refreshBtn = document.getElementById("refreshStorageBtn");
if (refreshBtn) refreshBtn.onclick = () => loadCloudStorage();

const clearBtn = document.getElementById("clearStorageBtn");
if (clearBtn) clearBtn.onclick = async () => {
  if (!confirm("Delete all your cloud notes? This cannot be undone.")) return;
  if (!cloudEnabled || localOnly || !currentUser || !supabaseClient) return;
  try {
    const files = await listCloudFiles();
    if (files?.length) {
      const paths = files.map(f => `${currentUser.id}/${f.name}`);
      const { error } = await supabaseClient.storage.from("studyflow-notes").remove(paths);
      if (error) throw error;
    }
    // Also clear local references
    for (const subject of data.subjects) subject.notes = [];
    saveData();
    loadCloudStorage();
    renderStudyNotes();
    renderSubjects();
    showToast("All cloud files deleted");
  } catch (e) {
    showToast(`Could not clear storage: ${e.message}`);
  }
};

document.getElementById("storageFiles")?.addEventListener("click", async (e) => {
  const dlBtn = e.target.closest("[data-download]");
  const delBtn = e.target.closest("[data-delete]");
  if (!cloudEnabled || localOnly || !currentUser || !supabaseClient) return;

  if (dlBtn) {
    const fileName = dlBtn.dataset.download;
    const path = `${currentUser.id}/${fileName}`;
    try {
      const { data: file, error } = await supabaseClient.storage.from("studyflow-notes").download(path);
      if (error) throw error;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = fileName.split("/").pop();
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (err) {
      showToast(`Download failed: ${err.message}`);
    }
  }

  if (delBtn) {
    const fileName = delBtn.dataset.delete;
    if (!confirm(`Delete "${fileName}"?`)) return;
    const path = `${currentUser.id}/${fileName}`;
    try {
      const { error } = await supabaseClient.storage.from("studyflow-notes").remove([path]);
      if (error) throw error;
      // Remove local reference
      for (const subject of data.subjects) {
        subject.notes = subject.notes.filter(n => n.storagePath !== path);
      }
      saveData();
      loadCloudStorage();
      renderStudyNotes();
      renderSubjects();
      showToast("File deleted");
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  }
});

// Encryption key management
const rotateKeyBtn = document.getElementById("rotateKeyBtn");
if (rotateKeyBtn) rotateKeyBtn.onclick = async () => {
  if (!currentUser || !encryptionKey || !supabaseClient) return;
  if (!confirm("This will generate a new encryption key and re-encrypt all your cloud data. Continue?")) return;

  try {
    // Generate new key
    const newKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const exported = await crypto.subtle.exportKey("raw", newKey);
    const keyName = ENCRYPTION_KEY_PREFIX + currentUser.id;
    localStorage.setItem(keyName, btoa(String.fromCharCode(...new Uint8Array(exported))));

    // Re-encrypt local data with new key and save to cloud
    encryptionKey = newKey;
    saveData();
    showToast("Encryption key rotated and data re-encrypted");
  } catch (e) {
    showToast(`Key rotation failed: ${e.message}`);
  }
};

const exportKeyBtn = document.getElementById("exportKeyBtn");
if (exportKeyBtn) exportKeyBtn.onclick = async () => {
  if (!currentUser || !encryptionKey) return;
  try {
    const exported = await crypto.subtle.exportKey("raw", encryptionKey);
    const b64 = btoa(String.fromCharCode(...new Uint8Array(exported)));
    const blob = new Blob([JSON.stringify({ key: b64, algorithm: "AES-256-GCM", created: new Date().toISOString() }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `studyflow-encryption-key-${currentUser.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Encryption key exported — store this file securely!");
  } catch (e) {
    showToast(`Export failed: ${e.message}`);
  }
};

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

document.getElementById("exportDataBtn")?.addEventListener("click", () => {
  const payload = { exportedAt: new Date().toISOString(), app: "studyflow", version: 1, data };
  downloadJson(`studyflow-backup-${new Date().toISOString().slice(0,10)}.json`, payload);
  showToast("Backup exported");
});

document.getElementById("importDataBtn")?.addEventListener("click", () => {
  document.getElementById("importDataInput")?.click();
});

document.getElementById("importDataInput")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const incoming = parsed?.data && Array.isArray(parsed.data.subjects) ? parsed.data : parsed;
    if (!incoming || !Array.isArray(incoming.subjects) || !Array.isArray(incoming.sessions)) throw new Error("Invalid backup file");
    const ok = confirm("Import this backup? This will replace your current local Study Flow data on this device.");
    if (!ok) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(incoming));
    data = loadData();
    saveData();
    applyTheme();
    renderAll();
    showToast("Backup imported");
    closeSettingsModal();
  } catch (err) {
    showToast(`Import failed: ${err.message || "invalid file"}`);
  }
});

document.getElementById("downloadNoteButton").onclick = async () => {
  if (!activeNote) return;
  if (activeNote.dataUrl) {
    const link = document.createElement("a");
    link.href = activeNote.dataUrl;
    link.download = activeNote.name || "note";
    link.click();
    return;
  }
  if (!activeNote.storagePath || !supabaseClient) return;
  const { data: file, error } = await supabaseClient.storage
    .from("studyflow-notes")
    .download(activeNote.storagePath);
  if (error) {
    showToast(`Could not download note: ${error.message}`);
    return;
  }
  const link = document.createElement("a");
  const objectUrl = URL.createObjectURL(file);
  link.href = objectUrl;
  link.download = activeNote.name;
  link.click();
  URL.revokeObjectURL(objectUrl);
};
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closeSessionModal();
  closeAvailabilityModal();
  closeSubjectModal();
  closeSettingsModal();
  closeProfileModal();
  closeNoteModal();
  document.querySelector(".sidebar").classList.remove("open");
});

document.getElementById("settingsForm").onsubmit = async (event) => {
  event.preventDefault();
  const accentInput = document.getElementById("customAccentColor");
  const selectedAccent = accentInput.value || "#6659d9";
  const remindersEnabled = Boolean(document.getElementById("studyRemindersEnabled")?.checked);
  const reminderMinutes = Math.max(1, Math.min(180, Number(document.getElementById("reminderMinutes")?.value || 15)));
  if (remindersEnabled) {
    const ok = await ensureNotificationPermission();
    if (!ok) {
      showToast("Notification permission was not granted. Reminders were not enabled.");
    }
  }
  data.profile = {
    ...data.profile,
    weeklyGoalMinutes: Math.round(Number(document.getElementById("weeklyGoalHours").value) * 60),
    theme: document.getElementById("themeSelect").value,
    accentColor: selectedAccent,
    remindersEnabled: remindersEnabled && notificationPermission() === "granted",
    reminderMinutes,
  };
  saveData();
  applyTheme();
  closeSettingsModal();
  renderToday();
  scheduleStudyReminderCheck();
  showToast("Settings saved");
};

document.getElementById("profileForm").onsubmit = (event) => {
  event.preventDefault();
  const name = document.getElementById("profileName").value.trim();
  if (!name) {
    document.getElementById("profileName").focus();
    return;
  }
  data.profile = {
    ...data.profile,
    name,
    role: document.getElementById("profileRole").value.trim(),
  };
  saveData();
  closeProfileModal();
  renderToday();
  showToast("Profile updated");
};

// Live theme preview in settings modal
document.getElementById("themeSelect")?.addEventListener("change", (e) => {
  document.documentElement.setAttribute("data-theme", e.target.value);
});

// Live accent color preview in settings modal
document.getElementById("customAccentColor")?.addEventListener("input", (e) => {
  const accent = e.target.value;
  document.documentElement.style.setProperty("--user-primary", accent);
  const hex = accent.replace("#", "");
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const darkR = Math.round(r * 0.85);
  const darkG = Math.round(g * 0.85);
  const darkB = Math.round(b * 0.85);
  const dark = `#${darkR.toString(16).padStart(2, "0")}${darkG.toString(16).padStart(2, "0")}${darkB.toString(16).padStart(2, "0")}`;
  const lightR = Math.round(r + (255 - r) * 0.1);
  const lightG = Math.round(g + (255 - g) * 0.1);
  const lightB = Math.round(b + (255 - b) * 0.1);
  const light = `#${lightR.toString(16).padStart(2, "0")}${lightG.toString(16).padStart(2, "0")}${lightB.toString(16).padStart(2, "0")}`;
  document.documentElement.style.setProperty("--user-primary-dark", dark);
  document.documentElement.style.setProperty("--user-primary-light", light);
});

document.getElementById("authModeToggle").onclick = () => setAuthMode(authMode === "signin" ? "signup" : "signin");
document.getElementById("authForm").onsubmit = async (event) => {
  event.preventDefault();
  const submitButton = document.getElementById("authSubmit");
  const email = document.getElementById("authEmail").value.trim();
  const password = document.getElementById("authPassword").value;
  submitButton.disabled = true;
  showAuthMessage(authMode === "signup" ? "Creating your account..." : "Signing in...");
  try {
    if (authMode === "signup") {
      const name = document.getElementById("authName").value.trim();
      const { data: result, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: { data: { full_name: name }, emailRedirectTo: window.location.origin },
      });
      if (error) throw error;
      if (result.session) await loadCloudUser(result.session.user);
      else showAuthMessage("Account created. Check your email to confirm it, then sign in.");
    } else {
      const { data: result, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await loadCloudUser(result.user);
    }
  } catch (error) {
    if (isNetworkFailure(error)) {
      showAuthMessage("Can't reach the cloud server. Continue in local mode, or check your connection and try again.", true);
      showOfflineOption(true);
    } else {
      showAuthMessage(error.message || "Authentication failed. Please try again.", true);
    }
  } finally {
    submitButton.disabled = false;
  }
};

document.getElementById("resetPasswordButton").onclick = async () => {
  const email = document.getElementById("authEmail").value.trim();
  if (!email) {
    showAuthMessage("Enter your email address first.", true);
    document.getElementById("authEmail").focus();
    return;
  }
  try {
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin,
    });
    if (error) throw error;
    showAuthMessage("If an account exists for that email, a password reset link has been sent.");
  } catch (error) {
    if (isNetworkFailure(error)) {
      showAuthMessage("Can't reach the cloud server. Continue in local mode, or try again when you're back online.", true);
      showOfflineOption(true);
    } else {
      showAuthMessage(error.message || "Could not send the reset email.", true);
    }
  }
};

document.getElementById("signOutButton").onclick = async () => {
  if (localOnly) {
    closeSettingsModal();
    return;
  }
  const { error } = await supabaseClient.auth.signOut();
  if (error) showToast(`Could not sign out: ${error.message}`);
  else {
    encryptionKey = null;
    closeSettingsModal();
    showAuthView();
  }
};

document.getElementById("sessionForm").onsubmit = (event) => {
  event.preventDefault();
  const id = document.getElementById("sessionId").value;
  const existingSession = id ? data.sessions.find((item) => item.id === id) : null;
  const session = {
    ...(existingSession || {}),
    id: id || `session-${Date.now()}`,
    subjectId: document.getElementById("sessionSubject").value,
    date: document.getElementById("sessionDate").value,
    time: document.getElementById("sessionTime").value,
    duration: Number(document.getElementById("sessionDuration").value),
    pagesRead: Number(document.getElementById("sessionPagesRead").value) || 0,
    chaptersCovered: Number(document.getElementById("sessionChaptersCovered").value) || 0,
    topic: document.getElementById("sessionTopic").value.trim(),
    notes: document.getElementById("sessionNotes").value.trim(),
    completed: Boolean(existingSession?.completed),
  };
  normalizeSessionProgress([session]);
  if (id) data.sessions = data.sessions.map((item) => item.id === id ? session : item);
  else data.sessions.push(session);
  saveData();
  selectedDate = new Date(`${session.date}T12:00:00`);
  closeSessionModal();
  renderToday();
  renderPlanner();
  showToast(id ? "Study session updated" : "Study session added");
};

document.querySelectorAll(".color-option").forEach((button) => {
  button.onclick = () => {
    selectedColor = button.dataset.color;
    document.querySelectorAll(".color-option").forEach((item) => item.classList.toggle("selected", item === button));
  };
});

document.getElementById("subjectForm").onsubmit = (event) => {
  event.preventDefault();
  const id = document.getElementById("subjectId").value;
  const existing = id ? data.subjects.find((item) => item.id === id) : null;
  const subject = { id: id || `subject-${Date.now()}`, name: document.getElementById("subjectName").value.trim(), course: document.getElementById("subjectCourse").value.trim(), color: selectedColor, notes: existing?.notes || [] };
  if (id) data.subjects = data.subjects.map((item) => item.id === id ? subject : item);
  else data.subjects.push(subject);
  saveData();
  closeSubjectModal();
  renderSubjects();
  renderToday();
  showToast(id ? "Course or unit updated" : "Course or unit added");
};

document.querySelectorAll(".persona-card").forEach((button) => {
  button.onclick = () => {
    selectedPersona = button.dataset.persona;
    document.querySelectorAll(".persona-card").forEach((item) => item.classList.toggle("selected", item === button));
    renderStudyFocus();
  };
});

document.getElementById("studySubject").addEventListener("change", () => {
  renderStudyNotes();
  renderStudyFocus();
  renderStudyAI(true);
});

document.getElementById("aiStudyMode").onchange = updateStudyTaskControls;

document.getElementById("aiChatForm").onsubmit = async (event) => {
  event.preventDefault();
  const prompt = document.getElementById("aiPrompt");
  const askButton = document.getElementById("askAIButton");
  const status = document.getElementById("aiTutorStatus");
  const question = prompt.value.trim();
  if (!question) return;
  if (localOnly) {
    status.classList.add("error");
    status.textContent = "The AI tutor needs a cloud connection. The planner, sessions and notes still work locally.";
    return;
  }
  if (!currentUser || !supabaseClient) return;

  const subject = getSubject(document.getElementById("studySubject").value);
  const focus = getSessionsForDate(selectedDate).find((session) =>
    session.subjectId === subject?.id && !session.completed
  );
  const mode = document.getElementById("aiStudyMode").value;
  const difficulty = document.getElementById("aiTaskDifficulty").value;
  const userMessage = { role: "user", content: question };
  aiConversation.push(userMessage);
  appendAIMessage("user", question);
  prompt.value = "";
  prompt.disabled = true;
  askButton.disabled = true;
  status.classList.remove("error");
  status.textContent = "Thinking through your question...";

  try {
    const { data: result, error } = await supabaseClient.functions.invoke("study-tutor", {
      body: {
        mode,
        ...(mode === "generate_tasks" ? { difficulty } : {}),
        messages: aiConversation.slice(-10),
        context: {
          courseName: subject?.name || "",
          courseCode: subject?.course || "",
          focusTopic: focus?.topic || "",
        },
      },
    });
    if (error) throw error;
    if (typeof result?.reply !== "string" || !result.reply.trim()) {
      throw new Error("The tutor returned an empty answer. Please try again.");
    }
    aiConversation.push({ role: "assistant", content: result.reply });
    appendAIMessage("assistant", result.reply);
    status.textContent = "Ready for your next question.";
  } catch (error) {
    const message = await getStudyTutorErrorMessage(error);
    appendAIMessage("assistant", `I couldn’t answer just now: ${message}`);
    status.classList.add("error");
    status.textContent = message;
  } finally {
    prompt.disabled = false;
    askButton.disabled = false;
    prompt.focus();
  }
};

document.getElementById("timerPreset").onchange = (event) => {
  const customLabel = document.getElementById("customTimerLabel");
  customLabel.classList.toggle("hidden", event.target.value !== "custom");
  if (event.target.value !== "custom") setTimerMinutes(Number(event.target.value));
};

document.getElementById("customTimerMinutes").onchange = (event) => {
  const minutes = Math.max(1, Math.min(240, Number(event.target.value) || 1));
  event.target.value = String(minutes);
  setTimerMinutes(minutes);
};

document.getElementById("toggleTimer").onclick = () => {
  if (timerRunning) {
    stopTimer();
    return;
  }
  if (timerRemaining <= 0) timerRemaining = timerTotal;
  const endsAt = Date.now() + timerRemaining * 1000;
  timerRunning = true;
  saveTimerState();
  document.getElementById("timerButtonIcon").textContent = "Ⅱ";
  document.getElementById("timerButtonText").textContent = "Pause";
  timerInterval = setInterval(() => {
    timerRemaining = Math.ceil((endsAt - Date.now()) / 1000);
    if (timerRemaining <= 0) {
      timerRemaining = 0;
      updateTimerDisplay();
      stopTimer(false);
      showToast("Focus session complete");
      return;
    }
    updateTimerDisplay();
    saveTimerState();
  }, 1000);
};

document.getElementById("resetTimer").onclick = () => {
  const preset = document.getElementById("timerPreset").value;
  const minutes = preset === "custom" ? Number(document.getElementById("customTimerMinutes").value) : Number(preset);
  setTimerMinutes(minutes);
};

document.getElementById("studyNoteUpload").onchange = async (event) => {
  const subjectId = document.getElementById("studySubject").value;
  const subject = getSubject(subjectId);
  if (!subject) return;
  let added = 0;
  for (const file of Array.from(event.target.files)) {
    if (file.size > 100 * 1024 * 1024) {
      showToast(`${file.name} is larger than 100 MB`);
      continue;
    }
    let content = "";
    if (file.type.startsWith("text/") || /\.(txt|md)$/i.test(file.name)) {
      content = await file.text();
    }
    const note = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: file.name,
      type: file.type || "application/octet-stream",
      size: file.size,
      content,
    };
    if (cloudEnabled && !localOnly && currentUser && supabaseClient) {
      const path = `${currentUser.id}/${note.id}/${encodeURIComponent(file.name)}`;
      const { error } = await supabaseClient.storage
        .from("studyflow-notes")
        .upload(path, file, { contentType: note.type, upsert: false });
      if (error) {
        // Fallback: keep note locally so the user doesn't lose it.
        if (content || file.size <= 2 * 1024 * 1024) {
          if (!content && file.size <= 2 * 1024 * 1024) {
            try {
              note.dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ""));
                reader.onerror = () => reject(reader.error || new Error("read failed"));
                reader.readAsDataURL(file);
              });
            } catch (_) {
              // keep metadata-only note
            }
          }
          showToast(`Cloud upload failed for ${file.name}; saved locally (${error.message})`);
        } else {
          showToast(`Could not upload ${file.name}: ${error.message}`);
          continue;
        }
      } else {
        note.storagePath = path;
      }
    }
    subject.notes.push(note);
    added += 1;
  }
  try {
    saveData();
  } catch (_) {
    showToast("Storage is full; remove some notes");
  }
  event.target.value = "";
  renderStudyNotes();
  renderSubjects();
  if (added) showToast(added === 1 ? "Note added" : `${added} notes added`);
};

document.getElementById("offlineModeButton").onclick = () => {
  enterLocalMode("Local mode enabled. Data is saved in this browser.");
};

document.getElementById("localModeChip").onclick = () => {
  try {
    localStorage.removeItem(LOCAL_ONLY_KEY);
  } catch (_) {}
  location.reload();
};

initializeApplication();

// Manifest shortcuts open /?view=...
const startView = new URLSearchParams(location.search).get("view");
if (["today", "planner", "progress"].includes(startView)) switchView(startView);
