// 진입점: 마지막 자동 저장이 있으면 이어서 시작, 없으면 시작 화면
import { startApp } from './ui/app.js';
import { store } from './ui/store.js';
import { loadGame } from './storage/save.js';
import { toast } from './ui/dom.js';

async function boot() {
  try {
    const res = await loadGame('auto');
    if (res.state) {
      store.state = res.state;
      if (res.recoveredFrom) setTimeout(() => toast('자동 저장이 손상되어 최근 백업으로 복구했습니다.', 5000), 300);
    }
  } catch (e) {
    console.error(e);
    setTimeout(() => toast(`자동 저장을 불러오지 못했습니다: ${e.message}`, 5000), 300);
  }
  startApp();
}
boot();
