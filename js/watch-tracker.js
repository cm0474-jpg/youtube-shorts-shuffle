'use strict';

// 시청 반응 관찰 (ROADMAP #17)
// 지금 영상을 어디까지 봤는지, 좋아요/싫어요, 댓글을 열었는지를 모았다가 영상을 떠날 때 에이전트(agent.js)에 넘긴다.
// "어디까지 봤나"는 흐른 시간이 아니라 영상의 위치로 잰다 → 길게 눌러 2배속으로 봐도 좋다/싫다 신호가 되지 않는다.
// 이 정보는 기기 밖으로 보내지 않는다 (에이전트의 기억은 user-data.js 규칙대로 로그인 중에만 저장).

let watching = null; // { id, watched, duration, liked, disliked, comments }
const sessionStats = {}; // 재생 순서별 이번 세션 기록: { watched, skips } (세션 요약, 랜덤과 비교용)

function startWatch(id) {
  // 재생이 시작되기 전에 넘겨도 길이를 알도록 받아 둔 정보로 먼저 채운다
  const duration = statsCache.get(id)?.duration || 0;
  watching = { id, watched: 0, duration, liked: false, disliked: false, comments: false, failed: false };
}

// 재생할 수 없는 영상 (app.js 의 onPlayerError) — 사용자의 반응이 아니므로 관찰하지 않는다
function markFailed() {
  if (watching) watching.failed = true;
}

setInterval(() => {
  if (!watching || !player?.getCurrentTime) return;
  // 영상을 바꾼 직후에는 플레이어가 잠깐 이전 영상의 시간을 알려 주므로, 지금 영상인지 확인하고 잰다
  if (player.getVideoData?.()?.video_id !== watching.id) return;
  watching.watched = Math.max(watching.watched, player.getCurrentTime() || 0);
  watching.duration = player.getDuration() || watching.duration;
}, 250);

// 영상이 끝까지 재생됐을 때 (app.js 의 ENDED) — 마지막 순간은 위의 확인 주기 사이에 지나갈 수 있다
function markWatchedToEnd() {
  if (watching?.duration) watching.watched = watching.duration;
}

// account.js: 좋아요/싫어요를 누르거나 취소했을 때
function markRating(id, rating) {
  if (watching?.id !== id) return;
  watching.liked = rating === 'like';
  watching.disliked = rating === 'dislike';
}

// panels.js: 댓글 창을 열었을 때
function markComments() {
  if (watching) watching.comments = true;
}

// 영상을 떠날 때 (넘기기, 자동으로 다음 영상, 순서·목록 바꾸기). 에이전트 순서일 때만 에이전트가 배운다
function finishWatch() {
  const w = watching;
  watching = null;
  // 재생이 시작되기도 전에 넘긴 것도 "보고 싶지 않다"는 반응으로 센다 (0점, 건너뛰기)
  if (!w || w.failed) return;
  const stats = sessionStats[playOrder] || (sessionStats[playOrder] = { watched: 0, skips: 0 });
  stats.watched += 1;
  if (isSkip(w)) stats.skips += 1;
  if (agent && isAgentOrder(playOrder)) {
    agent.observe(w.id, w);
    saveAgentMemory();
  }
}
