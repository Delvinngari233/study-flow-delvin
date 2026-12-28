(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.StudyflowUtils = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function toDateKey(date) {
    const d = date instanceof Date ? date : new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function dateFromKey(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
    const [y, m, d] = key.split("-").map(Number);
    const date = new Date(y, m - 1, d, 12, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function getWeekStart(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day; // Monday start
    d.setDate(d.getDate() + diff);
    return d;
  }

  function getWeekKey(date) {
    return toDateKey(getWeekStart(date));
  }

  function normalizeSessionProgress(sessions) {
    if (!Array.isArray(sessions)) return [];
    return sessions.map((session) => {
      const pagesRead = Number(session?.pagesRead);
      const chaptersCovered = Number(session?.chaptersCovered);
      return {
        ...session,
        pagesRead: Number.isFinite(pagesRead) && pagesRead >= 0 ? Math.round(pagesRead) : 0,
        chaptersCovered: Number.isFinite(chaptersCovered) && chaptersCovered >= 0 ? Math.round(chaptersCovered * 2) / 2 : 0,
      };
    });
  }

  function computeStreak(completedDateKeys, todayKey) {
    const unique = Array.from(new Set((completedDateKeys || []).filter(Boolean))).sort();
    if (!unique.length) return { current: 0, best: 0 };

    let best = 1;
    let run = 1;
    for (let i = 1; i < unique.length; i++) {
      const prev = dateFromKey(unique[i - 1]);
      const cur = dateFromKey(unique[i]);
      if (!prev || !cur) continue;
      const diffDays = Math.round((cur - prev) / 86400000);
      if (diffDays === 1) {
        run += 1;
        if (run > best) best = run;
      } else if (diffDays > 1) {
        run = 1;
      }
    }

    const today = dateFromKey(todayKey);
    if (!today) return { current: 0, best };

    const set = new Set(unique);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    let cursor = null;
    if (set.has(toDateKey(today))) cursor = today;
    else if (set.has(toDateKey(yesterday))) cursor = yesterday;
    else return { current: 0, best };

    let current = 0;
    while (cursor && set.has(toDateKey(cursor))) {
      current += 1;
      const next = new Date(cursor);
      next.setDate(cursor.getDate() - 1);
      cursor = next;
    }
    return { current, best: Math.max(best, current) };
  }

  function computeDailyStats(sessions, startDate, endDate) {
    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);
    const end = new Date(endDate);
    end.setHours(0, 0, 0, 0);
    const byDay = new Map();

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = toDateKey(d);
      byDay.set(key, { date: new Date(d), minutes: 0, topics: 0, pages: 0, chapters: 0, topicNames: [] });
    }

    for (const session of sessions || []) {
      if (!session || !session.completed) continue;
      const stat = byDay.get(session.date);
      if (!stat) continue;
      stat.minutes += Number(session.duration) || 0;
      stat.topics += 1;
      stat.pages += Number(session.pagesRead) || 0;
      stat.chapters += Number(session.chaptersCovered) || 0;
      if (session.topic) stat.topicNames.push(session.topic);
    }

    return Array.from(byDay.values());
  }

  function getReviewSuggestions(sessions, subjects, todayKey, limit = 5) {
    const today = dateFromKey(todayKey) || new Date();
    const subjectMap = new Map((subjects || []).map((s) => [s.id, s]));
    const completed = (sessions || [])
      .filter((s) => s && s.completed && s.date && s.topic)
      .map((s) => {
        const d = dateFromKey(s.date);
        const daysAgo = d ? Math.floor((today - d) / 86400000) : null;
        return { ...s, daysAgo };
      })
      .filter((s) => s.daysAgo !== null && s.daysAgo >= 2);

    // Keep the most recent completed session per topic+subject.
    const latestByTopic = new Map();
    for (const s of completed.sort((a, b) => a.daysAgo - b.daysAgo)) {
      const key = `${s.subjectId || ""}::${s.topic.trim().toLowerCase()}`;
      if (!latestByTopic.has(key)) latestByTopic.set(key, s);
    }

    // Score: due for review (2-6 days ideal, 7+ urgent), not completed again recently.
    const suggestions = Array.from(latestByTopic.values())
      .map((s) => {
        const due = s.daysAgo >= 7 ? 3 : s.daysAgo >= 3 ? 2 : 1;
        const subject = subjectMap.get(s.subjectId);
        return {
          sessionId: s.id,
          subjectId: s.subjectId,
          subjectName: subject?.name || "Subject",
          subjectColor: subject?.color || "#6659d9",
          topic: s.topic,
          daysAgo: s.daysAgo,
          priority: due,
          reason: s.daysAgo >= 7 ? `Last reviewed ${s.daysAgo} days ago` : `Reviewed ${s.daysAgo} days ago — good time to revisit`,
        };
      })
      .sort((a, b) => b.priority - a.priority || b.daysAgo - a.daysAgo)
      .slice(0, limit);

    return suggestions;
  }

  function getOnboardingSteps(data) {
    const subjects = Array.isArray(data?.subjects) ? data.subjects : [];
    const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
    const completed = sessions.filter((s) => s && s.completed).length;
    const hasPlan = data?.generatedWeeks && Object.keys(data.generatedWeeks).length > 0;
    const hasNote = subjects.some((s) => Array.isArray(s.notes) && s.notes.length > 0);
    return [
      { id: "subject", label: "Add your first course or unit", done: subjects.length > 0 },
      { id: "session", label: "Plan a study session", done: sessions.length > 0 },
      { id: "plan", label: "Generate a weekly plan", done: hasPlan },
      { id: "complete", label: "Complete a study session", done: completed > 0 },
      { id: "note", label: "Upload a note or use the AI tutor", done: hasNote || completed > 0 },
    ];
  }

  return {
    toDateKey,
    dateFromKey,
    getWeekStart,
    getWeekKey,
    normalizeSessionProgress,
    computeStreak,
    computeDailyStats,
    getReviewSuggestions,
    getOnboardingSteps,
  };
});