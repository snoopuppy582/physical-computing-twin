import {roomFromURL} from './cooler-core.mjs';

if (new URL(location.href).searchParams.get('view') !== 'camera') {
  document.getElementById('camera-helper-root').remove();
  await Promise.all([import('./cooler-control.js?v=desk-control'), import('./workspace-panel.mjs?v=side-posture1')]);
} else {
  document.getElementById('control-root').remove();
  document.body.className = 'desk-side-camera';
  document.title = '측면 카메라 | 노트북 사용 환경 통합 관리 시스템';
  const root = document.getElementById('camera-helper-root');
  root.hidden = false;
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./workspace-side-camera.css?v=side-posture1', import.meta.url).href;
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
    const token = new URLSearchParams(location.hash.slice(1)).get('pair');
    try {
      const {isSideToken} = await import('./workspace-side-link.mjs');
      if (current !== generation) return;
      if (!isSideToken(token)) {
        const title = document.createElement('h1');
        title.textContent = '측면 카메라';
        const message = document.createElement('p');
        message.textContent = '제어판에서 ‘측면 카메라 연결’을 누른 뒤 새 QR이나 초대 링크로 열어 주세요.';
        root.replaceChildren(title, message);
        return;
      }
      const {mountSideCamera} = await import('./workspace-side-camera.mjs?v=side-posture1');
      if (current === generation) dispose = mountSideCamera(root, {token, room: roomFromURL(location.href)});
    } catch {
      if (current === generation) root.textContent = '측면 카메라를 열지 못했습니다. 새로고침해 주세요.';
    }
  }

  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', event => { if (event.persisted) start(); });
  window.addEventListener('hashchange', start);
  start();
}
