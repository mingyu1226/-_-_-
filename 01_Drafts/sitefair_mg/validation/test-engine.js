'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const engine = require('../engine.js');
const cases = require('../data/cases.js');
const { parseAIResponse } = require('../plan-files.js');
const sampleAI = require('./ai-sample.json');
const plan = id => structuredClone(cases.find(item => item.id === id).config);

test('01: same hours on separate routes yield zero cross-site effects', () => {
  const r = engine.evaluate(plan('separate'));
  assert.equal(r.baseline.overlap, 0);
  assert.equal(r.baseline.sites[1].passages, 0);
  assert.deepEqual(r.causes.map(s => [s.extraRoad, s.extraFinish, s.extraIdle]), [[0, 0, 0], [0, 0, 0]]);
});

test('02: shared road increases transport and work delay by different amounts', () => {
  const r = engine.evaluate(plan('overlap'));
  assert.equal(r.baseline.overlap, 85);
  assert.deepEqual(r.causes.map(s => [Math.round(s.extraRoad * 10) / 10, s.extraFinish]), [[89.1, 12], [83.8, 4]]);
  assert.deepEqual(r.baseline.sites.map(s => s.successorDelay), [5, 8]);
});

test('03: same workload is completed and costs decrease at both sites', () => {
  const r = engine.evaluate(plan('win'));
  assert.equal(r.count, 224);
  assert.equal(r.winCount, 109);
  assert.deepEqual(r.best.offsets, [-10, 0]);
  assert.deepEqual(r.best.gains, [52480, 18218]);
  assert.deepEqual(r.best.sites.map(s => s.worked), [72, 48]);
  assert.deepEqual(r.best.sites.map(s => s.passages), [8, 8]);
  assert.deepEqual(r.best.sites.map(s => s.finish), [613, 634]);
  assert.deepEqual(r.best.sites.map(s => s.successorDelay), [0, 4]);
  assert.deepEqual(engine.inspect(plan('win'), [0, -15]).gains, [48420, 7218]);
});

test('04: a profitable plan is rejected because the continuous-pour gap is too long', () => {
  const config = plan('limit');
  const r = engine.evaluate(config);
  assert.equal(r.count, 224);
  assert.equal(r.validCount, 0);
  assert.equal(r.best, null);
  assert.equal(r.rejected['B 연속 타설 중단 허용시간 초과'], 224);
  const candidate = engine.inspect(config, [-10, 0]);
  assert.deepEqual(candidate.gains, [52480, 18218]);
  assert.equal(candidate.sites[1].maxGap, 2);
  assert.equal(candidate.valid, false);
});

function singleTruckFixture() {
  const config = plan('overlap');
  config.road.bands = [{ from: 0, to: 1440, capacity: 60, background: 0 }];
  config.sites = config.sites.map(site => ({
    ...site, start: 480, volume: 1, payload: 1, storage: 1, rate: 60,
    lead: 0, access: 1, handling: 1, turnaround: 1, fleet: 1,
    truckRate: 60, equipmentRate: 60, laborRate: 60
  }));
  return config;
}

test('Hand calculation: two green-only slots per 120 s, FIFO, B cost components', () => {
  const r = engine.evaluate(singleTruckFixture());
  const [a, b] = r.baseline.sites;
  assert.deepEqual([a.requests[0].ready, a.requests[0].passedAt, b.requests[0].ready, b.requests[0].passedAt],
    [480, 28822, 480, 28844]);
  assert.deepEqual([a.finish, b.finish], [483, 484]);
  assert.equal(b.workIdle, 3);
  assert.deepEqual(b.cost, { truck: 44 / 60, equipment: 3, labor: 3, change: 0, total: 7 });
  assert.equal(r.causes[1].alone.finish, 484);
  assert.equal(r.causes[1].extraFinish, 0);
  assert.equal(r.causes[1].extraRoad, 22 / 60);
});

