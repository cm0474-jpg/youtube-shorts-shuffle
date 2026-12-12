'use strict';

// 오른쪽 위 ⋮ 메뉴: 설명, 재생 순서, 왜 이 영상?, 자막, 화질 (유튜브 숏츠 앱의 더보기 메뉴에 에이전트 항목을 더한 구성)
// 멈춘 화면의 공유 버튼(링크 복사)과 Shorts 로고(유튜브 앱으로 열기)

// ===== DOM =====
const moreBtn = document.getElementById('moreBtn');
const menuSheet = document.getElementById('menuSheet');
const menuDesc = document.getElementById('menuDesc');
const menuCaptions = document.getElementById('menuCaptions');
const menuCaptionsValue = document.getElementById('menuCaptionsValue');
const menuQuality = document.getElementById('menuQuality');
const menuQualityValue = document.getElementById('menuQualityValue');

const descSheet = document.getElementById('descSheet');
const descStatus = document.getElementById('descStatus');
const descContent = document.getElementById('descContent');

const captionSheet = document.getElementById('captionSheet');
const captionList = document.getElementById('captionList');
const captionStatus = document.getElementById('captionStatus');

const qualitySheet = document.getElementById('qualitySheet');
const qualityCurrent = document.getElementById('qualityCurrent');

// 설명은 YouTube Data API 로 가져오므로 키가 없으면 메뉴에서 뺀다
menuDesc.closest('li').hidden = !hasApiKey;

moreBtn.addEventListener('click', () => {
  menuCaptionsValue.textContent = captionLabel || '사용 안함';
  menuQualityValue.textContent = currentQualityLabel();
  openSheet(menuSheet);
});

menuDesc.addEventListener('click', openDescription);
menuCaptions.addEventListener('click', openCaptions);
menuQuality.addEventListener('click', () => {
  qualityCurrent.textContent = currentQualityLabel();
  openSheet(qualitySheet);
});

// ===== 설명 =====
async function openDescription() {
  openSheet(descSheet);
  const videoId = currentVideoId;
  descContent.hidden = true;
  setStatus(descStatus, '불러오는 중...');
  try {
    const d = await fetchVideoDetails(videoId);
    if (videoId !== currentVideoId) return;
    document.getElementById('descTitle').textContent = d.title;
    document.getElementById('descChannel').textContent = d.channelTitle;
    document.getElementById('descLikes').textContent = d.likeCount != null ? formatCount(d.likeCount) : '-';
    document.getElementById('descViews').textContent = d.viewCount != null ? formatCount(d.viewCount) : '-';
    const date = new Date(d.publishedAt);
    document.getElementById('descDate').textContent = `${date.getMonth() + 1}월 ${date.getDate()}일`;
    document.getElementById('descYear').textContent = `${date.getFullYear()}년`;
    document.getElementById('descText').textContent = d.description;
    const avatar = document.getElementById('descAvatar');
    avatar.removeAttribute('src');
    fetchChannelAvatar(d.channelId).then((url) => { if (url) avatar.src = url; }).catch(() => {});
    descSheet.querySelector('.sheet-body').scrollTop = 0;
    descContent.hidden = false;
    setStatus(descStatus, '');
  } catch (err) {
    if (videoId === currentVideoId) setStatus(descStatus, apiErrorMessage(err));
  }
}

// ===== 자막 =====
// 유튜브 플레이어의 captions 모듈로 켜고 끈다 (공식 문서에는 없지만 IFrame 플레이어가 제공하는 기능)
// - 켜기: loadModule('captions') 후 setOption('captions', 'track', { languageCode })
// - 끄기: unloadModule('captions')
// 고른 언어는 다음 영상에도 그대로 적용한다 (그 언어 자막이 없는 영상에서는 끈다)
let captionLang = null;   // null = 사용 안함
let captionLabel = null;  // 메뉴에 보여줄 이름 (예: 한국어)
let captionAppliedFor = null;

// 자막 설정도 user-data.js 를 거친다 (로그인한 동안만 저장, 로그아웃하면 삭제되고 자막은 꺼진다)
function loadCaptionPreference() {
  const saved = userDataGet('captions', null);
  captionLang = saved?.lang || null;
  captionLabel = saved?.label || null;
}
loadCaptionPreference();

onAuthChange((user) => {
  if (user) return;
  loadCaptionPreference();
  if (player) reapplyCaptionsNow();
});

function reapplyCaptionsNow() {
  captionAppliedFor = null;
  applyCaptionPreference(currentVideoId);
}

function saveCaptionPreference() {
  userDataSet('captions', captionLang ? { lang: captionLang, label: captionLabel } : null);
}

// 시간을 옮기면(진행 바, 반복 재생) 플레이어가 버퍼링하면서 자기 기본 설정대로 자막을 다시 켠다.
// 옮기자마자 끄면 플레이어가 다시 켜 버리므로, app.js 가 버퍼링 때 이 함수를 불러 두고
// 버퍼링이 끝나 다시 재생될 때 applyCaptionPreference 가 설정을 다시 적용하게 한다.
function reapplyCaptionsOnNextPlay() {
  captionAppliedFor = null;
}

