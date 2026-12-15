// 설정: 화면(테마) · 진행(정지 조건·자동 진행 속도·경기 재생 속도) · 알림 종류 · 자동 저장
// 화면·진행·알림 설정은 이 브라우저에만 저장(세이브와 분리). 자동 저장 여부만 기존처럼 세이브의 settings 에 있다.
import { esc, toast } from './dom.js';
import { prefs, setPref, resetPrefs, ALERT_TYPES, STOP_TYPES, applyTheme } from './prefs.js';
import { act, refresh } from './store.js';

const SPEEDS = [[0, '최대한 빠르게'], [60, '빠르게'], [250, '보통'], [700, '천천히']];
const REPLAY = [[150, '매우 빠름'], [350, '빠름'], [600, '보통'], [1100, '느림']];

export function render(s) {
  const p = prefs();
  const radio = (name, list, cur) => list.map(([v, l]) => `<label class="check"><input type="radio" name="${name}" value="${esc(v)}" ${String(cur) === String(v) ? 'checked' : ''}> ${esc(l)}</label>`).join('');
  return `<div class="grid2">
    <section class="card"><h2>화면</h2>
      <fieldset class="stack" style="border:0;padding:0;margin:0"><legend class="small"><b>테마</b></legend>
        <div class="actions">${radio('theme', [['auto', '기기 설정 따르기'], ['light', '라이트'], ['dark', '다크']], p.theme)}</div></fieldset>
      <p class="muted small">상단 바의 해·달 버튼으로도 바로 바꿀 수 있습니다.</p>
    </section>
    <section class="card"><h2>진행</h2>
      <fieldset style="border:0;padding:0;margin:0"><legend class="small"><b>자동 진행 속도</b> (하루 사이 간격)</legend><div class="actions">${radio('autoDelay', SPEEDS, p.autoDelay)}</div></fieldset>
      <fieldset style="border:0;padding:0;margin:10px 0 0"><legend class="small"><b>경기 재생 속도</b> (경기 기록 화면)</legend><div class="actions">${radio('replaySpeed', REPLAY, p.replaySpeed)}</div></fieldset>
      <fieldset style="border:0;padding:0;margin:10px 0 0"><legend class="small"><b>진행을 멈출 상황</b> (일주일·30일·날짜 지정·다음 이벤트·자동 진행)</legend>
        <div class="grid2" style="gap:6px">${Object.entries(STOP_TYPES).map(([k, l]) => `<label class="check"><input type="checkbox" data-stop="${k}" ${p.stops[k] ? 'checked' : ''} ${k === 'draft' ? 'disabled checked' : ''}> ${esc(l)}</label>`).join('')}</div>
        <p class="muted xs">신인 드래프트 일자에는 항상 멈춥니다. '하루'·'다음 경기까지'·'시즌 끝까지'는 드래프트에서만 멈춥니다.</p></fieldset>
    </section>
    <section class="card"><h2>알림</h2>
      <p class="small muted">끈 종류는 알림 화면·배지에 나타나지 않습니다(뉴스 화면에는 계속 기록).</p>
      <div class="grid2" style="gap:6px">${Object.entries(ALERT_TYPES).map(([k, l]) => `<label class="check"><input type="checkbox" data-alert="${k}" ${p.alerts[k] !== false ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>
    </section>
    <section class="card"><h2>저장</h2>
      <label class="check"><input type="checkbox" id="autosaveSet" ${s.settings?.autosave !== false ? 'checked' : ''}> 자동 저장 사용 (진행·명령 후 자동 저장 슬롯에 저장)</label>
      <p class="actions" style="margin-top:10px"><a class="btn" href="#/saves">저장·불러오기 화면</a></p>
      <h3>난이도</h3><p class="muted small">이 게임에는 아직 난이도 설정이 없습니다(미구현). AI 구단은 사용자와 같은 규칙으로 운영됩니다.</p>
      <h3>화면 설정 초기화</h3><p class="small muted">테마·접힌 패널·알림·진행 설정을 기본값으로 되돌립니다. 게임 데이터는 바뀌지 않습니다.</p>
      <button class="btn danger" id="resetPrefs">화면 설정 초기화</button>
    </section>
  </div>`;
}

export function bind(root, s) {
  root.querySelectorAll('input[name="theme"]').forEach(i => i.addEventListener('change', () => { setPref('theme', i.value); applyTheme(); refresh(); }));
  root.querySelectorAll('input[name="autoDelay"]').forEach(i => i.addEventListener('change', () => { setPref('autoDelay', Number(i.value)); toast('자동 진행 속도를 바꿨습니다.'); }));
  root.querySelectorAll('input[name="replaySpeed"]').forEach(i => i.addEventListener('change', () => { setPref('replaySpeed', Number(i.value)); toast('경기 재생 속도를 바꿨습니다.'); }));
  root.querySelectorAll('main [data-stop]').forEach(c => c.addEventListener('change', () => setPref('stops', { ...prefs().stops, [c.dataset.stop]: c.checked })));
  root.querySelectorAll('[data-alert]').forEach(c => c.addEventListener('change', () => { setPref('alerts', { ...prefs().alerts, [c.dataset.alert]: c.checked }); }));
  root.querySelector('#autosaveSet')?.addEventListener('change', e => { act(st => { st.settings = { ...(st.settings || {}), autosave: e.target.checked }; }); toast(e.target.checked ? '자동 저장을 켰습니다.' : '자동 저장을 껐습니다.'); });
  root.querySelector('#resetPrefs')?.addEventListener('click', () => { if (!confirm('화면 설정을 기본값으로 되돌릴까요?')) return; resetPrefs(); applyTheme(); toast('화면 설정을 초기화했습니다.'); refresh(); });
}
