import {roomFromURL} from './cooler-core.mjs';

if (new URL(location.href).searchParams.get('view') !== 'camera') {
  document.getElementById('camera-helper-root').remove();
  // Standalone controller for earlier bookmarked links. Share the instruments
  // with the full application without mounting a second Three.js renderer.
  const tools = document.getElementById('workspace-tools');
  try {
    const response = await fetch('./cooler.html');
    if (!response.ok) throw new Error('tools');
    const ui = new DOMParser().parseFromString(await response.text(), 'text/html');
    for (const selector of ['#workspace-panel', '#angle-panel']) tools.append(ui.querySelector(selector));
    tools.querySelector('.observation').remove();
    tools.querySelector('#demo-angle-box').remove();
    tools.querySelector('.multi-tools').open = true;
    for (const key of ['angle-current','angle-reference','angle-led']) {
      document.getElementById('control-' + key).id = key;
    }
    await Promise.all([import('./cooler-control.js?v=desk2'), import('./workspace-panel.mjs?v=desk2')]);
  } catch (error) {
    tools.textContent = '제어 도구를 불러오지 못했습니다. 페이지를 새로고침해 주세요.';
    throw error;
  }
  window.dispatchEvent(new Event('workspacecontrolready'));
} else {
  document.getElementById('control-root').remove();
  document.body.className = 'desk-side-camera';
  const root = document.getElementById('camera-helper-root');
  root.hidden = false;
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./workspace-side-camera.css?v=pose-overlay1', import.meta.url).href;
  document.head.append(css);

  let dispose = null, generation = 0;
  function stop() {
    generation++;
    dispose?.();
    dispose = null;
  }
  async function start() {
    stop();
    root.replaceChildren();
    const current = generation;
    const params = new URLSearchParams(location.hash.slice(1));
    const token = params.get('pair');
    const role = params.get('slot') === 'oblique' ? 'oblique' : 'side';
    const name = role === 'oblique' ? '사선 카메라' : '측면 카메라';
    document.title = name + ' | 노트북 사용 환경 통합 관리 시스템';
    try {
      const {isSideToken} = await import('./workspace-side-link.mjs');
      if (current !== generation) return;
      if (!isSideToken(token)) {
        const title = document.createElement('h1');
        title.textContent = name;
        const message = document.createElement('p');
        message.textContent = '제어판에서 ‘' + name + ' 연결’을 누른 뒤 새 QR이나 초대 링크로 열어 주세요.';
        root.replaceChildren(title, message);
        return;
      }
      const {mountSideCamera} = await import('./workspace-side-camera.mjs?v=perf1');
      if (current === generation) dispose = mountSideCamera(root, {token, room: roomFromURL(location.href), role});
    } catch {
      if (current === generation) root.textContent = '촬영 화면을 열지 못했습니다. 새로고침해 주세요.';
    }
  }

  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', event => { if (event.persisted) start(); });
  window.addEventListener('hashchange', start);
  start();
}