// app.js 에서 영상이 재생되기 시작할 때마다 호출한다
function applyCaptionPreference(videoId) {
  if (captionAppliedFor === videoId) return; // 일시정지 후 다시 재생할 때는 건너뛴다
  captionAppliedFor = videoId;
  if (!captionLang) {
    player.unloadModule('captions');
    return;
  }
  player.loadModule('captions');
  player.setOption('captions', 'track', { languageCode: captionLang });
  // 고른 언어의 자막이 없는 영상이면 플레이어가 다른 언어를 띄우므로 끈다
  setTimeout(() => {
    if (currentVideoId !== videoId) return;
    const tracks = player.getOption('captions', 'tracklist') || [];
    if (!tracks.some((t) => t.languageCode === captionLang)) player.unloadModule('captions');
  }, 1500);
}

// 자막 목록은 captions 모듈이 켜져 있어야 읽을 수 있다.
// 잠깐 켜서 목록만 읽은 뒤 원래 설정대로 되돌린다 (그동안 자막은 이 창에 가려져 보이지 않는다)
function readCaptionTracks() {
  return new Promise((resolve) => {
    player.loadModule('captions');
    setTimeout(() => {
      const tracks = player.getOption('captions', 'tracklist') || [];
      captionAppliedFor = null;
      applyCaptionPreference(currentVideoId);
      resolve(tracks);
    }, 1200);
  });
}

async function openCaptions() {
  openSheet(captionSheet);
  captionList.replaceChildren();
  setStatus(captionStatus, '불러오는 중...');
  const videoId = currentVideoId;
  const tracks = await readCaptionTracks();
  if (videoId !== currentVideoId) return;

  captionList.append(captionOption('사용 안함', null));
  tracks.forEach((t) => captionList.append(captionOption(t.displayName || t.languageName, t.languageCode)));
  setStatus(captionStatus, tracks.length ? '' : '이 영상에는 자막이 없어요');
}

function captionOption(label, lang) {
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'option-item' + (lang === captionLang ? ' selected' : '');
  btn.textContent = label;
  btn.addEventListener('click', () => {
    captionLang = lang;
    captionLabel = lang ? label : null;
    saveCaptionPreference();
    captionAppliedFor = null;
    applyCaptionPreference(currentVideoId);
    closeSheet();
  });
  li.append(btn);
  return li;
}

// ===== 화질 =====
// 유튜브가 외부 플레이어의 화질 변경(setPlaybackQuality)을 막아 두어서 현재 화질만 보여준다
const QUALITY_LABELS = {
  tiny: '144p', small: '240p', medium: '360p', large: '480p',
  hd720: '720p', hd1080: '1080p', hd1440: '1440p', hd2160: '2160p (4K)', highres: '4K 이상',
};

function currentQualityLabel() {
  const q = player?.getPlaybackQuality?.();
  return QUALITY_LABELS[q] ? `자동 (${QUALITY_LABELS[q]})` : '자동';
}

// ===== 공유 (링크 복사) =====
const shareSheet = document.getElementById('shareSheet');
const shareLink = document.getElementById('shareLink');
const shareCopy = document.getElementById('shareCopy');

function shortsUrl(videoId) {
  return `https://youtube.com/shorts/${videoId}`;
}

// 오른쪽 버튼 줄의 공유 버튼 (예전에는 멈춘 화면의 유튜브 공유 버튼 자리에 투명 버튼을 겹쳐 두었다 → #23)
document.getElementById('shareBtn').addEventListener('click', () => {
  shareLink.textContent = shortsUrl(currentVideoId);
  shareCopy.textContent = '링크 복사';
  openSheet(shareSheet);
});

shareCopy.addEventListener('click', async () => {
  const url = shareLink.textContent;
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    // 클립보드 API 를 못 쓰는 브라우저는 예전 방식으로 복사한다
    const input = document.createElement('textarea');
    input.value = url;
    document.body.append(input);
    input.select();
    document.execCommand('copy');
    input.remove();
  }
  shareCopy.textContent = '✓ 복사됨';
  setTimeout(closeSheet, 700);
});

// ===== ⋮ → 유튜브에서 보기 =====
// (예전에는 멈춘 화면의 Shorts 로고 자리에 투명 버튼을 겹쳐 두었다. 유튜브 플레이어 화면이 바뀌어도 동작하도록 메뉴로 옮김 → #23)
// 안드로이드: intent 주소로 유튜브 앱을 직접 연다 (앱이 없으면 웹으로)
// 아이폰: youtube:// 주소로 앱을 연다
// PC: 새 탭에서 유튜브 웹으로 연다
document.getElementById('menuOpenYt').addEventListener('click', () => {
  closeSheet();
  const url = shortsUrl(currentVideoId);
  const path = url.replace('https://', '');
  player.pauseVideo();
  if (/Android/i.test(navigator.userAgent)) {
    location.href = `intent://${path}#Intent;scheme=https;package=com.google.android.youtube;`
      + `S.browser_fallback_url=${encodeURIComponent(url)};end`;
  } else if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    location.href = `youtube://${path}`;
  } else {
    window.open(url, '_blank', 'noopener');
  }
});