test('Final partial load, finite fleet and both travel legs conserve quantities', () => {
  const config = singleTruckFixture();
  config.sites[1].volume = 2.5;
  const site = engine.evaluate(config).baseline.sites[1];
  assert.equal(site.handled, 3);
  assert.deepEqual(site.loads.map(load => load.volume), [1, 1, .5]);
  assert.equal(site.worked, 2.5);
  assert.equal(site.passages, 3);
  for (const trip of [2, 3]) {
    const previous = site.requests.find(leg => leg.trip === trip - 1 && leg.leg === 'out');
    const next = site.requests.find(leg => leg.trip === trip && leg.leg === 'in');
    assert.ok(next.ready >= previous.passed + 1, 'vehicle cannot be reused before it returns');
  }
});

test('Road closure and predecessor are respected by direct candidate verification', () => {
  const config = plan('win');
  config.road.blocks = [{ from: 490, to: 540 }];
  config.sites[1].predecessor = 515;
  const r = engine.inspect(config, [0, -30]);
  assert.ok(r.sites[1].reasons.includes('선행공정 또는 작업 시작 제한'));
  assert.ok(r.sites[1].reasons.includes('공사차량 통행 제한시간 위반'));
  assert.equal(r.win, false);
  assert.throws(() => engine.inspect(config, [0, -50]), /변경 허용 범위/);
});

test('Oversaturated road yields incomplete work and no fabricated economic comparison', () => {
  const config = plan('overlap');
  config.road.bands = [{ from: 0, to: 1440, capacity: 200, background: 201 }];
  const r = engine.evaluate(config);
  assert.deepEqual(r.baseline.sites.map(s => [s.finish, s.cost.total]), [[null, null], [null, null]]);
  assert.deepEqual(r.causes.map(s => [s.extraRoad, s.extraFinish]), [[null, null], [null, null]]);
});

test('Constant residual capacity is invariant to splitting a time band', () => {
  const config = singleTruckFixture();
  const whole = engine.evaluate(config);
  config.road.bands = [{ from: 0, to: 481, capacity: 60, background: 0 }, { from: 481, to: 1440, capacity: 60, background: 0 }];
  const split = engine.evaluate(config);
  assert.deepEqual(split.baseline, whole.baseline);
  for (const band of config.road.bands) band.capacity = 40;
  const splitFractional = engine.evaluate(config);
  config.road.bands = [{ from: 0, to: 1440, capacity: 40, background: 0 }];
  assert.deepEqual(engine.evaluate(config).baseline, splitFractional.baseline);
});

test('High change cost and one-sided loss are never recommended as mutual gains', () => {
  const config = plan('win');
  config.sites[0].changeFixed = 200000;
  const sample = engine.inspect(config, [-10, 0]);
  assert.equal(sample.valid, true);
  assert.ok(sample.gains[0] < 0 && sample.gains[1] > 0);
  assert.equal(sample.win, false);
  for (const candidate of engine.evaluate(config).wins) {
    assert.ok(candidate.gains.every(gain => gain >= 0));
  }
});

test('Invalid storage and inconsistent demand intervals are rejected', () => {
  const config = plan('win');
  config.sites[1].storage = 2;
  assert.throws(() => engine.evaluate(config), /완충량/);
  config.road.bands[1].from++;
  assert.throws(() => engine.evaluate(config), /시간순/);
});

test('ChatGPT output is re-evaluated under each case, not trusted as a calculation', () => {
  const accepted = sampleAI.proposals.map(p => engine.inspect(plan('win'), [p.a, p.b]));
  const rejected = sampleAI.proposals.map(p => engine.inspect(plan('limit'), [p.a, p.b]));
  assert.ok(accepted.every(p => p.win));
  assert.ok(rejected.every(p => !p.valid && !p.win));
});

test('AI paste accepts plain JSON, fenced answers and surrounding explanations', () => {
  const response = structuredClone(sampleAI);
  response.proposals[0].reason = '시간 {기준}과 "현장별 조건"을 사용합니다.';
  const json = JSON.stringify(response, null, 2);
  for (const text of [json, '\uFEFF```json\n' + json + '\n```', '답변입니다.\n\n```json\n' + json + '\n```\n\n협의 후 확정하세요.', '조정안\n' + json + '\n검토 바랍니다.']) {
    assert.deepEqual(parseAIResponse(text), response);
  }
  const minimal = { proposals: [{ a: 0, b: -15, reason: '교차로 혼잡을 피합니다.' }] };
  assert.deepEqual(parseAIResponse(JSON.stringify(minimal)), { ...minimal, missing: [], memo: '' });
  assert.equal(parseAIResponse(JSON.stringify({ ...response, memo: '' })).memo, '');
});

