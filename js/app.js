'use strict';

// ===== 설정 =====
const SWIPE_DISTANCE = 80;   // 이 거리(px) 이상 끌면 다음/이전 영상으로 넘어간다
const FLICK_SPEED = 0.5;     // 짧게 튕겨도 넘어가는 속도 (px/ms)
const TAP_MAX_MOVE = 10;     // 이보다 적게 움직이면 탭으로 본다
const TAP_MAX_TIME = 300;    // ms
const LONG_PRESS_MS = 500;   // 이만큼 가만히 누르고 있으면 2배속
const FAST_RATE = 2;
const SLIDE_MS = 250;        // style.css 의 --slide-duration 과 맞춘다

// ===== 상태 =====
let videoIds = [];       // 재생 대상 (시작 화면에서 불러온 채널/재생목록의 영상)
let playOrder = 'random'; // 'random' | 'trending' (급상승순) | 'agent-taste' | 'agent-unseen' | 'agent-short' (에이전트, ⋮ → 재생 순서)
let queue = [];          // 재생 순서 (랜덤·급상승순은 섞은 묶음을 이어 붙이고, 에이전트는 한 개씩 골라 붙인다)
let pos = 0;             // queue 에서 현재 재생 중인 위치
let player = null;       // 첫 목록을 불러온 뒤에 만든다
let ytReady = false;     // YouTube IFrame API 스크립트 로드 완료 여부
let muted = true;        // 모바일 자동재생은 음소거 상태에서만 허용된다
let animating = false;
let errorStreak = 0;     // 연속으로 재생에 실패한 횟수

// ===== DOM =====
const frame = document.getElementById('frame');
const touchLayer = document.getElementById('touchLayer');
const soundBtn = document.getElementById('soundBtn');
const soundIcon = document.getElementById('soundIcon');
const soundLabel = document.getElementById('soundLabel');
const progress = document.getElementById('progress');
const progressFill = document.getElementById('progressFill');
const progressThumb = document.getElementById('progressThumb');
const progressTime = document.getElementById('progressTime');
const shuffleBtn = document.getElementById('shuffleBtn');
const centerIcon = document.getElementById('centerIcon');
const ytShareHit = document.getElementById('ytShareHit');
const ytLogoHit = document.getElementById('ytLogoHit');

// ===== 재생 순서 =====
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 새로 섞은 묶음을 queue 뒤에 붙인다. 묶음 경계에서 같은 영상이 연달아 나오지 않게 한다.
// 급상승순: 하루 평균 조회수(조회수 ÷ 올린 뒤 지난 날짜)가 높은 순.
// 오늘 올린 영상이 지나치게 앞서지 않도록 지난 날짜는 최소 1일로 본다. 조회수를 숨긴 영상은 맨 뒤.
function trendingScore(id) {
  const views = statsCache.get(id)?.viewCount;
  const publishedAt = publishedAtCache.get(id);
  if (views == null || !publishedAt) return -1;
  const days = Math.max(1, (Date.now() - new Date(publishedAt).getTime()) / 86400000);
  return views / days;
}

function trendingOrder(ids) {
  return ids.slice().sort((a, b) => trendingScore(b) - trendingScore(a));
}

// ===== 시청 세션 에이전트 (agent.js) =====
// 에이전트의 기억(유형별 반응, 본 영상)은 다른 기록처럼 로그인 중에만 저장하고 로그아웃하면 지운다 (user-data.js)
let agent = null;
let agentVideoIds = null; // 에이전트를 만들 때의 목록 (목록이 바뀌면 새로 만든다)
let agentMemory = loadAgentMemory();

function isAgentOrder(order) {
  return order.startsWith('agent-');
}

function loadAgentMemory() {
  return userDataGet('agent', { stats: {}, seen: [] });
}

function saveAgentMemory() {
  userDataSet('agent', agentMemory);
}