// ===== 재생 순서 (랜덤 / 급상승순 / 에이전트 목표 3가지) =====
const ORDER_LABELS = {
  random: '랜덤',
  trending: '급상승순',
  'agent-taste': '취향 맞추기',
  'agent-unseen': '안 본 영상 먼저',
  'agent-short': '짧은 영상 위주',
};
const ORDER_HINTS = { trending: '급상승순 · 하루 평균 조회수가 높은 순서로 재생해요' };
const orderSheet = document.getElementById('orderSheet');
const menuOrderValue = document.getElementById('menuOrderValue');
const modeHint = document.getElementById('modeHint');
let modeHintTimer = null;

document.getElementById('menuOrder').addEventListener('click', () => {
  orderSheet.querySelectorAll('.option-item').forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.order === playOrder);
  });
  openSheet(orderSheet);
});

orderSheet.querySelectorAll('.option-item').forEach((btn) => btn.addEventListener('click', () => {
  closeSheet();
  if (btn.dataset.order === playOrder) return;
  showModeHint(ORDER_HINTS[btn.dataset.order]);
  setPlayOrder(btn.dataset.order);
}));

// ⋮ 메뉴를 열 때 지금 순서를 보여준다 (셔플 버튼으로 랜덤으로 돌아온 경우 포함)
moreBtn.addEventListener('click', () => {
  menuOrderValue.textContent = ORDER_LABELS[playOrder];
});

function showModeHint(text) {
  clearTimeout(modeHintTimer);
  modeHint.classList.remove('show');
  if (!text) return;
  modeHint.textContent = text;
  void modeHint.offsetWidth; // 애니메이션을 처음부터 다시 재생
  modeHint.classList.add('show');
  modeHintTimer = setTimeout(() => modeHint.classList.remove('show'), 2600);
}


// ===== 왜 이 영상? (에이전트가 고른 이유, 이번 세션 요약) =====
const MODE_LABELS = { explore: '새로운 시도', normal: '기본', focus: '취향 집중' };
const whySheet = document.getElementById('whySheet');

document.getElementById('menuWhy').addEventListener('click', () => {
  renderWhy();
  openSheet(whySheet);
});

function reasonLines(id) {
  if (isAgentOrder(playOrder)) {
    return agent?.decisionFor(id)?.reason || ['이 영상은 에이전트가 고르기 전에 나온 영상이에요.'];
  }
  if (playOrder === 'trending') {
    const rank = trendingOrder(videoIds).indexOf(id) + 1;
    const score = trendingScore(id);
    return [`급상승순 ${rank}위예요${score > 0 ? ` (하루 평균 조회수 약 ${formatCount(Math.round(score))}회)` : ''}.`];
  }
  return ['랜덤으로 골랐어요.', '에이전트가 고르게 하려면 ⋮ → 재생 순서에서 취향 맞추기, 안 본 영상 먼저, 짧은 영상 위주 중 하나를 고르세요.'];
}

function renderWhy() {
  const id = queue[pos];
  document.getElementById('whyOrder').textContent = `재생 순서: ${ORDER_LABELS[playOrder]}`;
  const list = document.getElementById('whyReasons');
  list.replaceChildren(...reasonLines(id).map((line) => Object.assign(document.createElement('li'), { textContent: line })));

  const now = sessionStats[playOrder] || { watched: 0, skips: 0 };
  document.getElementById('whyWatched').textContent = `${now.watched}개`;
  document.getElementById('whySkipRate').textContent = now.watched ? `${Math.round((now.skips / now.watched) * 100)}%` : '-';
  const usingAgent = isAgentOrder(playOrder) && agent;
  document.getElementById('whyMode').textContent = usingAgent ? MODE_LABELS[agent.mode] : '-';

  // 재생 순서별 비교 (랜덤과 에이전트를 같은 세션에서 비교해 볼 수 있다)
  const compare = Object.entries(sessionStats)
    .filter(([, s]) => s.watched)
    .map(([order, s]) => `${ORDER_LABELS[order]}: ${s.watched}개 중 ${s.skips}개 건너뜀 (${Math.round((s.skips / s.watched) * 100)}%)`);
  if (usingAgent && agent.recentAverage != null) {
    compare.push(`최근 5개 반응 평균 ${agent.recentAverage.toFixed(2)} (0.3 미만이면 새로운 시도, 0.7 초과면 취향 집중)`);
  }
  document.getElementById('whyCompare').replaceChildren(
    ...compare.map((line) => Object.assign(document.createElement('li'), { textContent: line })),
  );
}
