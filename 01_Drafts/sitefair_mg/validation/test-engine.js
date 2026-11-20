'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const engine = require('../engine.js');
const cases = require('../data/cases.js');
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
  assert.equal(r.baseline.overlap, 84);
  assert.deepEqual(r.causes.map(s => [s.extraRoad, s.extraFinish]), [[127, 13], [109, 3]]);
  assert.deepEqual(r.baseline.sites.map(s => s.successorDelay), [6, 7]);
});

test('03: same workload is completed and costs decrease at both sites', () => {
  const r = engine.evaluate(plan('win'));
  assert.equal(r.count, 224);
  assert.equal(r.winCount, 157);
  assert.deepEqual(r.best.offsets, [0, -30]);
  assert.deepEqual(r.best.gains, [100150, 53500]);
  assert.deepEqual(r.best.sites.map(s => s.worked), [72, 48]);
  assert.deepEqual(r.best.sites.map(s => s.passages), [16, 16]);
  assert.deepEqual(r.best.sites.map(s => s.finish), [623, 604]);
  assert.deepEqual(r.best.sites.map(s => s.successorDelay), [0, 0]);
  assert.deepEqual(engine.inspect(plan('win'), [0, -15]).gains, [49000, 14900]);
});

test('04: a profitable plan is rejected because the continuous-pour gap is too long', () => {
  const config = plan('limit');
  const r = engine.evaluate(config);
  assert.equal(r.count, 224);
  assert.equal(r.validCount, 0);
  assert.equal(r.best, null);
  assert.equal(r.rejected['B 연속 타설 중단 허용시간 초과'], 224);
  const candidate = engine.inspect(config, [0, -30]);
  assert.deepEqual(candidate.gains, [100150, 53500]);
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

test('Hand calculation: one-slot FIFO, one job each, three components of B cost', () => {
  const r = engine.evaluate(singleTruckFixture());
  const [a, b] = r.baseline.sites;
  assert.deepEqual([a.requests[0].ready, a.requests[0].passed, b.requests[0].ready, b.requests[0].passed],
    [480, 480, 480, 481]);
  assert.deepEqual([a.finish, b.finish], [482, 484]);
  assert.equal(b.workIdle, 3);
  assert.deepEqual(b.cost, { truck: 1, equipment: 3, labor: 3, change: 0, total: 7 });
  assert.equal(r.causes[1].alone.finish, 483);
  assert.equal(r.causes[1].extraFinish, 1);
  assert.equal(r.causes[1].extraRoad, 1);
});

test('Final partial load, finite fleet and both travel legs conserve quantities', () => {
  const config = singleTruckFixture();
  config.sites[1].volume = 2.5;
  const site = engine.evaluate(config).baseline.sites[1];
  assert.equal(site.handled, 3);
  assert.deepEqual(site.loads.map(load => load.volume), [1, 1, .5]);
  assert.equal(site.worked, 2.5);
  assert.equal(site.passages, 6);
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
  config.sites[1].changeFixed = 200000;
  const sample = engine.inspect(config, [0, -30]);
  assert.equal(sample.valid, true);
  assert.ok(sample.gains[0] > 0 && sample.gains[1] < 0);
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

test('Known limit: the economic winner would miss an external 35-minute supply cutoff', () => {
  const r = engine.evaluate(plan('win'));
  const elapsed = site => Math.max(...site.loads.map(lot => {
    const request = site.requests.find(leg => leg.trip === lot.trip && leg.leg === 'in');
    return lot.finished - request.ready;
  }));
  assert.equal(elapsed(r.baseline.sites[1]), 32);
  assert.equal(elapsed(r.best.sites[1]), 36);
  assert.ok(elapsed(r.baseline.sites[1]) <= 35 && elapsed(r.best.sites[1]) > 35);
  assert.equal(r.best.win, true, 'elapsed lot cutoff is outside the prototype constraints');
});
