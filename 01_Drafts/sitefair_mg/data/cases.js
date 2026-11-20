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
    { from: 0, to: 555, capacity: 340, background: 300 },
    { from: 555, to: 655, capacity: 340, background: 325 },
    { from: 655, to: 1440, capacity: 340, background: 300 }
  ];
  const base = {
    provenance: 'assumed',
    source: '가상 인접 현장. 환경분쟁조정사례집 제32집(PDF 379쪽)의 차종·일평균 운행 규모와 TfL 물류계획 지침의 항목 구성을 참고했습니다. 이 사례의 도로·작업·배차·비용·시각은 모두 시나리오 가정입니다.',
    step: 5,
    road: { name: '공용 1차로 진입점', bands, blocks: [] },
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
      description: '토사 반출과 레미콘 반입이 교행이 제한된 공용 1차로에서 겹칩니다. 각 현장의 단독 운영 결과와 비교합니다.',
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
    }
  ];
  if (typeof module !== 'undefined' && module.exports) module.exports = cases;
  else root.SiteFairCases = cases;
})(globalThis);
