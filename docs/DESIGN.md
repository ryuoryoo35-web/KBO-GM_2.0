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
    club.js               v0.5 구단 재정 운영(시즌 연결·사용자 조작·AI 재정·구단주·팬)
  engines/
    match.js              투구 단위 경기 엔진 + 보정 상수(CAL)
    player.js             선수 생성·능력치·OVR·수비력
    ai.js                 감독 AI: 1군 구성·라인업·로테이션·불펜 보직
    injury.js             부상 판정·회복 (기초)
    development.js        성장·노화·은퇴 (기초)
    finance.js            v0.5 재정 계산(장부·관중·수입·지출·시설 효과)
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

## 3. 상태 스키마 (v2)

```js
state = {
  version: 2, seed, rngState, year, userTeamId,
  phase: 'regular' | 'postseason' | 'offseason', dayIndex, dayNo(누적 날짜: 연투·휴식·재발 기간 계산),
  teams: [{ id, name, short, stadium, colors, wealth, strategy, legacy,
            roster: [playerId], depth: { rotation, rotationIdx, closer, setup, bullpen }, coaches: { hitting, pitching, fielding, development },
            tactics: { style, steal, bunt, hook }, record: { w, l, t, rs, ra, streak, last10 } }],
  players: { [id]: { v: 2, id, name, age, bats, throws, pos, isPitcher, foreign, potential, personality,
             heightCm, weightKg, growth: { rate, peakAge, focus }, durability, recovery,
             injuryProne, condition, fatigue, morale, injury: { part, name, severity, days, total, phase }, injuryHistory, reinjury,
             usage: [{ d, n, gs }], lastDev, squad, salary, serviceYears, teamId,
             bat: { contact, power, eye, avoidK, gap, speed, steal, baserun, vsL, vsR, style, direction },
             field: { range, glove, arm, dpTurn, framing, positions: { POS: 적성 }, subPositions },
             pitch: { velocity, stuff, movement, control, stamina, gbTend, clutch, vsL, vsR, pickoff, hold, aptSP, aptRP, aptCL,
                      pitches: [{ type, name, velo, power, control, usage }] },
             career: [{ year, teamId, bat, pit }], awards, retired } },
  schedule: [{ day, date, games: [{ id, home, away, played }] }],
  results: { gameId: 요약 }, boxes: { gameId: 박스스코어 }, seasonStats: { playerId: { teamId, bat, pit, posG } },
  postseason, news, history: { seasons: [...], retired: [...] }, settings
}
```

## 4. 경기 엔진 (`engines/match.js`, 규칙 함수는 `engines/rules.js`)

**투구 단위**로 진행합니다 (2차 개발에서 재작성).

1. 투구마다 먼저 견제(투수 견제 능력 vs 주자 주루), 도루(주자 도루·주력 vs 포수 어깨·투수 주자 묶기), 폭투(투수 제구·변화구)·포일(포수 포구) 판정.
2. 구종 선택: 투수별 구종 구사율 + 볼카운트 보정. 구종마다 구속·위력·제구가 따로 있고, 투구수 피로·컨디션·위기관리에 따라 점진적으로 하락합니다.
3. 스트라이크존 투구 확률(제구·카운트) → 스윙(선구안·카운트) → 컨택(컨택·삼진억제 vs 구위·구속 차이·무브먼트) → 파울/인플레이. 볼카운트 규칙은 `rules.nextCount`.
4. 인플레이 타구: 타구 속도(파워·컨택 vs 구위·무브먼트), 발사각(파워·땅볼 성향·싱커 계열), 방향(타자 손·타격 방향 성향) → 유형(땅볼·라인드라이브·뜬공·팝플라이) → 비거리(공기 저항 근사, 구장·날씨 보정) vs 방향별 펜스 거리 → 담당 야수 수비력 → 결과.
5. 주자: 포스 진루(`rules.forceAdvance`), 추가 진루 시도와 주루사(주력·주루 vs 외야 송구), 병살(유격수·2루수 병살 처리), 야수선택, 희생플라이, 포구/송구 실책, 끝내기.
6. 투수 운용: 투구수·실점·이닝·세이브 상황·위기(득점권+접전)·이 경기 상대 전적·좌우 매치업·경기 중요도로 교체. 불펜은 연투(3연투 금지)·전날 투구수(30구 초과 다음날 휴식)·3일 누적(60구)·피로를 지킨 투수만 대기. 선발은 5일 휴식.
7. 좌우 상대: 타자 vsL/vsR, 투수 vsL/vsR 개별 능력. 같은 경기 세 번째 대결부터 타자 보정.
8. 기록: 타자(루킹 삼진, 견제사, 주루사, 포일 포함)·투수(블론세이브, 폭투, 견제 아웃 포함)·팀(잔루·안타·실책). 자책점은 실책 재구성 이닝 방식, 포일 득점은 비자책. `trace` 옵션으로 타석별 투구 순서·타구 정보(`box.pas`)를 남기고, 테스트는 이 기록으로 규칙 불변식을 검사합니다.

