'use strict';

// 시청 세션 에이전트 (기말 프로젝트, ROADMAP #17~#18)
// 사용자가 고른 채널의 영상 안에서, 시청 반응을 관찰해 다음 영상을 스스로 고른다.
// 한 바퀴: 영상을 떠날 때 반응을 관찰(observe) → 유형별 점수 고치기 → 다음 영상 고르기(pick) → 고른 이유 남기기
// 화면(DOM)이나 플레이어를 직접 건드리지 않아서, 앱(app.js)과 시뮬레이션(tests/simulate.html)이 같은 코드를 쓴다.

const AGENT_GOALS = ['taste', 'unseen', 'short']; // 취향 맞추기 / 안 본 영상 먼저 / 짧은 영상 위주
const AGENT_RECENT = 5;            // 전략을 정할 때 보는 최근 반응 수
const AGENT_EXPLORE = { explore: 0.6, normal: 0.3, focus: 0.1 }; // 전략별 탐색 강도 (시도 보너스의 크기)
const AGENT_GOOD = 0.75;           // 이 점수 이상이면 "거의 끝까지 본 영상"으로 센다 (설명 문구용)
const AGENT_SHORT_BONUS = 0.3;     // "짧은 영상 위주" 목표일 때 짧은 영상에 더하는 점수
const AGENT_SEEN_MAX = 5000;       // 기억해 두는 "본 영상" 수의 상한
const REWATCH_BONUS = 0.2;

// ===== 관찰: 반응 점수 =====
// r: { watched: 영상에서 어디까지 봤나(초), duration: 영상 길이(초), liked, disliked, comments }
// 2배속은 신호로 보지 않는다: 흐른 시간이 아니라 영상의 위치로 재므로 2배속으로 끝까지 봐도 그냥 끝까지 본 것이다.
function watchRatio(r) {
  return r.duration > 0 ? Math.min(r.watched / r.duration, 1) : 0;
}

function reactionScore(r) {
  if (r.disliked) return 0;
  if (r.watched < 3) return 0; // 3초 안에 넘김
  let score = watchRatio(r) >= 0.9 ? 1 : watchRatio(r);
  if (r.liked) score += 0.3;
  if (r.comments) score += 0.1;
  return Math.min(score, 1);
}

// 건너뛰기: 3초 안에 넘겼거나 25% 미만 보고 넘김 (수락 기준 1 의 건너뛰기 비율은 이것으로 센다)
function isSkip(r) {
  return r.watched < 3 || watchRatio(r) < 0.25;
}

// ===== 영상의 유형 =====
// video: { id, channelId, channelTitle, duration(초), publishedAt(ISO), viewCount }
function lengthBucket(sec) {
  if (sec == null) return null;
  if (sec < 20) return 'short';
  return sec <= 40 ? 'mid' : 'long';
}

function ageDays(video, now) {
  return video.publishedAt ? Math.max(1, (now - new Date(video.publishedAt).getTime()) / 86400000) : null;
}

function ageBucket(days) {
  if (days == null) return null;
  if (days <= 30) return 'recent';
  return days <= 365 ? 'year' : 'old';
}

// 인기: 급상승순과 같은 하루 평균 조회수를 목록 안에서 셋으로 나눈다
function speedOf(video, now) {
  const days = ageDays(video, now);
  return video.viewCount != null && days ? video.viewCount / days : null;
}

const FEATURE_LABELS = {
  'len:short': '짧은 영상',
  'len:mid': '보통 길이 영상',
  'len:long': '긴 영상',
  'age:recent': '최근 30일 안에 올라온 영상',
  'age:year': '올해 올라온 영상',
  'age:old': '1년 넘은 영상',
  'pop:high': '요즘 조회수가 빨리 느는 영상',
  'pop:mid': '조회수가 보통으로 느는 영상',
  'pop:low': '조회수가 천천히 느는 영상',
};