function ensureAgent() {
  const goal = playOrder.slice('agent-'.length);
  if (agent && agentVideoIds === videoIds) {
    agent.setGoal(goal);
    return agent;
  }
  const videos = videoIds.map((id) => {
    const stats = statsCache.get(id);
    const channel = videoChannelCache.get(id);
    return {
      id,
      channelId: channel?.id,
      channelTitle: channel?.title,
      duration: stats?.duration,
      publishedAt: publishedAtCache.get(id),
      viewCount: stats?.viewCount,
    };
  });
  agent = createAgent({ videos, memory: agentMemory, goal });
  agentVideoIds = videoIds;
  return agent;
}

// 로그아웃하면 user-data.js 가 저장소를 지우므로, 메모리에 들고 있던 기억도 버린다
onAuthChange((user) => {
  if (user) return;
  agentMemory = loadAgentMemory();
  agent = null;
});

function extendQueue() {
  if (isAgentOrder(playOrder)) {
    const id = ensureAgent().pick();
    if (id) {
      queue.push(id);
      return;
    }
  }
  // 랜덤은 매번 새로 섞고, 급상승순은 끝까지 보면 다시 1위부터 이어 붙인다
  const batch = playOrder === 'trending' ? trendingOrder(videoIds) : shuffle(videoIds);
  if (batch.length > 1 && batch[0] === queue[queue.length - 1]) {
    [batch[0], batch[1]] = [batch[1], batch[0]];
  }
  queue = queue.concat(batch);
}

function resetQueue() {
  queue = [];
  pos = 0;
  extendQueue();
}

// 재생 대상을 새 목록으로 바꾸고 섞어서 처음부터 재생한다
function setVideos(ids) {
  finishWatch();
  videoIds = ids.slice();
  errorStreak = 0;
  resetQueue();
  if (player) loadCurrent();
  else createPlayer();
  progress.hidden = false;
}

// ===== YouTube 플레이어 =====
window.onYouTubeIframeAPIReady = function () {
  ytReady = true;
  // API 스크립트보다 목록을 먼저 불러온 경우 여기서 플레이어를 만든다
  if (videoIds.length && !player) createPlayer();
};

function createPlayer() {
  if (!ytReady) return;
  startWatch(queue[pos]);
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    videoId: queue[pos],
    playerVars: {
      autoplay: 1,
      mute: 1,
      playsinline: 1,   // iOS 에서 전체화면으로 튀지 않고 페이지 안에서 재생
      controls: 0,
      disablekb: 1,
      fs: 0,
      rel: 0,
      iv_load_policy: 3,
    },
    events: {
      onReady: onPlayerReady,
      onStateChange: onPlayerStateChange,
      onError: onPlayerError,
    },
  });
}

function onPlayerReady() {
  player.mute();
  player.playVideo();
  updateSoundBtn();
  updateVideoInfo(queue[pos]);
}

function onPlayerStateChange(e) {
  updateTouchLayer(e.data);
  if (e.data === YT.PlayerState.PLAYING) {
    errorStreak = 0;
    applyCaptionPreference(queue[pos]);
    // 누르고 있는 동안 영상이 끝나 다음 영상으로 넘어가도 2배속을 이어 간다
    if (fastForward) player.setPlaybackRate(FAST_RATE);
  } else if (e.data === YT.PlayerState.BUFFERING) {
    reapplyCaptionsOnNextPlay(); // 시간 이동 뒤 플레이어가 자막을 다시 켜는 것을 막는다 (menu.js)
  } else if (e.data === YT.PlayerState.ENDED) {
    // 댓글 창이나 시작 화면을 보는 중에는 다음 영상으로 넘기지 않고 처음부터 반복한다
    markWatchedToEnd();
    if (isOverlayOpen()) {
      player.seekTo(0);
      player.playVideo();
    } else {
      go(1);
    }
  }
}

function onPlayerError() {
  markFailed();
  errorStreak++;
  if (errorStreak >= videoIds.length) {
    // 목록 전체가 재생되지 않으면 시작 화면으로 돌아가서 다른 링크를 넣게 한다
    showStartScreen('이 목록에는 재생할 수 있는 영상이 없어요');
    return;
  }
  // 재생할 수 없는 영상(퍼가기 금지 등)은 조용히 건너뛴다.
  // 넘기는 애니메이션 중에 에러가 나면 go()가 무시되므로 애니메이션이 끝난 뒤 넘긴다
  setTimeout(() => go(1), animating ? SLIDE_MS * 2 : 0);
}

