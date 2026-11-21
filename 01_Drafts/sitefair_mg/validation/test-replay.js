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
  assert.deepEqual(engine.evaluate(restored).best.gains, [52480, 18218]);
});

test('CSV cell changes actually alter the analysis', () => {
  const csv = files.template(scenario('win')).replace('B,start,09:00,HH:MM', 'B,start,8:45,HH:MM');
  const config = files.parse(csv);
  assert.equal(config.sites[1].start, 525);
  assert.deepEqual(engine.evaluate(config).best.gains, [4400, 715]);
});

test('The Gwangmyeong map survives plan import without affecting the calculation', () => {
  const payload = scenario('day');
  const restored = files.parse(files.template(payload));
  assert.deepEqual(restored, payload);
  const a = replay.vehicleRoute(0, 'in', true, restored.road.layout);
  const b = replay.vehicleRoute(1, 'in', true, restored.road.layout);
  assert.deepEqual(a[0], b[0]);
  assert.ok(a.at(-1)[0] < b.at(-1)[0]);
  assert.notDeepEqual(a[0], replay.vehicleRoute(0, 'in', true)[0]);
  assert.notDeepEqual(a[0], replay.vehicleRoute(0, 'in', false, restored.road.layout)[0]);
  const generic = structuredClone(restored);
  delete generic.road.layout;
  assert.deepEqual(engine.evaluate(restored), engine.evaluate(generic));
  restored.road.layout = 'unknown';
  assert.throws(() => engine.evaluate(restored), /배치도/);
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
      const queues = config.sites.map((site, i) => replay.sampleSite(site, option.sites[i], entry.t + 59.99 / 60).roadQueue);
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
  assert.equal(boundaries.peak, 545);
  assert.deepEqual([result.baseline.peakQueue, result.best.peakQueue], [4, 3]);
});

test('A bypass has movement but never appears in the shared queue', () => {
  const config = scenario('separate');
  const b = engine.evaluate(config).baseline.sites[1];
  const now = replay.sampleSite(config.sites[1], b, b.requests[0].passed);
  assert.equal(now.roadQueue, 0);
  assert.ok(now.movements.some(movement => movement.leg === 'in'));
});

test('Opposite-corner sites share the inbound stop line and use distinct local paths', () => {
  const a = replay.vehicleRoute(0, 'in', true);
  const b = replay.vehicleRoute(1, 'in', true);
  assert.deepEqual(a[0], b[0]);
  assert.ok(a.at(-1)[0] < a[0][0] && a.at(-1)[1] < a[0][1]);
  assert.ok(b.at(-1)[0] > b[0][0] && b.at(-1)[1] > b[0][1]);
  for (const [index, approach] of [a, b].entries()) {
    const bypass = replay.vehicleRoute(index, 'in', false);
    const exit = replay.vehicleRoute(index, 'out', true);
    assert.notDeepEqual(bypass[0], approach[0]);
    assert.deepEqual(bypass.at(-1), approach.at(-1));
    assert.deepEqual(exit[0], approach.at(-1));
    assert.ok(!exit.some(point => point[0] === a[0][0] && point[1] === a[0][1]));
  }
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

test('Replay keeps a truck still until its recorded second, then moves over its access time', () => {
  const config = scenario('win');
  const site = config.sites[0];
  const result = engine.evaluate(config).baseline.sites[0];
  const inbound = result.requests.find(event => event.leg === 'in' && event.passed !== null);
  const released = inbound.passedAt / 60;
  const before = replay.sampleSite(site, result, released - 1 / 60);
  const at = replay.sampleSite(site, result, released);
  const halfway = replay.sampleSite(site, result, (released + Math.ceil(released) + site.access) / 2);
  assert.ok(before.waiting.some(entry => entry.trip === inbound.trip));
  assert.ok(!before.movements.some(move => move.trip === inbound.trip));
  assert.equal(at.movements.find(move => move.trip === inbound.trip).progress, 0);
  assert.ok(Math.abs(halfway.movements.find(move => move.trip === inbound.trip).progress - .5) < 1e-9);
});

test('The moving icon covers equal road distance in equal time across the junction and turn', () => {
  const route = [[0, 0], [6, 0], [6, 8]];
  const positions = [0, 1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7, 1]
    .map(progress => replay.vehiclePose(route, progress));
  assert.deepEqual(positions.slice(1).map(({ x, y }, i) => Math.hypot(x - positions[i].x, y - positions[i].y)),
    [2, 2, 2, 2, 2, 2, 2]);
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

test('Both sites use the same eastbound green on the way in. Returns have no signal slot.', () => {
  const config = scenario('overlap');
  const { baseline } = engine.evaluate(config);
  for (const site of baseline.sites) {
    const inbound = site.requests.filter(event => event.leg === 'in');
    const outbound = site.requests.filter(event => event.leg === 'out');
    assert.equal(inbound.length, 8);
    assert.ok(inbound.every(event => Number.isInteger(event.slotOrder) && engine.isGreen(config.road.signal, event.passedAt)));
    assert.equal(outbound.length, 8);
    assert.ok(outbound.every(event => event.slotOrder === undefined));
  }
  assert.equal(engine.isGreen(config.road.signal, 545 * 60), false);
  assert.equal(engine.isGreen(config.road.signal, 546 * 60), true);
});

test('Older CSV and JSON plans load with the default signal, and invalid custom timing is rejected', () => {
  const config = scenario('win');
  const expected = engine.evaluate(config);
  delete config.road.signal;
  assert.deepEqual(engine.evaluate(files.parse(files.template(config))), expected);
  assert.deepEqual(engine.evaluate(JSON.parse(JSON.stringify(config))), expected);
  config.road.signal = { cycle: 60, green: 60 };
  assert.throws(() => engine.evaluate(config), /유효녹색/);
});