test('AI paste rejects truncated, ambiguous and invalid proposals instead of applying them', () => {
  const raw = JSON.stringify(sampleAI);
  assert.throws(() => parseAIResponse('설명\n' + raw.slice(0, -1)), /JSON을 찾을 수 없습니다/);
  assert.throws(() => parseAIResponse(raw + '\n' + raw), /여러 개/);
  assert.throws(() => parseAIResponse('{"proposals":[{"a":"-10","b":0,"reason":"배차 조율"}]}'), /정수 분/);
  assert.throws(() => parseAIResponse(''), /답변을 붙여넣거나/);
});

test('Lower general traffic demand reduces queueing with the same work plan', () => {
  const config = plan('win');
  const busy = engine.evaluate(config).baseline;
  config.road.bands.forEach(band => { band.background = 350; });
  const lighter = engine.evaluate(config).baseline;
  assert.deepEqual(lighter.sites.map(site => site.worked), busy.sites.map(site => site.worked));
  for (const [i, site] of lighter.sites.entries()) assert.ok(site.roadWait < busy.sites[i].roadWait);
});

test('05: both schedules complete 210 inbound trips and preserve work volume', () => {
  const { baseline, best, causes } = engine.evaluate(plan('day'));
  assert.deepEqual(causes.map(site => site.extraFinish), [16, 31]);
  assert.deepEqual(best.offsets, [120, -90]);
  for (const result of [baseline, best]) {
    assert.deepEqual(result.sites.map(site => site.passages), [90, 120]);
    assert.deepEqual(result.sites.map(site => site.worked), [810, 720]);
  }
  assert.deepEqual(baseline.sites.map(site => site.finish), [859, 1141]);
  assert.deepEqual(best.sites.map(site => site.finish), [963, 1021]);
  assert.deepEqual(best.sites.map(site => site.successorDelay), [0, 0]);
  assert.deepEqual(best.gains, [1046680, 3029516]);
});

test('05: additional spare road capacity removes the cross-site delay and makes the fixed shift uneconomic', () => {
  const config = plan('day');
  config.road.bands[1].background = config.road.bands[1].capacity - 27;
  const result = engine.evaluate(config);
  const fixedShift = engine.inspect(config, [120, -90]);
  assert.deepEqual(result.baseline.sites.map(site => site.worked), [810, 720]);
  assert.deepEqual(result.causes.map(site => site.extraFinish), [0, 0]);
  assert.equal(result.winCount, 0);
  assert.equal(result.best, null);
  assert.deepEqual(fixedShift.gains, [-25620, -15578]);
  assert.equal(fixedShift.win, false);
});

test('Three presentation CSVs preserve their distinct problems and verified solutions', () => {
  const { parse, template } = require('../plan-files.js');
  const expected = {
    day: [51, 0, [120, -90], 4076196],
    'pour-gap': [15, 3, [120, -75], 2679515],
    'school-window': [14, 0, [90, 45], 3595569]
  };
  const demos = cases.filter(sample => sample.demo);
  assert.deepEqual(demos.map(sample => sample.id), Object.keys(expected));
  for (const { id, demo, config } of demos) {
    const imported = parse(template(config));
    assert.deepEqual(imported, config);
    const { baseline, best } = engine.evaluate(imported);
    assert.ok(best?.valid && best.bothGain && best.win, id);
    assert.deepEqual([demo.value(baseline), demo.value(best), best.offsets,
      best.gains.reduce((sum, gain) => sum + gain, 0)], expected[id], id);
    assert.deepEqual(best.sites.map(site => site.passages), baseline.sites.map(site => site.passages), id);
    assert.equal(demo.solved(baseline, best, imported), true, id);
    assert.deepEqual(best.sites.map(site => site.worked), config.sites.map(site => site.volume), id);
    if (id !== 'day') assert.ok(baseline.sites.some(site => site.reasons.length));
    if (id === 'pour-gap') assert.deepEqual([baseline.sites[1].finish, best.sites[1].finish], [1141, 1035]);
    if (id === 'school-window') assert.ok(best.sites[1].finish > baseline.sites[1].finish);
  }
});