9. 교체·작전(v0.2.1): 대타(7회 이후 접전, 상대 투수 손 반영 타격 가치 차이), 대주자(7회 이후 추격 중 느린 주자), 히트앤런(1루 주자·2아웃 전·유리한 카운트). 교체는 같은 타순·같은 수비 자리를 이어받고, 교체된 선수는 재출전 불가. 박스스코어에 `subs`, `hnr`, 최종 `lineup`·`defense`를 남깁니다.
10. 세이브 기회: 공식 규칙대로 이닝과 무관하게 세이브 상황 등판을 인정하고, 세이브 상황에는 가장 좋은 가용 구원을 올립니다.

보정 상수는 `CAL` 객체 하나에 모여 있고, `npm run balance`로 10시즌 장기 결과와 능력치 영향을 확인합니다(`docs/BALANCE_REPORT.md`).

## 4-1. 선수 시스템 (2차)

- 부상(`engines/injury.js`): 근육·햄스트링·어깨·팔꿈치·손목·허리·발목·무릎 8부위 × 경미/보통/심각. 위험 요인은 나이·피로·최근 7일 출전·투구수·최근 1년 부상 이력·복귀 직후 재발 기간·부상 성향·내구성·회복력. 치료 → 재활(남은 기간 30%) → 복귀, 회복 속도는 회복력·나이에 따라 다릅니다.
- 성장(`engines/development.js`): 현재 능력·잠재력·나이(선수별 전성기 나이)·출전 비중·훈련 방향·코치 능력·부상 결장·사기·1군 경력을 반영. 한 시즌 능력치 변화 상한 7, 상위권(72 이상) 성장 체감, 15% 정체·5% 급성장. 노화는 구속·체력·수비·주력부터.
## 4-2. 프런트 오피스 (v0.3)
- `data/league-rules.js`: 리그 규정 기본값(`state.rules`로 복사, 세이브마다 변경 가능). 출처 확인 값은 `RULE_SOURCES`에 출처·연도, 미확인 값은 `verified:false` 게임 기본 규칙.
- `engines/contracts.js`: 계약 생성·조회·종료, 시장 가치·보류 선수 연봉, 잔여 보장액, 재정(예산·지출 분류·일별 연봉 지급), 샐러리캡 산입(외국인·신인 제외 상위 40명)·제재금, FA 자격·등급·보상금, 방출 미리보기.
- `engines/negotiation.js`: 성격 → 선호 가중치, 요구 조건, 제안 효용(금액·기간·보장·전력·출전·의리·연고지·만족도), 협상 라운드(인내심), FA 선택.
- `engines/trade.js`: 전략별 선수 가치, 패키지 수량 할인, 검증, AI 판단·역제안, 실행(계약 승계), 시즌 중 이적 기록 구간(`state.stints`, `seasonSplits`).
- `engines/foreign.js`: 외국인 후보 생성, 스카우팅 오차(고정 시드), 보유 한도·금액 상한, 첫 시즌 적응.
- `core/front-office.js`: 일정 연결(정규시즌 일별 처리, 시즌 정산, 오프시즌 개장·일 단위 진행·마감), AI 운영, 웨이버, 사용자 행동 API. 프런트 난수는 `state.foRngState`로 경기 난수와 분리.
- 상태(v4 추가): `rules`, `contracts{id}`, `seq`, `market{fa, foreignPool, freeAgents, offers, status, negotiations, renewals, waivers, scouting, proposals, pendingTrade}`, `offseason`, `transactions`, `tradeHistory`, `stints`, `team.finance{budget, years, ledger, capHistory, overStreak}`, 선수 `contractId·contractHistory·education·faService·regDays·faCount·satisfaction·prefs·teamHistory`.
- 시즌 흐름: 시즌 종료 → 옵션·캡 정산·FA 시즌 인정 → 성장·노화·은퇴(경기 난수 그대로) → 오프시즌 시장(21일) → 다음 시즌(신인 입단·계약 부여·시즌 중 외국인 후보 보충).