function loadCurrent() {
  setProgress(0);
  startWatch(queue[pos]);
  player.loadVideoById(queue[pos]);
  if (muted) player.mute();
  else player.unMute();
  updateVideoInfo(queue[pos]);
}

// ===== 이동 =====
// dir: 1 = 다음 영상, -1 = 이전 영상
function go(dir) {
  if (!player || animating) return;
  if (dir < 0 && pos === 0) {
    snapBack(); // 첫 영상에서 아래로 밀면 제자리로 튕겨 돌아온다
    return;
  }
  finishWatch(); // 떠나는 영상의 반응을 에이전트에 넘기고 나서 다음 영상을 고른다
  pos += dir;
  if (pos >= queue.length) extendQueue();
  // 이전 영상으로 돌아가 다시 보는 것도 관찰한다
  if (dir < 0 && agent && isAgentOrder(playOrder)) {
    agent.rewatch(queue[pos]);
    saveAgentMemory();
  }
  // 터치 이벤트 안에서 바로 불러와야 모바일 브라우저가 재생을 허용한다
  loadCurrent();
  slide(dir);
}

// 현재 화면을 밀어내고 반대편에서 새 화면이 들어오는 애니메이션
function slide(dir) {
  animating = true;
  frame.classList.remove('no-transition');
  frame.style.transform = `translateY(${-dir * 100}%)`;
  setTimeout(() => {
    frame.classList.add('no-transition');
    frame.style.transform = `translateY(${dir * 100}%)`;
    void frame.offsetHeight; // 위치를 먼저 반영시킨 뒤 다시 애니메이션을 켠다
    frame.classList.remove('no-transition');
    frame.style.transform = 'translateY(0)';
    setTimeout(() => { animating = false; }, SLIDE_MS);
  }, SLIDE_MS);
}

function snapBack() {
  frame.classList.remove('no-transition');
  frame.style.transform = 'translateY(0)';
}

function togglePlay() {
  if (!player) return;
  if (player.getPlayerState() === YT.PlayerState.PLAYING) {
    player.pauseVideo();
    flashIcon('❚❚');
  } else {
    player.playVideo();
    flashIcon('▶');
  }
}

// ===== 소리 =====
function toggleSound() {
  if (!player) return;
  muted = !muted;
  if (muted) player.mute();
  else player.unMute();
  updateSoundBtn();
}

function updateSoundBtn() {
  setIcon(soundIcon, muted ? 'volumeOff' : 'volumeOn');
  soundLabel.textContent = muted ? '음소거' : '소리';
  soundBtn.setAttribute('aria-label', muted ? '소리 켜기' : '소리 끄기');
}

// ===== 재생 진행 바 =====
// 숏츠 앱처럼 화면 맨 아래의 얇은 바. 누르거나 끌면 굵어지면서 그 시간으로 옮기고, 끄는 동안 시간을 크게 보여준다.
let scrubbing = false;
let playingBeforeScrub = false;