function createAgent({ videos, memory, goal = 'taste', rng = Math.random, now = Date.now() }) {
  // memory: 저장해 두는 기억 { stats: { 유형: { n, sum, good } }, seen: [videoId...] } (user-data.js 가 저장/삭제)
  const mem = memory || {};
  mem.stats = mem.stats || {};
  mem.seen = mem.seen || [];
  const seen = new Set(mem.seen);

  const byId = new Map(videos.map((v) => [v.id, v]));
  const channelTitles = new Map(videos.map((v) => [v.channelId, v.channelTitle]));

  // 인기 기준선: 목록 안의 하루 평균 조회수를 크기순으로 세워 1/3, 2/3 지점
  const speeds = videos.map((v) => speedOf(v, now)).filter((x) => x != null).sort((a, b) => a - b);
  const cut1 = speeds[Math.floor(speeds.length / 3)];
  const cut2 = speeds[Math.floor((speeds.length * 2) / 3)];

  const featureCache = new Map();
  function featuresOf(id) {
    if (featureCache.has(id)) return featureCache.get(id);
    const v = byId.get(id);
    const keys = [];
    if (v) {
      if (v.channelId) keys.push(`ch:${v.channelId}`);
      const len = lengthBucket(v.duration);
      if (len) keys.push(`len:${len}`);
      const age = ageBucket(ageDays(v, now));
      if (age) keys.push(`age:${age}`);
      const speed = speedOf(v, now);
      if (speed != null && speeds.length >= 3) keys.push(`pop:${speed >= cut2 ? 'high' : speed >= cut1 ? 'mid' : 'low'}`);
    }
    featureCache.set(id, keys);
    return keys;
  }

  function labelOf(key) {
    if (key.startsWith('ch:')) return `${channelTitles.get(key.slice(3)) || '이'} 채널 영상`;
    return FEATURE_LABELS[key] || key;
  }

  // 유형별 기억: 처음 보는 유형은 "모름 = 0.5" 로 시작한다
  function stat(key) {
    return mem.stats[key] || { n: 0, sum: 0, good: 0 };
  }
  function meanOf(s) {
    return s.n ? Math.min(s.sum / s.n, 1) : 0.5;
  }

  // ===== 상태 =====
  let currentGoal = AGENT_GOALS.includes(goal) ? goal : 'taste';
  let mode = 'normal';           // 'explore' | 'normal' | 'focus' (전략)
  let recent = [];               // 이번 세션의 최근 반응 점수
  let round = new Set();         // 이번 바퀴에 이미 튼 영상
  const decisions = new Map();   // videoId -> 고른 이유
  const log = [];                // 에이전트가 한 일 (관찰, 전략 변경)

  // ===== 전략 바꾸기 =====
  function updateMode() {
    if (recent.length < AGENT_RECENT) return;
    const avg = recent.slice(-AGENT_RECENT).reduce((a, b) => a + b, 0) / AGENT_RECENT;
    const next = avg < 0.3 ? 'explore' : avg > 0.7 ? 'focus' : 'normal';
    if (next !== mode) {
      log.push({ type: 'mode', from: mode, to: next, avg });
      mode = next;
    }
  }

  // ===== 관찰 =====
  function observe(id, reaction) {
    const score = reactionScore(reaction);
    for (const key of featuresOf(id)) {
      const s = stat(key);
      mem.stats[key] = { n: s.n + 1, sum: s.sum + score, good: s.good + (score >= AGENT_GOOD ? 1 : 0) };
    }
    if (!seen.has(id)) {
      seen.add(id);
      mem.seen.push(id);
      if (mem.seen.length > AGENT_SEEN_MAX) seen.delete(mem.seen.shift());
    }
    recent.push(score);
    log.push({ type: 'observe', id, score, skip: isSkip(reaction) });
    updateMode();
    return score;
  }

  // 이전 영상으로 돌아가 다시 보면 그 영상의 유형에 보너스를 준다
  function rewatch(id) {
    for (const key of featuresOf(id)) {
      const s = stat(key);
      if (s.n) mem.stats[key] = { ...s, sum: s.sum + REWATCH_BONUS };
    }
    log.push({ type: 'rewatch', id });
  }

  // ===== 결정 =====
  function scoreOf(id) {
    const keys = featuresOf(id);
    let expected = 0.5;
    let bonus = 0;
    let best = null;        // 예상 만족을 가장 많이 올린 유형
    let leastSeen = null;   // 가장 덜 본 유형
    for (const key of keys) {
      const s = stat(key);
      const delta = meanOf(s) - 0.5;
      expected += delta;
      bonus += 1 / Math.sqrt(s.n + 1);
      if (!best || delta > best.delta) best = { key, delta, s };
      if (!leastSeen || s.n < leastSeen.s.n) leastSeen = { key, s };
    }
    if (currentGoal === 'short' && keys.includes('len:short')) expected += AGENT_SHORT_BONUS;
    bonus = keys.length ? (AGENT_EXPLORE[mode] * bonus) / keys.length : AGENT_EXPLORE[mode];
    return { id, expected, bonus, total: expected + bonus + rng() * 0.01, best, leastSeen };
  }

  function candidates() {
    let pool = videos.filter((v) => !round.has(v.id));
    if (!pool.length) {
      round = new Set();
      pool = videos.slice();
    }
    if (currentGoal === 'unseen') {
      const unseen = pool.filter((v) => !seen.has(v.id));
      if (unseen.length) pool = unseen;
    }
    return pool;
  }

  function explain(c) {
    const lines = [];
    const known = Object.values(mem.stats).some((s) => s.n > 0);
    if (!known) {
      lines.push('아직 취향을 모르는 상태라 여러 유형을 시험하는 중이에요.');
    } else if (c.bonus > c.expected - 0.5 || !c.best || c.best.delta <= 0) {
      const { key, s } = c.leastSeen || {};
      lines.push(!key ? '여러 유형을 시험하는 중이에요.'
        : s.n ? `${labelOf(key)}은 아직 ${s.n}개만 봐서 시험 삼아 골랐어요.`
          : `${labelOf(key)}은 아직 본 적이 없어서 시험 삼아 골랐어요.`);
    } else {
      const { key, s } = c.best;
      lines.push(`${labelOf(key)}을 거의 끝까지 본 적이 많아요 (${s.n}개 중 ${s.good}개).`);
    }
    if (currentGoal === 'unseen') lines.push('목표: 안 본 영상 중에서 골랐어요.');
    if (currentGoal === 'short') lines.push('목표: 짧은 영상 위주로 골랐어요.');
    if (mode === 'explore') lines.push(`최근 ${AGENT_RECENT}개를 연달아 넘겨서 새로운 유형을 더 시도하는 중이에요.`);
    if (mode === 'focus') lines.push('최근 잘 맞고 있어서 취향에 집중하는 중이에요.');
    return lines;
  }

  function pick() {
    const pool = candidates();
    if (!pool.length) return null;
    let best = null;
    for (const v of pool) {
      const c = scoreOf(v.id);
      if (!best || c.total > best.total) best = c;
    }
    round.add(best.id);
    decisions.set(best.id, { reason: explain(best), mode, goal: currentGoal });
    return best.id;
  }

  return {
    pick,
    observe,
    rewatch,
    decisionFor: (id) => decisions.get(id) || null,
    setGoal(g) {
      if (AGENT_GOALS.includes(g)) currentGoal = g;
    },
    get goal() { return currentGoal; },
    get mode() { return mode; },
    // 최근 반응 평균 (전략을 정할 때 보는 값, 아직 5개가 안 되면 null)
    get recentAverage() {
      return recent.length >= AGENT_RECENT ? recent.slice(-AGENT_RECENT).reduce((a, b) => a + b, 0) / AGENT_RECENT : null;
    },
    get log() { return log; },
    memory: mem,
  };
}
