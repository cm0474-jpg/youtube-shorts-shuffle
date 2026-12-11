"""개인정보 점검 (ROADMAP #22, 수락 기준 4)

시청 기록(에이전트의 기억: 유형별 반응, 본 영상)이
  1. 앱이 보내는 요청에 실려 유튜브·구글 밖으로 나가지 않는지
  2. 로그인하지 않은 손님은 기기에 저장되지 않는지 (새로고침하면 사라짐)
  3. 로그인하면 저장되고, 로그아웃하면 저장소와 메모리에서 모두 지워지는지
를 실제 앱을 브라우저로 자동 조작해서 확인한다. 로그인은 진짜 구글 계정 대신 가짜 로그인 정보를 넣어 흉내 낸다.

실행 방법:
  1. js/config.js 에 API 키를 넣고 (js/config.example.js 참고) 저장소 폴더에서 python3 -m http.server 8000
  2. pip install playwright && playwright install chromium
  3. python3 tests/privacy_check.py
결과는 항목마다 PASS / FAIL 로 화면에 나온다.
"""
import json
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:8000/'
SOURCE = '@jongho_food'
AGENT_KEY = 'shorts-shuffle:user:agent'
# 앱(우리 페이지)이 요청을 보내도 되는 곳: 우리 사이트, 유튜브(플레이어·Data API), 구글(로그인·검색어 추천), 이미지 서버
ALLOWED = ('localhost', 'youtube.com', 'googleapis.com', 'google.com', 'gstatic.com', 'ytimg.com', 'ggpht.com', 'googleusercontent.com')
FAKE_AUTH = {'token': 'fake-token', 'expiresAt': 0, 'me': {'hasChannel': True, 'title': '테스트', 'handle': '@test', 'avatar': ''}}

results = []


def check(name, ok, detail=''):
    results.append(ok)
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail != '' else ''), flush=True)


def allowed(url):
    host = urlparse(url).hostname or ''
    return any(host == a or host.endswith('.' + a) for a in ALLOWED)


def start_agent_session(page, videos=8):
    """채널을 불러와 취향 맞추기로 바꾸고, 넘기기와 조금 보기를 섞어 영상 여러 개를 본다"""
    page.fill('#sourceInput', SOURCE)
    page.click('#sourceSubmit')
    page.wait_for_function("() => player && player.getPlayerState && player.getPlayerState() === 1", timeout=30000)
    page.evaluate("() => setPlayOrder('agent-taste')")
    page.wait_for_function("() => agent && player.getPlayerState() === 1", timeout=30000)
    for i in range(videos):
        page.wait_for_timeout(4000 if i % 3 == 0 else 1200)
        page.evaluate("() => go(1)")
    page.wait_for_timeout(1500)
    page.evaluate("() => { document.getElementById('moreBtn').click(); document.getElementById('menuWhy').click(); }")
    page.wait_for_timeout(500)


def observed(page):
    return page.evaluate("() => agent ? agent.log.filter((l) => l.type === 'observe').length : 0")


def memory_size(page):
    return page.evaluate("() => ({ seen: agentMemory.seen.length, types: Object.keys(agentMemory.stats).length })")


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== 1, 2. 손님: 전송과 저장 =====
    ctx = browser.new_context(viewport={'width': 412, 'height': 915}, is_mobile=True, has_touch=True, locale='ko-KR')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    requests = []
    page.on('request', lambda r: requests.append(r) if r.frame == page.main_frame else None)
    page.goto(BASE)
    start_agent_session(page)
    memory = page.evaluate("() => JSON.stringify(agentMemory)")
    check('에이전트가 시청 반응을 관찰함', observed(page) >= 8, f'{observed(page)}개')

    outside = sorted({urlparse(r.url).hostname for r in requests if not allowed(r.url)})
    check('앱의 요청은 우리 사이트·유튜브·구글로만 감', not outside, outside or f'요청 {len(requests)}개')
    writes = [f'{r.method} {r.url[:80]}' for r in requests if r.method not in ('GET', 'HEAD', 'OPTIONS')]
    check('로그인 전에는 데이터를 보내는 요청(POST 등)이 없음', not writes, writes[:3])
    # 기억에 들어 있는 유형 이름(예: len:short)이나 기억 전체가 어떤 요청에도 실리지 않아야 한다
    types = page.evaluate("() => Object.keys(agentMemory.stats)")
    leaked = [r.url[:80] for r in requests
              if any(t in (r.url + (r.post_data or '')) for t in types) or memory in (r.post_data or '')]
    check('시청 기록(유형별 반응)이 어떤 요청에도 실리지 않음', not leaked, leaked[:3] or f'유형 {len(types)}개 검사')

    stored = page.evaluate(f"() => localStorage.getItem('{AGENT_KEY}')")
    check('손님은 기기 저장소에 시청 기록을 저장하지 않음', stored is None)
    page.reload()
    page.wait_for_timeout(1500)
    m = memory_size(page)
    check('손님은 새로고침하면 시청 기록이 사라짐', m['seen'] == 0 and m['types'] == 0, m)
    check('스크립트 오류 없음 (손님)', not errors, errors[:2])
    ctx.close()

    # ===== 3. 로그인: 저장, 새로고침 유지, 로그아웃 삭제 =====
    ctx = browser.new_context(viewport={'width': 412, 'height': 915}, is_mobile=True, has_touch=True, locale='ko-KR')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(BASE)
    page.evaluate(f"() => localStorage.setItem('shorts-shuffle:auth', '{json.dumps(FAKE_AUTH)}')")
    page.reload()
    page.wait_for_timeout(1000)
    check('가짜 로그인 상태', page.evaluate("() => isLoggedIn()"))
    start_agent_session(page)
    saved = page.evaluate(f"() => JSON.parse(localStorage.getItem('{AGENT_KEY}') || 'null')")
    check('로그인 중에는 기기에 시청 기록을 저장함', bool(saved and saved['seen']), saved and f"본 영상 {len(saved['seen'])}개")
    page.reload()
    page.wait_for_timeout(1500)
    m = memory_size(page)
    check('로그인 중에는 새로고침해도 기록이 남음', m['seen'] > 0, m)

    page.evaluate("() => logout()")
    page.wait_for_timeout(500)
    left = page.evaluate("() => Object.keys(localStorage).filter((k) => k.startsWith('shorts-shuffle:user:') || k === 'shorts-shuffle:auth')")
    check('로그아웃하면 저장소에서 시청 기록과 로그인 정보가 지워짐', not left, left)
    m = memory_size(page)
    check('로그아웃하면 메모리의 기록도 비워짐', m['seen'] == 0 and m['types'] == 0 and page.evaluate("() => agent === null"), m)
    page.reload()
    page.wait_for_timeout(1500)
    m = memory_size(page)
    check('로그아웃 뒤 새로고침해도 이전 기록이 없음 (다음 사람에게 안 보임)', m['seen'] == 0 and m['types'] == 0, m)
    check('스크립트 오류 없음 (로그인)', not errors, errors[:2])
    ctx.close()
    browser.close()

print(f'결과 {sum(results)} / {len(results)}')
