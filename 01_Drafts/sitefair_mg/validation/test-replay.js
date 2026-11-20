'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const engine = require('../engine.js');
const files = require('../plan-files.js');
const replay = require('../replay.js');
const cases = require('../data/cases.js');
const scenario = id => structuredClone(cases.find(item => item.id === id).config);

test('Excel-compatible CSV restores the JSON plan and the evaluated recommendation', () => {
  const original = scenario('win');
  original.source = '현장 협의, "한글" 자료\nCSV 줄바꿈 포함';
  original.road.blocks = [{ from: 120, to: 180 }];
  const csv = files.template(original);
  assert.ok(csv.startsWith('\uFEFF구분,항목,값,단위\r\n'));
  const restored = files.parse(csv);
  assert.deepEqual(restored, original);
  assert.deepEqual(engine.evaluate(restored).best.gains, [100150, 53500]);
});

test('CSV cell changes actually alter the analysis', () => {
  const csv = files.template(scenario('win')).replace('B,start,09:00,HH:MM', 'B,start,8:45,HH:MM');
  const config = files.parse(csv);
  assert.equal(config.sites[1].start, 525);
  assert.deepEqual(engine.evaluate(config).best.gains, [51150, 43500]);
});

test('CSV refuses missing, malformed, and duplicate inputs', () => {
  const csv = files.template(scenario('win'));
  assert.throws(() => files.parse(csv.replace('B,start,09:00,HH:MM', 'B,start,,HH:MM')), /start 값이 비어/);
  assert.throws(() => files.parse(csv.replace('B,start,09:00,HH:MM', 'B,start,09:65,HH:MM')), /HH:MM/);
  assert.throws(() => files.parse(csv + 'B,start,10:00,HH:MM'), /중복/);
  assert.throws(() => files.parse(csv + 'B,start,"10:00,HH:MM'), /닫히지 않은/);
});

test('Replay and engine show the same queue and completed work', () => {
  const config = scenario('win');
  const result = engine.evaluate(config);
  for (const option of [result.baseline, result.best]) {
    for (const entry of option.trace) {
      const queues = config.sites.map((site, i) => replay.sampleSite(site, option.sites[i], entry.t).roadQueue);
      assert.deepEqual(queues, [entry.a, entry.b], 'queue at minute ' + entry.t);
    }
    for (const [i, site] of option.sites.entries()) {
      const last = replay.sampleSite(config.sites[i], site, site.finish);
      assert.equal(last.worked, site.worked);
      assert.equal(last.handled, site.handled);
      assert.equal(last.phase, 'done');
    }
  }
  const boundaries = replay.simulationBounds(result.baseline, result.best);
  assert.equal(boundaries.peak, 615);
  assert.equal(replay.sampleSite(config.sites[0], result.baseline.sites[0], boundaries.peak).phase, 'paused');
  assert.equal(replay.sampleSite(config.sites[0], result.best.sites[0], boundaries.peak).phase, 'working');
});

test('A bypass has movement but never appears in the shared queue', () => {
  const config = scenario('separate');
  const b = engine.evaluate(config).baseline.sites[1];
  const now = replay.sampleSite(config.sites[1], b, b.requests[0].passed);
  assert.equal(now.roadQueue, 0);
  assert.ok(now.movements.some(movement => movement.leg === 'in'));
});

test('The replay spans midnight for an incomplete plan without inventing work', () => {
  const config = scenario('overlap');
  config.road.bands = [{ from: 0, to: 1440, capacity: 200, background: 201 }];
  const result = engine.evaluate(config);
  assert.equal(replay.simulationBounds(result.baseline, null).end, 1440);
  const last = replay.sampleSite(config.sites[1], result.baseline.sites[1], 1440);
  assert.equal(last.worked, 0);
  assert.equal(last.phase, 'unfinished');
  assert.equal(last.roadQueue, 4);
});

test('Between-minute motion is interpolated while work and queue stay on engine minutes', () => {
  const config = scenario('win');
  const result = engine.evaluate(config).baseline.sites[0];
  const inbound = result.requests.find(event => event.leg === 'in' && event.passed !== null);
  const before = replay.sampleSite(config.sites[0], result, inbound.passed);
  const between = replay.sampleSite(config.sites[0], result, inbound.passed + .5);
  assert.equal(between.phase, before.phase);
  assert.equal(between.worked, before.worked);
  assert.equal(between.roadQueue, before.roadQueue);
  assert.equal(between.movements.find(move => move.trip === inbound.trip).progress, .5 / config.sites[0].access);
});

test('Playback multipliers advance from the current position and clamp at the end', () => {
  const { advancePlayback } = replay;
  assert.deepEqual([0.5, 1, 1.5, 2].map(rate => advancePlayback(500, 1000, rate, 646)),
    [503, 506, 509, 512]);
  assert.equal(advancePlayback(645, 1000, 2, 646), 646);
});

test('Illustrated traffic depends only on the background demand and shared time', () => {
  const { backgroundTraffic } = replay;
  assert.deepEqual(backgroundTraffic(0, 530), []);
  assert.ok(backgroundTraffic(40, 530).every(vehicle => vehicle.kind === 'car'));
  const traffic = backgroundTraffic(340, 530);
  assert.ok(traffic.some(vehicle => vehicle.kind === 'bus'));
  assert.deepEqual(backgroundTraffic(340, 530), traffic);
  assert.notDeepEqual(backgroundTraffic(340, 531), traffic);
});

test('Opposite approaches use a single replay lane in the recorded discharge order', () => {
  const config = scenario('overlap');
  const { baseline } = engine.evaluate(config);
  const peakSamples = config.sites.map((site, i) => replay.sampleSite(site, baseline.sites[i], 615));
  const peak = replay.gateTraffic(peakSamples, 615);
  assert.equal(peak.waiting.eastbound.length + peak.waiting.westbound.length, 5);
  assert.equal(peak.passages.length, 0);
  assert.equal(peak.crossing, null);

  config.road.bands = [{ from: 0, to: 1440, capacity: 120, background: 0 }];
  const wide = engine.evaluate(config).baseline;
  const samples = config.sites.map((site, i) => replay.sampleSite(site, wide.sites[i], 530));
  assert.deepEqual(replay.gateTraffic(samples, 530).passages.map(p => [p.site, p.direction, p.slotOrder]),
    [[0, -1, 0], [1, 1, 1]]);
  assert.equal(replay.gateTraffic(samples, 530.125).crossing.direction, -1);
  assert.equal(replay.gateTraffic(samples, 530.375).crossing.direction, 1);
  assert.equal(replay.gateTraffic(samples, 530.75).crossing, null);
});