## 4-3. 드래프트 · 유망주 · 2군 육성 (v0.4)
- `data/amateur.js`: 아마추어 유형 레지스트리(`AMATEUR_TYPES`, 새 유형 추가가 쉬운 구조), 성장 유형 9종(`DEV_TYPES`), 잠재력 보정값(`POT_SHIFT`, 밸런스 값), 가상 학교 이름
- `engines/amateur.js`: 아마추어 생성·학년 진행·자격 판정(`eligibility`)·얼리드래프트 신청·아마추어 기록. 난수는 `state.amRngState` 별도 스트림
- `engines/scouting.js`: 구단별 스카우트(능력·지역·성향), 연간 예산, 조사 단계(0~4)별 오차. 오차는 `scoutSeed`·구단·능력치 해시로 결정적 → 같은 구단은 같은 선수를 항상 같게 잘못 본다. 예산은 정확도와 발견 범위만 늘리고 재능 자체는 바꾸지 않는다
- `engines/draft.js`: 일정·순서(직전 시즌 역순위)·지명권(`state.draftPicks`, 트레이드 가능)·지명/패스·AI 지명 가치(자기 스카우팅 추정치 × 전략·포지션 필요·포지션 최소 인원·유형 선호·계약 요구)·신인 계약(계약금 협상·거절·구단 신인 예산)·육성 선수
- `engines/farm.js`: 타석 단위 간이 2군 경기, 2군 순위·기록(`state.farm`, 선수 `farmCareer`)
- `engines/training.js`: 훈련 프로그램·강도·부작용·부상 배율, 시설, 성장 이력(`devHistory`), 포지션 전환, AI 육성 계획
- `core/youth.js`: 시즌 흐름 연결(드래프트 당일 자동 진행, 오프시즌 신인 계약 마감·입단·선수단 정리·운영 방향 재검토), 사용자 행동(지명·계약·등록/말소·육성 선수 승격/방출)
- 규칙값은 `data/league-rules.js`의 `draft`·`development`·`amateur` 블록. 공식 확인한 값은 `verified: true`와 출처(`RULE_SOURCES`), 나머지는 게임 기본값으로 설정에서 바꿀 수 있다
- v0.4.1: 2년제 대학 유형, 아마추어 경력 필드(`amateurCareerType`·`graduationStatus`·`draftEntryType`·`earlyApplication`·`amateurCareerStats` 등), 유형별 성장 경향(`devBias`)·평가 오차(`scoutSd`), 세이브 v6 (`docs/V0.4.1_REPORT.md`)
- 세이브 v5: `MIGRATIONS[4]`가 규칙 블록과 아마추어·스카우팅·지명권·2군 상태를 추가하고 기존 선수 ID·계약·기록은 그대로 둔다

## 4-4. 구단 재정 · 프런트 운영 (v0.5)
- `data/finance-rules.js`: 재정 규칙값(입장권·중계권·운영비·부채·시작 자금·시장·모기업·스폰서·투자 기준액·인건비·구단주), 출처(`FINANCE_SOURCES`), 시설 8종(`FACILITY_TYPES`), 구단주 성향(`OWNER_TYPES`), 수입·지출 분류. `verified: true`는 확인한 값(포스트시즌 배당 비율)
- `engines/finance.js`: 순수 계산 — 장부 기록 `post()`(모든 거래의 단일 입구, 정수), 관중·입장권·상품·스폰서 가치·중계권·포스트시즌 배당·운영비·신용 한도·영입 가능 자금, 시설 효과(`facilityEffects`·`facilityTrainMult`)
- `core/club.js`: 시즌 흐름 연결(`clubDay`·`clubPostseasonGame`·`closeClubSeason`·`openClubYear`·`clubSeasonStart`), 사용자 조작(예산·가격·대출·스폰서·시설·팬 이벤트·코치), AI 재정 결정, 구단주 목표·평가. 난수를 쓰지 않는다(해시로 결정)
- 연결: `contracts.charge()` → 구단 장부, `budgetFor()` → 구단 선수단 예산, `financeSummary().available` = min(예산 여유, 실제 자금), 시설·트레이너 → `injuryRisk`·`healDay`, 시설·육성 투자 → `devContext`, 스카우트 시설·팀장 → `scouting.estimate`·지역 발견, 데이터 시설·팀장 → 외국인 평가 오차, `logTx` → 팬 반응
- 회계 연도 Y = Y-1 시즌 후 비시즌 + Y 시즌. 시즌 마감(`finalizeSeason`): 계약 정산 → 재정 마감 → 성장 → 신인 입단 → 새 회계 연도 개시(예산 확정) → FA 시장
- 세이브 v7: `MIGRATIONS[6]`이 기존 코치·시설 값을 같은 효과의 코칭스태프·시설 레벨로 옮긴다

