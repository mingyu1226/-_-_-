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
      id: 'day', title: '05 · 광명뉴타운 하루 작업',
      description: '광명뉴타운 4R·5R의 동시 공사 시기를 참고한 시연입니다. A 토공 288m³, B 타설 192m³, 차량 진입 64회는 가정입니다.',
      config: {
        ...base,
        source: '광명시 재정비촉진지구 현황도와 광명시의회 광이로·공사차량 관리 기록을 참고했습니다. 구역 배치와 지명은 실제이며, 공통 북행 접근부·각 현장의 진출입 경로·신호·교통수요·물량·공종 배정·배차·단가는 시연 가정입니다. 08:30–10:30 잔여 8대/시, 13:30–15:30 잔여 12대/시입니다.',
        step: 15,
        road: {
          ...base.road,
          name: '광명사거리 북행 접근부 (가정)',
          layout: 'gwangmyeong',
          bands: [
            { from: 0, to: 510, capacity: 460, background: 400 },
            { from: 510, to: 630, capacity: 460, background: 452 },
            { from: 630, to: 810, capacity: 460, background: 425 },
            { from: 810, to: 930, capacity: 460, background: 448 },
            { from: 930, to: 1440, capacity: 460, background: 415 }
          ]
        },
        sites: [
          { ...earth, name: 'A · 광명 4R', volume: 288, storage: 18, fleet: 6, interval: 10, turnaround: 36,
            start: 510, earliest: 480, predecessor: 480, latest: 1050, successor: 920, flex: 60 },
          { ...pour, name: 'B · 광명 5R', volume: 192, fleet: 6, interval: 10, turnaround: 40,
            start: 510, earliest: 480, predecessor: 480, latest: 1050, successor: 910, flex: 90 }
        ]
      }
    }
  ];
  if (typeof module !== 'undefined' && module.exports) module.exports = cases;
  else root.SiteFairCases = cases;
})(globalThis);
