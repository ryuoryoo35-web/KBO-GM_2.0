# KBO GM 2.0 시스템 설계

## 1. 원칙

1. **로직과 UI 분리** — `core/`·`engines/`·`management/`·`storage/`는 DOM을 쓰지 않는 순수 모듈이고 Node(Vitest)에서 그대로 실행됩니다. `ui/`는 상태를 읽어 그리고, 명령은 `ui/store.js`를 통해서만 보냅니다.
2. **상태는 순수 데이터** — 게임 상태 전체가 JSON 직렬화 가능한 하나의 객체입니다(함수·순환 참조 없음, 선수는 id로 참조). 저장·백업·마이그레이션·파일 내보내기가 단순해집니다.
3. **재현 가능한 난수** — 시드 RNG(mulberry32) 상태를 `state.rngState`에 저장합니다. 같은 세이브에서 같은 진행 → 같은 결과.
4. **기록은 한 곳에서만 만들어진다** — 모든 기록은 경기 엔진의 플레이 결과(박스스코어)에서 생기고, 시즌 기록은 `applyBoxToStats` 한 함수로만 누적됩니다. 테스트가 박스스코어 재집계 = 시즌 기록을 검증합니다.

## 2. 디렉터리

```
index.html, vite.config.js, package.json
src/
  main.js                 부팅(자동 저장 불러오기)
  styles.css              다크 테마·반응형
  core/
    rng.js                시드 난수
    calendar.js           날짜·개막일·휴식일
    game-state.js         새 게임 생성, 상태 스키마, SAVE_VERSION
    season.js             일정·하루 진행·순위·포스트시즌·시상·다음 시즌
    stats.js              타율·출루율·장타율·OPS·ERA·WHIP·이닝 표기
    league-report.js      리그 평균 집계(밸런스 점검)
  engines/
    match.js              투구 단위 경기 엔진 + 보정 상수(CAL)
    player.js             선수 생성·능력치·OVR·수비력
    ai.js                 감독 AI: 1군 구성·라인업·로테이션·불펜 보직
    injury.js             부상 판정·회복 (기초)
    development.js        성장·노화·은퇴 (기초)
  management/             (5단계) roster/finance/freeAgency/trade/draft
  data/                   teams, stadiums, names
  storage/
    save.js               IndexedDB 슬롯·백업·체크섬·내보내기
    migration.js          버전별 변환·무결성 검사
  ui/                     app(라우터), store, dashboard, roster, match, league, history, saves, start, dom
tests/                    match, season, player, stats, save
scripts/calibrate.js      여러 시즌 돌려 리그 분포 출력
docs/                     설계·기존 게임 분석
```

지시서의 `ui/finance.js`, `management/*.js`, `tests/finance.test.js`는 해당 기능을 구현하는 5단계에서 만듭니다(작동하지 않는 빈 파일·메뉴를 만들지 않기 위해).

## 3. 상태 스키마 (v1)

```js
state = {
  version: 1, seed, rngState, year, userTeamId,
  phase: 'regular' | 'postseason' | 'offseason', dayIndex,
  teams: [{ id, name, short, stadium, colors, wealth, strategy, legacy,
            roster: [playerId], depth: { rotation, rotationIdx, closer, setup, bullpen },
            tactics: { style, steal, bunt, hook }, record: { w, l, t, rs, ra, streak, last10 } }],
  players: { [id]: { id, name, age, bats, throws, pos, isPitcher, foreign, potential, personality,
             injuryProne, condition, fatigue, morale, injury, squad, salary, serviceYears, teamId,
             bat: { contact, power, eye, avoidK, gap, speed, steal, baserun, split },
             field: { range, glove, arm, framing, positions: { POS: 적성 } },
             pitch: { velocity, stuff, movement, control, stamina, gbTend, clutch, split, starter, reliever, pitches: [{type, rating}] },
             career: [{ year, teamId, bat, pit }], awards, retired } },
  schedule: [{ day, date, games: [{ id, home, away, played }] }],
  results: { gameId: 요약 }, boxes: { gameId: 박스스코어 }, seasonStats: { playerId: { teamId, bat, pit, posG } },
  postseason, news, history: { seasons: [...], retired: [...] }, settings
}
```

## 4. 경기 엔진 (`engines/match.js`)

**투구 단위**로 진행합니다.