function setProgress(ratio) {
  const percent = `${Math.min(Math.max(ratio, 0), 1) * 100}%`;
  progressFill.style.width = percent;
  progressThumb.style.left = percent;
  progress.setAttribute('aria-valuenow', Math.round(ratio * 100));
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

setInterval(() => {
  if (!player?.getDuration || scrubbing) return;
  const duration = player.getDuration();
  if (duration) setProgress(player.getCurrentTime() / duration);
}, 200);

// commit: 손을 뗄 때만 실제로 그 위치부터 다시 받아온다 (끄는 중에는 화면만 미리 보여준다)
function seekFromPointer(e, commit) {
  const duration = player?.getDuration?.();
  if (!duration) return;
  const rect = progress.getBoundingClientRect();
  const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
  setProgress(ratio);
  progressTime.textContent = `${formatTime(ratio * duration)} / ${formatTime(duration)}`;
  player.seekTo(ratio * duration, commit);
}

progress.addEventListener('pointerdown', (e) => {
  if (!player) return;
  scrubbing = true;
  const state = player.getPlayerState();
  playingBeforeScrub = state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING;
  progress.classList.add('scrubbing');
  progressTime.hidden = false;
  progress.setPointerCapture(e.pointerId);
  seekFromPointer(e, false);
});

progress.addEventListener('pointermove', (e) => {
  if (scrubbing) seekFromPointer(e, false);
});

function endScrub(e) {
  if (!scrubbing) return;
  if (e.type === 'pointerup') seekFromPointer(e, true);
  // 끄는 동안 위치를 옮기다 보면 플레이어가 멈춘 상태로 남을 때가 있어서, 재생 중이었다면 다시 재생한다
  if (playingBeforeScrub) player.playVideo();
  scrubbing = false;
  progress.classList.remove('scrubbing');
  progressTime.hidden = true;
}

progress.addEventListener('pointerup', endScrub);
progress.addEventListener('pointercancel', endScrub);

// ===== 멈춘 화면의 유튜브 버튼 자리 =====
// 영상이 멈추면 유튜브가 영상 위에 자체 버튼(왼쪽 아래 공유, 오른쪽 아래 Shorts 로고)을 띄운다.
// 그 버튼들은 플레이어(iframe) 안에 있어서 동작을 바꿀 수 없으므로, 멈춰 있는 동안에는
// 같은 자리에 투명한 버튼을 올려서 우리 기능(링크 복사, 유튜브 앱으로 열기)을 연결한다 (menu.js).
function updateTouchLayer(state) {
  const paused = state === YT.PlayerState.PAUSED || state === YT.PlayerState.CUED;
  ytShareHit.hidden = !paused;
  ytLogoHit.hidden = !paused;
}

// ===== 길게 눌러 2배속 =====
// 유튜브 숏츠처럼 화면을 길게 누르는 동안만 2배속으로 재생하고, 떼면 원래 속도로 돌아온다.
// 멈춘 영상이면 누르는 동안 2배속으로 재생하고, 떼면 다시 멈춘다.
let pressTimer = null;
let fastForward = false;
let pausedBeforeFast = false;

function startFastForward() {
  pressTimer = null;
  if (!player?.getAvailablePlaybackRates?.().includes(FAST_RATE)) return; // 2배속을 막아 둔 영상
  fastForward = true;
  snapBack();
  const state = player.getPlayerState();
  pausedBeforeFast = state === YT.PlayerState.PAUSED || state === YT.PlayerState.CUED;
  player.setPlaybackRate(FAST_RATE);
  if (pausedBeforeFast) player.playVideo();
}

function stopFastForward() {
  fastForward = false;
  player.setPlaybackRate(1);
  if (pausedBeforeFast) player.pauseVideo();
}

function cancelLongPress() {
  clearTimeout(pressTimer);
  pressTimer = null;
}

// ===== 터치 / 마우스 스와이프 =====
let dragging = false;
let startY = 0;
let startTime = 0;
let deltaY = 0;

touchLayer.addEventListener('pointerdown', (e) => {
  if (animating) return;
  dragging = true;
  startY = e.clientY;
  startTime = performance.now();
  deltaY = 0;
  frame.classList.add('no-transition');
  touchLayer.setPointerCapture(e.pointerId);
  cancelLongPress();
  if (e.button === 0) pressTimer = setTimeout(startFastForward, LONG_PRESS_MS); // 마우스 오른쪽 버튼은 제외
});

touchLayer.addEventListener('pointermove', (e) => {
  if (!dragging || fastForward) return; // 2배속 중에는 손가락을 움직여도 넘기지 않는다
  deltaY = e.clientY - startY;
  if (Math.abs(deltaY) >= TAP_MAX_MOVE) cancelLongPress(); // 끌기 시작하면 스와이프로 본다
  frame.style.transform = `translateY(${deltaY}px)`;
});

touchLayer.addEventListener('pointerup', () => {
  if (!dragging) return;
  dragging = false;
  frame.classList.remove('no-transition');
  cancelLongPress();
  if (fastForward) {
    stopFastForward();
    return;
  }

  const distance = Math.abs(deltaY);
  const elapsed = performance.now() - startTime;

  if (distance < TAP_MAX_MOVE && elapsed < TAP_MAX_TIME) {
    snapBack();
    togglePlay();
    return;
  }

  const isFlick = distance > 30 && distance / elapsed > FLICK_SPEED;
  if (distance > SWIPE_DISTANCE || isFlick) {
    go(deltaY < 0 ? 1 : -1); // 위로 밀면 다음, 아래로 밀면 이전
  } else {
    snapBack();
  }
});

touchLayer.addEventListener('pointercancel', () => {
  dragging = false;
  cancelLongPress();
  if (fastForward) stopFastForward();
  snapBack();
});

// 길게 누를 때 휴대폰/브라우저의 메뉴가 뜨지 않게 한다
touchLayer.addEventListener('contextmenu', (e) => e.preventDefault());

// ===== PC 테스트용: 키보드 / 마우스 휠 =====
document.addEventListener('keydown', (e) => {
  // 입력창에 타이핑 중이거나 댓글 창/시작 화면이 열려 있으면 영상 조작을 하지 않는다
  if (e.target.matches('input, textarea') || isOverlayOpen()) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') go(1);
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') go(-1);
  else if (e.key === ' ') onSpaceDown(e);
  else if (e.key === 'm' || e.key === 'M') toggleSound();
});

// 스페이스바도 화면 누르기와 같다: 짧게 누르면 재생/일시정지, 길게 누르고 있으면 2배속.
// 짧은지 긴지는 떼어 봐야 알 수 있으므로 재생/일시정지는 뗄 때 한다.
let spaceDown = false;

function onSpaceDown(e) {
  e.preventDefault();
  if (e.repeat || !player) return; // 누르고 있는 동안 브라우저가 반복해서 보내는 입력은 무시
  spaceDown = true;
  cancelLongPress();
  pressTimer = setTimeout(startFastForward, LONG_PRESS_MS);
}

function endSpace(toggle) {
  if (!spaceDown) return;
  spaceDown = false;
  cancelLongPress();
  if (fastForward) stopFastForward();
  else if (toggle) togglePlay();
}

document.addEventListener('keyup', (e) => {
  if (e.key === ' ') endSpace(true);
});
// 누른 채로 다른 창으로 넘어가면 keyup 이 오지 않으므로 그때 원래대로 돌린다
window.addEventListener('blur', () => endSpace(false));

let lastWheel = 0;
touchLayer.addEventListener('wheel', (e) => {
  e.preventDefault();
  const now = performance.now();
  if (Math.abs(e.deltaY) < 30 || now - lastWheel < 600) return;
  lastWheel = now;
  go(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

// ===== 버튼 =====
soundBtn.addEventListener('click', toggleSound);

// ⋮ → 재생 순서에서 고른다 (menu.js). 순위 계산에 조회수가 필요하므로 아직 못 받은 영상이 있으면 받고 나서 정렬한다
// 에이전트도 영상 길이·조회수로 유형을 나누므로 먼저 받는다 (이미 받은 영상은 다시 받지 않는다)
async function setPlayOrder(order) {
  finishWatch(); // 순서를 바꾸기 전 영상의 반응은 그 전 순서의 기록으로 남긴다
  playOrder = order;
  if (order === 'trending' || isAgentOrder(order)) await fetchStats(videoIds).catch(() => {});
  if (!player) return;
  resetQueue();
  loadCurrent();
  slide(1);
}

shuffleBtn.addEventListener('click', () => {
  if (!player || animating) return;
  finishWatch();
  playOrder = 'random'; // 셔플을 누르면 급상승순·에이전트에서도 다시 랜덤으로 돌아온다
  resetQueue();
  loadCurrent();
  slide(1);
});

// ===== 재생/일시정지 아이콘 =====
function flashIcon(symbol) {
  centerIcon.textContent = symbol;
  centerIcon.classList.remove('show');
  void centerIcon.offsetWidth; // 애니메이션을 처음부터 다시 재생
  centerIcon.classList.add('show');
}

// ===== PWA: 서비스 워커 등록 (홈 화면에 추가, 빠른 실행) =====
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