## 4-5. 감독 · 코칭스태프 · 전술 · 선수 기용 (v0.6)
- `data/manager-data.js`: 감독 능력 9종·코치 능력 14종, 직책 13개(능력 가중치·기본 연봉), 성향 10종(전술 기울기 tilt), 전술 23개 항목 기본값·범위·선택지, 프리셋 6종
- `engines/tactics.js`(순수 함수·난수 없음): 전술 정규화·검증, 성향 기울기(`personalityTactics`), 경기용 감독 정보(`managerContext`), 실제 적용 값 `eff` = 구단 전술 + 성향 × 0.4, 판단 정확도 `skill`/`perceive`(능력이 낮을수록 해시 기반 판단 오차가 큼), 도루·번트 성공 확률
- `engines/match.js`: 모든 작전 판단이 `side.M`(성향·능력·전술)을 거친다 — 투수 교체(`pitchDecision`: 한도·난조·리드 지키기·마무리 운용·좌완 원포인트·타순 3회차·롱릴리프), 도루(`stealRead`: 감독이 읽은 성공 확률 ≥ 성향별 기준, 그린라이트·더블 스틸), 번트·기습번트(`buntRead`), 히트앤드런·런앤히트, 대타·대주자, 대수비(`defensiveSubs`)·수비 재구성, 수비 위치(`chooseAlign`: 전진·병살 대비·외야 깊게·시프트 → 타구 처리 확률에 반영), 고의4구, 주루. 작전 기록은 `box.tac`
- 경기 중 지휘(`core/live-game.js`): 경기 전 계획·시드를 고정하고, 사용자 결정 지점마다 `{pause}`로 멈춘 뒤 지시(`control.orders`)를 넣어 같은 시드로 처음부터 재계산(결정적). 완료된 경기는 `simDay`/`simPostseasonGame`이 그대로 기록
- `core/coaching.js`: 인물(`state.people`, `CO-00001`), 시장·선임·해임·대행, 감독 평가(10요소)·경질 압박(주간·시즌), 오프시즌(나이·능력 변화·은퇴·선수 출신 전향·신규 인물·AI 감독 교체), `coachGrowthContext`(선수별 능력치 성장 배율 → `training.devContext` → `development.developPlayer`)
- `core/clubhouse.js`: 출전 시간(`p.play`), 관계(`p.rel`)·사기(`p.morale` 40~92), 팀 분위기 5지표, 미팅·면담. `core/manager-ai.js`: 작전 시즌 누계, AI 전술 점검(성향 기준 ±20)
- `core/manager-ops.js`: 사용자 명령(전술·프리셋·사용자 전술·라인업·투수 보직·다음 선발)
- 세이브 v8: `MIGRATIONS[7]`이 기존 코치 계약(능력·연봉·기간)과 투수 교체 성향(hook)을 인물·전술로 옮긴다

## 4-6. 리그 역사·기록 (v0.7)
- `state.history`: `seasons`(시즌 요약 + v0.7 `regularChampion`·`regManager`·`champManager`·`runnerUp`·`names`·`awardTeams`), `retired`, `moves`(이적·계약 영구 기록), `hof`(`members`·`ballot`·`votes[연도]`)
- `core/league-history.js`: `recordMove`, `enrichSeason`/`backfillSeason`, 집계(`yearlyRecords`·`teamTitleCounts`·`playerAwardHistory`·`managerHistory`), 명예의 전당(`HOF_RULES`·`hofScore`·`hofVote`, 해시 기반 결정적 투표), `compactArchive`(은퇴 다음 시즌 선수·2시즌 지난 계약 정리). 시즌 마감·다음 시즌 시작 때 `historyOffseason` 호출(같은 해 두 번 투표하지 않음)
- `storage/pack.js`: 저장 직전 은퇴 선수 기록의 0 항목 제거, 불러올 때 복원(무손실)
- 세이브 v9: `MIGRATIONS[8]`이 시즌 기록 보충·이적 기록 복원·압축 적용

