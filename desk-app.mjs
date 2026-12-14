import {simulated} from './desk-mode.mjs';

const $ = id => document.getElementById(id);
document.body.dataset.mode = simulated ? 'demo' : 'live';
$(simulated ? 'demo-mode' : 'live-mode').setAttribute('aria-current', 'page');
function syncModeLinks() {
  for (const mode of ['live','demo']) {
    const url = new URL(location.href);
    if (mode === 'demo') url.searchParams.set('mode','demo');
    else url.searchParams.delete('mode');
    $(mode + '-mode').href = url.href;
  }
}
syncModeLinks();
for (const mode of ['live','demo']) {
  $(mode + '-mode').addEventListener('click', event => {
    syncModeLinks();
    if (event.currentTarget.hasAttribute('aria-current')) event.preventDefault();
  });
}
const inspector = $('inspector');
const expand = $('stage-expand');
function wide(enabled) {
  document.body.classList.toggle('wide', enabled);
  expand.setAttribute('aria-pressed', String(enabled));
  expand.title = enabled ? '제어판 표시' : '넓게 보기';
  expand.setAttribute('aria-label', expand.title);
}
expand.addEventListener('click', () => wide(!document.body.classList.contains('wide')));
$('stage-reset').addEventListener('click', () => document.querySelector('[data-view="three-quarter"]').click());
document.addEventListener('keydown', event => { if (event.key === 'Escape') wide(false); });
function showTool(view) {
  wide(false);
  $(view + '-tab')?.click();
  inspector.scrollTop = 0;
}
$('human-model').addEventListener('desk-select', ({detail}) => {
  showTool(detail.view);
  if (detail.object === 'chair') {
    const position = $('chair-position');
    position.focus({preventScroll:true});
    inspector.scrollTop = position.getBoundingClientRect().top - inspector.getBoundingClientRect().top - 36;
  }
});
for (const button of document.querySelectorAll('[data-open]')) {
  button.addEventListener('click', () => showTool(button.dataset.open));
}
window.addEventListener('dashboardviewchange', () => {
  syncModeLinks();
  wide(false);
  inspector.scrollTop = 0;
});
document.querySelector('.tools').addEventListener('click', () => {
  wide(false);
  inspector.scrollTop = 0;
});
if (simulated) {
  // Keep the local IMU / thermal exercises independent from camera permissions.
  document.querySelector('.multi-tools').hidden = true;
  $('vision-panel').innerHTML = '<p class="note">의자를 앞뒤로 움직여 3D 위치를 비교하세요. 카메라는 실시간 모드에서 연결할 수 있습니다.</p>';
}
try {
  await Promise.all([
    import('./workspace-viewer.mjs?v=rpm-history-1'),
    import('./desk-cooling.mjs?v=rpm-history-1'),
    import('./workspace-panel.mjs?v=v10-1')
  ]);
  window.dispatchEvent(new Event('workspacecontrolready'));
} catch (error) {
  $('scene-status').hidden = false;
  $('scene-status').textContent = '작업 도구를 불러오지 못했습니다. 페이지를 새로고침하세요.';
  console.error(error);
}