1. 타석 시작 전: 도루 시도(주자 도루·주력 vs 포수 어깨, 감독 성향), 고의4구, 희생번트(감독 성향·점수·이닝·타자 능력) 판단.
2. 투구마다: 스트라이크존 투구 확률(제구·볼카운트) → 스윙 여부(존 안/밖, 선구안, 카운트, 구위) → 컨택(컨택·삼진억제 vs 구위·구속·무브먼트) → 파울/인플레이. 몸에 맞는 공 별도.
3. 인플레이: 땅볼/라인드라이브/뜬공/내야뜬공(타자 파워·컨택, 투수 땅볼 성향) → 타구 방향(타자 손) → 담당 야수 수비력 → 안타/장타/홈런(파워·구장·날씨) 또는 아웃 → 실책(포구) → 병살·희생플라이·주자 진루(주력·외야 송구).
4. 투수: 투구수가 한계(체력 기반)를 넘으면 구위·제구 하락, 경기 전 피로 반영. 교체는 투구수·실점·이닝·세이브 상황으로 판단하고 마무리/셋업/추격조를 구분합니다.
5. 좌우 상대: 같은 손이면 투수 유리, 타자·투수 개인별 플래툰 편차(split).
6. 환경: 구장 파크팩터(득점·홈런), 날씨(기온·풍향·풍속 → 홈런 보정, 돔 제외).
7. 9회 말 생략·끝내기, 정규시즌 11회·포스트시즌 15회 제한 후 무승부.
8. 기록: 타석·타수·안타·2루타·3루타·홈런·타점·득점·볼넷·고의4구·삼진·사구·희생플라이·희생번트·도루·도루실패·병살·실책 / 투수 이닝(아웃)·상대타자·투구수·피안타·실점·자책(실책 재구성 이닝 방식)·볼넷·삼진·피홈런·승·패·세이브·홀드.

보정 상수는 `CAL` 객체 하나에 모여 있고 `npm run calibrate`로 결과 분포를 확인합니다.

현재 1차 보정 결과(시드 여러 개 평균): 팀당 득점 4.4~4.9, 타율 .257~.271, 삼진율 18.5~20%, 볼넷율 8.5~9.8%, 팀당 홈런 0.8~0.95, 도루 성공률 70~75%, ERA 4.0~4.5, 팀당 투구수 141~145. 홈런왕 30~45개 수준이며 가끔 50개를 넘는 시즌이 있어 9단계에서 추가 보정합니다.

## 5. 시즌

- 일정: 라운드로빈 6사이클(3연전 4번 + 2연전 2번) → 팀당 144경기, 팀 간 16경기(홈 8·원정 8). 월요일 휴식, 7월 올스타 휴식.
- 순위: 승률 = 승/(승+패), 무승부 제외. 동률은 득실차.
- 포스트시즌: 와일드카드(4위 1승 어드밴티지, 최대 2경기) → 준PO(5전3선승) → PO(5전3선승) → KS(7전4선승).
- 시상: MVP, 신인왕, 골든글러브(시즌 최다 출전 포지션 기준), 개인 타이틀 13종. 가치 평가는 wOBA 기반 득점 기여 + 포지션 보정 / 리그 평균자책 대비 실점 억제의 간이 지표입니다.
- 다음 시즌: 성장·노화(나이·잠재력·출장 기회), 은퇴(34세부터 확률, 42세 필수), 신인 자동 보충, 기록은 `career`로 보존.

## 6. 저장

- IndexedDB `kbo-gm-2`: `slots`(auto, 1, 2, 3) / `backups`(슬롯별 최근 3개).
- 저장: 무결성 검사 → 같은 트랜잭션에서 이전 데이터 백업 + 새 데이터 기록(중간 실패 시 원자적 롤백).
- 불러오기: FNV-1a 체크섬 확인 → 마이그레이션 → 무결성 검사. 실패하면 최근 정상 백업으로 자동 복구.
- 자동 저장: 진행 명령마다(디바운스), 새로고침·브라우저 종료 후에도 마지막 자동 저장에서 이어감.
- 파일 내보내기/가져오기: 체크섬 포함 JSON, 변조 감지.

## 7. 단계별 로드맵

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 기존 프로젝트 분석 | 완료 (`docs/LEGACY_ANALYSIS.md`) |
| 2 | 기반 구축: Vite, 데이터 구조, 저장, 기본 UI | 완료 (v0.1) |
| 3 | 핵심 야구 엔진 | **1차 구현** — 투구 단위 엔진·기록·정합성 테스트 완료. 남은 것: 대타·대주자·수비 교체, 히트앤런, 수비 시프트, 주루사·폭투·보크, 구종별 투구 선택, 우천 취소·더블헤더 |
| 4 | 선수 시스템 | **기초만** — 성장·노화·은퇴·부상 기초. 남은 것: 코치·훈련 영향, 성격 효과, 재활·재발, 컨디션·사기 효과, 2군 경기 |
| 5 | 구단 운영 | 미구현 — 수동 1·2군 등록/말소, FA, 트레이드, 드래프트, 외국인, 연봉·샐러리캡, 예산·관중·팬, 구단주 |
| 6 | 감독·전술 | 일부 — 팀 전술 값(도루·번트·교체 성향)은 엔진에 연결됨. 남은 것: 감독·코치 데이터와 UI, 수동 라인업·로테이션, 경기 중 직접 지휘 |
| 7 | AI 구단 | 일부 — 라인업·로테이션·불펜·부상 대응 AI. 남은 것: 영입·방출·트레이드·전략 차별화 |
| 8 | 시즌·역사 | 일부 — 포스트시즌·시상·역대 우승·통산 순위·은퇴 기록. 남은 것: 명예의 전당, 단일 시즌 기록, 팀 역대 기록 |
| 9 | 테스트·밸런싱 | 진행 중 — 기록 정합성·분포 테스트. 남은 것: 10시즌 이상 장기 검증, 개인 기록 상한 보정 |
| 10 | 배포 | 미진행 — GitHub Pages 워크플로 (저장소가 비공개라 Pages 사용 조건 확인 필요) |