## 4-7. 화면 구조 (v0.8)
- `ui/app.js`: 셸(사이드바 10개 그룹 · 상단 바 · 경로 · 모바일 하단 메뉴 · 진행 대화상자)과 해시 라우터 `ROUTES`. 화면 모듈은 `render(state, view, params)` → HTML 문자열, `bind(root, state, view, params)` → 이벤트 연결. 그리기 오류는 화면 단위로 잡는다
- `ui/nav.js`: 메뉴 정의 `MENU`(그룹 → 항목 `hash`)와 현재 위치 `locate(path)`
- `ui/store.js`: 진행 `run(mode)`(하루·다음 경기·주·월·날짜·이벤트·자동·끝까지·오프시즌)과 정지 조건, `requestPause`, 세션 알림 `events`, `refresh`(화면만 다시 그리기)
- `ui/prefs.js`: 테마·접은 패널·알림·정지 조건·재생 속도. `localStorage`에만 저장(세이브와 분리)
- `ui/cache.js`: 게임 상태 수정 번호(`store.rev`) 기준 계산 캐시
- `ui/notify.js`: 뉴스 분류·중요도, 상태 기반 확인할 일
- `ui/charts.js`·`ui/icons.js`: SVG 그래프(표 대체 제공)·아이콘
- 화면: `dashboard`·`home`(뉴스·알림)·`match`(일정·결과·경기 전·중계·박스스코어)·`league`(순위·포스트시즌·기록)·`roster`·`players`(검색·비교·부상·뎁스)·`analysis`·`teams`·`front`·`draft`·`farm`·`manager`·`club`·`history`·`settings`·`saves`
- 스타일: `styles.css` CSS 변수(다크 `:root`, 라이트 `[data-theme="light"]`), 900px·640px 반응형 구간

## 4-8. 통합 안정성 (v0.9)
- **자동 운영(`core/control.js` `humanGM`)**: `settings.autoGM`이면 사용자 구단도 AI와 같은 규칙으로 운영(관전·장기 검증용). AI 판단 분기는 모두 이 함수를 거친다.
- **정보 비대칭**: AI의 선수 가치·육성·방출·FA 판단은 숨은 `potential`이 아니라 `scouting.perceivedPotential`(자기 구단 스카우트 능력·조사 단계·시설에 따른 결정적 오차)을 쓴다. 선수 쪽 요구액(`marketValue`·신인 계약금)은 선수 자신이 아는 값이라 그대로 둔다.
- **결정성**: 선수 id에는 생성 시각이 들어가므로(`newPlayerId`), 해시를 쓰는 판단(은퇴 성향·추정 오차·명예의 전당 득표)은 `player.stableKey`(scoutSeed 또는 이름·체격·투타·포지션)를 쓴다.
- **은퇴(`development.retireChance`)**: 나이(성향에 따라 ±2세)·능력·출장 비중·장기 부상·부상 이력·돈 성향·남은 계약·무소속 기간을 합친 확률. 42세 이상은 은퇴, 계약 중인 30세 미만은 은퇴하지 않음.
- **운영 방향(`youth.reviewStrategy`)**: 모든 AI 구단이 3년마다 재검토. (현금-부채)/매출 < -0.15면 긴축, 긴축은 재정 회복 시 균형·윈나우, 육성·리빌딩은 전력 상위권이 되거나 기간이 차면 균형(구단주 성향에 따라 육성), 윈나우가 2년 연속 하위권이면 균형/육성.
- **모기업 정산(`club.closeClubSeason`)**: 시즌 마감 때 (현금-부채)가 그해 매출 × `owner.surplusReserve`(0.5)를 넘으면 초과분 × `owner.surplusReturn`(0.5)를 자금 흐름 `ownerReturn`으로 회수. 자본잠식 긴급 증자와 대칭, 손익에는 넣지 않는다.
- **무결성 검사(`core/integrity.js`)**: 읽기 전용. 이중 등록·소속 불일치·은퇴 선수 등록·계약-구단 불일치·순위=결과·일정·득점 이중 집계·NaN·감독 중복·역사 중복, 시즌 종료 시 통산 기록 = 시즌 기록.
- **세이브 원본 보존**: 이전 버전 세이브를 처음 덮어쓸 때 `슬롯:original-vN` 백업을 따로 남기고 자동 정리(슬롯당 3개)에서 뺀다.
- **장기 검증**: `scripts/long-sim.js`(시즌별 경기·생애·시장·재정 지표, 10시즌마다 세이브 왕복, 생성 순서 id로 정규화한 상태 해시 재현성).

