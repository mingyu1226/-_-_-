// Values are illustrative. The references support the input structure and plausibility,
// while every numerical value used in computation is scenario-specific and assumed.
(function (root) {
  'use strict';

  const earth = {
    id: 'A', name: 'A현장', kind: 'earth', shared: true, volume: 72, payload: 9, rate: 54, storage: 9,
    fleet: 4, interval: 5, lead: 10, access: 3, handling: 3, turnaround: 14,
    start: 540, earliest: 480, predecessor: 480, latest: 750, successor: 630, flex: 35,
    truckRate: 72000, equipmentRate: 105000, laborRate: 54000, changeFixed: 6000, changeRate: 12000
  };
  const pour = {
    id: 'B', name: 'B현장', kind: 'pour', shared: true, volume: 48, payload: 6, rate: 36, storage: 6,
    fleet: 4, interval: 5, lead: 10, access: 3, handling: 2, turnaround: 14,
    start: 540, earliest: 480, predecessor: 480, latest: 750, successor: 630, flex: 35,
    truckRate: 78000, equipmentRate: 110000, laborRate: 96000, changeFixed: 8000, changeRate: 12000,
    maxGap: 20
  };
  const bands = [
    { from: 0, to: 540, capacity: 460, background: 400 },
    { from: 540, to: 645, capacity: 460, background: 452 },
    { from: 645, to: 1440, capacity: 460, background: 400 }
  ];
  const base = {
    provenance: 'assumed',
    source: 'LH 고덕국제화계획지구의 교차로·단지 진출입 교통조사를 참고한 국내 가상 주거지입니다. 09:00–10:45 동향 접근부 가용량 8대/시는 혼잡 민감도를 보여주기 위한 가정입니다. 신호·수요·공정·비용은 모두 가상 입력입니다.',
    step: 5,
    road: { name: '지구 진입교차로 동향', signal: { cycle: 120, green: 45 }, bands, blocks: [] },
    sites: [earth, pour]
  };
  const exampleSource = '광명 4R·5R의 위치 관계와 성남 재개발 현장의 하루 평균 레미콘 720m³·회당 6m³ 사례(연합뉴스, 2022-11-30)를 참고한 가상 계획입니다. 배차·교통수요·단가는 시연 가정입니다.';
  const demonstration = {
    ...base,
    step: 15,
    road: { ...base.road, name: '광명사거리 북행 접근부 (가정)', layout: 'gwangmyeong' }
  };
  const haul = {
    ...earth, name: 'A · 광명 4R', volume: 810, rate: 135, storage: 27,
    fleet: 26, interval: 4, lead: 15, turnaround: 70, handling: 3,
    start: 480, earliest: 420, predecessor: 420, latest: 1140, successor: 1020, flex: 120
  };
  const concrete = {
    ...pour, name: 'B · 광명 5R', volume: 720, rate: 72, storage: 12,
    fleet: 23, interval: 5, lead: 15, turnaround: 80, handling: 4,
    start: 510, earliest: 420, predecessor: 420, latest: 1170, successor: 1090, flex: 90,
    maxGap: 40
  };
  function roadBands(from, to, spare) {
    return [{ from: 0, to: from, capacity: 460, background: 405 },
      { from, to, capacity: 460, background: 460 - spare },
      { from: to, to: 1440, capacity: 460, background: 418 }];
  }
  const cases = [
    {
      id: 'separate', title: '01 · 별도 경로 대조',
      description: '작업 시간이 같아도 B현장이 별도 경로를 사용하면 서로의 추가 지연은 0입니다.',
      config: { ...base, sites: [{ ...earth, flex: 0 }, { ...pour, shared: false, flex: 0 }] }
    },
    {
      id: 'overlap', title: '02 · 중첩 영향',
      description: 'A의 공차 덤프와 B의 레미콘이 같은 동향 신호교차로를 이용합니다. 반대편 차로와 각 현장의 출입구는 따로 운영됩니다.',
      config: { ...base, sites: [{ ...earth, flex: 0 }, { ...pour, flex: 0 }] }
    },
    {
      id: 'win', title: '03 · 상호이익 조율',
      description: '같은 물량과 차량으로 시작·배차 시각을 움직여 양측이 비용을 줄이는지 확인합니다.',
      config: base
    },
    {
      id: 'limit', title: '04 · 검증 실패 사례',
      description: 'B현장의 연속 타설 허용시간을 1분으로 가정합니다. 비용만 보고 채택하면 중단 제약을 놓칠 수 있습니다.',
      config: { ...base, sites: [{ ...earth }, { ...pour, maxGap: 1 }] }
    },
    {
      id: 'day', title: '05 · 집중 반입일의 교차로 중첩',
      demo: {
        name: '같은 교차로에서 공정이 밀려요',
        context: '출근 혼잡에 토사 반출과 레미콘 반입이 겹쳐 B의 후속공정이 밀립니다.',
        focus: 'B현장 후속공정 지연', unit: '분',
        value: scenario => scenario.sites[1].successorDelay,
        extra: {
          label: '최대 진입 대기', unit: '대',
          value: scenario => scenario.peakQueue
        },
        goal: 'B의 타설을 후속공정 기준인 18:10 전에 마치고, 교차로 대기와 모형 비용을 줄입니다.',
        solved: (baseline, adjusted) => adjusted.peakQueue < baseline.peakQueue && adjusted.sites[1].successorDelay === 0,
        sensitivity: { band: 1, spare: [12, 17, 22, 27] },
        file: 'sitefair-01-intersection.csv'
      },
      description: 'A 토사 810m³, B 레미콘 720m³의 집중 반입일입니다. 진입 210회와 혼잡시간의 도로 여유 17대/시를 가정했습니다.',
      config: {
        ...demonstration,
        source: exampleSource + ' 08:00–10:00의 잔여용량 17대/시와 B의 후속공정 기준 18:10은 시연 가정입니다.',
        road: { ...demonstration.road, bands: roadBands(480, 600, 17) },
        sites: [haul, concrete]
      }
    },
    {
      id: 'pour-gap', title: '06 · 집중 타설일의 공급 공백',
      description: 'B현장 720m³ 타설 중 도로 여유가 75분간 크게 줄어드는 경우입니다. 타설 중 공급 공백의 시연 관리 기준은 10분입니다.',
      demo: {
        name: '큰 타설 중 레미콘이 끊겨요',
        context: '타설을 시작했는데 09:00부터 교차로 여유가 줄면서 후속 레미콘이 밀립니다.',
        focus: '타설 중 최장 공급 중단', unit: '분',
        value: scenario => scenario.sites[1].maxGap,
        extra: {
          label: 'B현장 작업 대기 환산', unit: '분',
          value: scenario => scenario.sites[1].workIdle
        },
        goal: '타설 중 공급 중단을 10분 이내로 줄입니다. 10분은 이 사례에서 정한 관리 기준입니다.',
        solved: (_, adjusted, config) => adjusted.sites[1].maxGap <= config.sites[1].maxGap,
        jumpLabel: '공급 중단 장면',
        jumpTo: baseline => {
          const site = baseline.sites[1];
          let stopped = 0;
          for (const frame of site.frames) {
            stopped = frame.phase === 'paused' && frame.t > site.firstWork ? stopped + 1 : 0;
            if (site.maxGap && stopped === site.maxGap) return frame.t;
          }
        },
        file: 'sitefair-02-concrete.csv'
      },
      config: {
        ...demonstration,
        source: exampleSource + ' 09:00–10:15 잔여용량 9대/시와 공급 중단 관리 기준 10분은 피크 혼잡 시연 가정입니다.',
        road: { ...demonstration.road, bands: roadBands(540, 615, 9) },
        sites: [{ ...haul, volume: 675, start: 510 },
          { ...concrete, start: 495, fleet: 22, successor: 1130, flex: 120, maxGap: 10 }]
      }
    },
    {
      id: 'school-window', title: '07 · 등교 시간과 집중 반입',
      description: '08:15–09:00 등교 시간에 대상 접근부를 피해 두 현장이 같은 물량을 처리하는 사례입니다.',
      demo: {
        name: '공사차량이 등교 시간에 겹쳐요',
        context: '두 현장의 아침 반입이 겹쳐 등교 시간과 충돌합니다.',
        focus: '제한시간 내 공사차량 통과', unit: '회',
        value: scenario => scenario.sites.reduce((total, site) => total + site.blockedPassages, 0),
        goal: '시연용 협의 시간인 08:15–09:00의 공사차량 통과를 0회로 줄입니다.',
        solved: (_, adjusted) => adjusted.sites.every(site => site.blockedPassages === 0),
        jumpLabel: '제한시간 통과 장면',
        jumpTo: (baseline, config) => {
          const restricted = baseline.sites.flatMap(site => site.requests).filter(request =>
            request.leg === 'in' && request.passed !== null &&
            config.road.blocks.some(block => request.passed >= block.from && request.passed < block.to));
          if (restricted.length) return Math.min(...restricted.map(request => request.passedAt)) / 60;
        },
        file: 'sitefair-03-school-zone.csv'
      },
      config: {
        ...demonstration,
        source: exampleSource + ' 08:15–09:00의 제한과 08:00–10:00의 잔여용량 18대/시는 시연 가정입니다.',
        road: {
          ...demonstration.road,
          blocks: [{ from: 495, to: 540 }],
          bands: roadBands(480, 600, 18)
        },
        sites: [{ ...haul, start: 510 },
          { ...concrete, volume: 600, successor: 1095, flex: 120 }]
      }
    }
  ];
  if (typeof module !== 'undefined' && module.exports) module.exports = cases;
  else root.SiteFairCases = cases;
})(globalThis);