## 5. 시즌

- 일정: 라운드로빈 6사이클(3연전 4번 + 2연전 2번) → 팀당 144경기, 팀 간 16경기(홈 8·원정 8). 월요일 휴식, 7월 올스타 휴식.
- 순위: 승률 = 승/(승+패), 무승부 제외. 동률은 득실차.
- 포스트시즌: 와일드카드(4위 1승 어드밴티지, 최대 2경기) → 준PO(5전3선승) → PO(5전3선승) → KS(7전4선승).
- 시상: MVP, 신인왕, 골든글러브(시즌 최다 출전 포지션 기준), 개인 타이틀 13종. 가치 평가는 wOBA 기반 득점 기여 + 포지션 보정 / 리그 평균자책 대비 실점 억제의 간이 지표입니다.
- 새 게임 선수 생성: 21세로 만든 뒤 성장·노화 모델로 나이만큼 진행 (초기 리그를 장기 정상 상태와 맞춤, v0.2.1)
- 다음 시즌: 성장·노화(나이·잠재력·출장 기회), 은퇴(34세부터 확률, 42세 필수), 드래프트 신인 입단(v0.4, 자동 보충은 48명 미만일 때만 비상용), 기록은 `career`로 보존.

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
| 3 | 핵심 야구 엔진 | **2차 구현** — 구종별 투구 선택, 타구 속도·발사각·비거리, 견제·주루사·폭투·포일, 연투 관리, 블론세이브·잔루. 남은 것: 대타·대주자·대수비, 히트앤런, 수비 시프트, 보크, 태그업 세부, 우천 취소·더블헤더 |
| 4 | 선수 시스템 | **2차 구현** — 확장 능력치, 8부위 부상·재활·재발, 코치·훈련·출전 반영 성장. v0.4: 훈련 프로그램·강도 UI, 2군 경기 기록, 성장 이력, 포지션 전환. 남은 것: 코치 변경 UI, 성격 효과 세분화, 사기 변동 |
| 5 | 구단 운영 | 대부분 — v0.3 계약·FA·트레이드·외국인·연봉·샐러리캡, v0.4 드래프트·스카우팅·신인 계약·1·2군 등록/말소, v0.5 재정·관중·스폰서·시설·코칭스태프·구단주·팬. 남은 것: 좌석 등급별 가격, 단장 해임 후 흐름 |
| 6 | 감독·전술 | v0.6 완료 — 감독·코치 인물·성향·능력, 전술 23항목·프리셋, 자동/수동 라인업·보직, 경기 중 직접 지휘, 선수단 분위기 (`docs/V0.6_REPORT.md`) |
| 7 | AI 구단 | 일부 — 라인업·로테이션·불펜·부상 대응 AI. 남은 것: 영입·방출·트레이드·전략 차별화 |
| 8 | 시즌·역사 | 대부분 — 포스트시즌·시상·통산 순위·은퇴 기록, v0.7 연도별 기록실·구단별 우승·수상/감독 경력·이적·계약 역사·명예의 전당·은퇴 데이터 압축 (`docs/V0.7_REPORT.md`). 남은 것: 단일 시즌 최고 기록, 구단별 역대 기록 화면 |
| 9 | 테스트·밸런싱 | 진행 중 — 규칙 불변식 테스트, 10시즌 장기 검증(`docs/BALANCE_REPORT.md`). 남은 것: 후반 시즌 공격력 상승 추세, 블론세이브 빈도 보정 |
| UI | 화면 개편 | v0.8 완료 — 디자인 시스템·메뉴·대시보드·중계·분석·모바일 (`docs/V0.8_REPORT.md`) |
| 10 | 배포 | 미진행 — GitHub Pages 워크플로 (저장소가 비공개라 Pages 사용 조건 확인 필요) |
