// The same deterministic engine runs in the browser and in the Node verification script.
(function (root) {
  'use strict';

  const DAY = 1440;
  const EPS = 1e-8;
  const defaultSignal = Object.freeze({ cycle: 120, green: 45 });
  const signalFor = road => road.signal ?? defaultSignal;
  const isGreen = (signal, second) => second % signal.cycle < signal.green;
  const modeledApproach = request => request.state.site.shared && request.leg === 'in';
  const fieldLimits = {
    volume: [0.1, 30000], payload: [0.1, 100], rate: [0.1, 2000], storage: [0.1, 30000],
    fleet: [1, 60, true], interval: [1, 180, true], lead: [0, 180, true],
    access: [1, 120, true], handling: [1, 120, true], turnaround: [1, 240, true],
    start: [0, 1439, true], earliest: [0, 1439, true], predecessor: [0, 1439, true],
    latest: [1, 1440, true], successor: [1, 1440, true], flex: [0, 180, true],
    truckRate: [0, 10000000], equipmentRate: [0, 10000000], laborRate: [0, 10000000],
    changeFixed: [0, 10000000], changeRate: [0, 10000000],
    maxGap: [0, 240, true]
  };

  function numeric(value, [low, high, integer], name) {
    if (!Number.isFinite(value) || value < low || value > high || (integer && !Number.isInteger(value))) {
      throw new Error(name + ' 입력 범위는 ' + low + '–' + high + (integer ? ' (정수)' : '') + '입니다.');
    }
  }

  function validate(config) {
    if (!config || typeof config !== 'object' || !config.road || !Array.isArray(config.sites) || config.sites.length !== 2) {
      throw new Error('도로 설정과 A·B 현장 두 곳이 필요합니다.');
    }
    if (!['actual', 'estimated', 'assumed'].includes(config.provenance) ||
        typeof config.source !== 'string' || !config.source.trim() || config.source.length > 1500) {
      throw new Error('데이터 구분과 출처·가정 설명(최대 1,500자)을 입력하세요.');
    }
    numeric(config.step, [5, 60, true], '탐색 간격');
    const road = config.road;
    if (road.layout !== undefined && !['generic', 'gwangmyeong'].includes(road.layout)) {
      throw new Error('배치도는 generic 또는 gwangmyeong을 선택하세요.');
    }
    if (typeof road.name !== 'string' || !road.name.trim() || road.name.length > 80 ||
        !Array.isArray(road.bands) || road.bands.length < 1 || road.bands.length > 10 ||
        !Array.isArray(road.blocks) || road.blocks.length > 5) {
      throw new Error('공유 구간 이름, 용량 시간대 1–10개, 제한시간 최대 5개를 입력하세요.');
    }
    const signal = signalFor(road);
    numeric(signal.cycle, [30, 300, true], '신호 주기(초)');
    numeric(signal.green, [5, signal.cycle - 5, true], '접근부 유효녹색(초)');
    let boundary = 0;
    for (const band of road.bands) {
      if (!band || band.from !== boundary) throw new Error('용량 시간대는 00:00부터 빠짐없이 시간순으로 이어져야 합니다.');
      numeric(band.to, [band.from + 1, DAY, true], '도로 시간대 종료');
      numeric(band.capacity, [0, 5000, true], '도로 총 용량');
      numeric(band.background, [0, 5000, true], '일반 교통수요');
      boundary = band.to;
    }
    if (boundary !== DAY) throw new Error('마지막 도로 용량 시간대는 24:00에 끝나야 합니다.');
    for (const block of road.blocks) {
      if (!block) throw new Error('제한시간 입력을 확인하세요.');
      numeric(block.from, [0, DAY - 1, true], '제한 시작');
      numeric(block.to, [block.from + 1, DAY, true], '제한 종료');
    }
    config.sites.forEach((site, index) => {
      const id = index === 0 ? 'A' : 'B';
      const kind = index === 0 ? 'earth' : 'pour';
      if (!site || site.id !== id || site.kind !== kind || typeof site.name !== 'string' ||
          !site.name.trim() || site.name.length > 80 || typeof site.shared !== 'boolean') {
        throw new Error(id + ' 현장 기본정보를 확인하세요.');
      }
      for (const [key, limits] of Object.entries(fieldLimits)) {
        if (key !== 'maxGap' || kind === 'pour') numeric(site[key], limits, id + ' ' + key);
      }
      if (site.storage + EPS < Math.min(site.payload, site.volume)) {
        throw new Error(id + ' 현장 완충량은 최대 1회분 이상이어야 합니다.');
      }
      if (Math.ceil(site.volume / site.payload - EPS) > 240) {
        throw new Error(id + ' 현장의 필요 운송은 최대 240회입니다.');
      }
      if (site.earliest >= site.latest || site.successor < site.start) {
        throw new Error(id + ' 현장의 작업 가능시간 또는 후속공정 기준시각을 확인하세요.');
      }
    });
    return config;
  }

  function prepareRoad(road) {
    const slots = Array.from({ length: DAY }, () => []);
    const blocked = new Uint8Array(DAY);
    const signal = signalFor(road);
    const creditPerPass = 3600 * signal.green;
    let remaining = 0;
    for (const band of road.bands) {
      const creditPerGreenSecond = Math.max(0, band.capacity - band.background) * signal.cycle;
      if (creditPerGreenSecond === 0) continue;
      for (let second = band.from * 60; second < band.to * 60; second++) {
        if (!isGreen(signal, second)) continue;
        remaining += creditPerGreenSecond;
        while (remaining >= creditPerPass) {
          slots[Math.floor(second / 60)].push(second % 60);
          remaining -= creditPerPass;
        }
      }
    }
    for (const block of road.blocks) blocked.fill(1, block.from, block.to);
    return { slots, blocked };
  }

  function stateFor(site, offset, details) {
    const start = site.start + offset;
    const trips = Math.ceil(site.volume / site.payload - EPS);
    return {
      site, offset, start, trips, dispatched: 0, handled: 0,
      stock: 0, worked: 0, firstWork: null, workEnd: null, finish: null,
      maxGap: 0, gap: 0, workIdle: 0, roadWait: 0, gateWait: 0,
      passages: 0, blockedPassages: 0,
      fleet: Array.from({ length: site.fleet }, (_, id) => ({ id, available: 0 })),
      arrivals: [], afterGate: [], gate: [], inService: null,
      requests: details ? [] : null, loads: details ? [] : null, frames: details ? [] : null
    };
  }

  function createRequest(state, job, leg, t) {
    // The restriction concerns modeled times of passage through the controlled point.
    const record = state.requests ? { trip: job.id, truck: job.truck.id + 1, leg, ready: t, passed: null } : null;
    if (record) {
      state.requests.push(record);
      if (leg === 'in') job.inbound = record;
    }
    return { state, job, leg, ready: t, record };
  }

  function pass(request, t, road, slotSecond, slotOrder) {
    const { state, job, leg, ready, record } = request;
    const second = slotSecond ?? 0;
    if (record) {
      record.passed = t;
      record.passedAt = t * 60 + second;
      if (slotOrder !== undefined) record.slotOrder = slotOrder;
    }
    if (modeledApproach(request)) {
      state.passages++;
      if (road.blocked[t]) state.blockedPassages++;
      state.roadWait += t - ready + second / 60;
    }
    if (leg === 'in') {
      // Work and gate events use whole minutes, so arrival is never served early.
      state.arrivals.push({ t: t + state.site.access + Number(second > 0), job });
    } else {
      job.truck.available = t + state.site.turnaround;
    }
  }

  function advanceSite(state, t, requests) {
    const { site, start } = state;
    const earth = site.kind === 'earth';

    while (state.arrivals.length && state.arrivals[0].t <= t) {
      const arrival = state.arrivals.shift();
      state.gate.push(arrival);
    }
    if (state.inService?.t === t) {
      const { job } = state.inService;
      if (!earth) state.stock += job.load;
      state.handled++;
      state.loads?.push({ trip: job.id, truck: job.truck.id + 1, finished: t, volume: job.load });
      state.afterGate.push({ t: t + site.access, job });
      state.inService = null;
    }
    while (state.afterGate.length && state.afterGate[0].t <= t) {
      requests.push(createRequest(state, state.afterGate.shift().job, 'out', t));
    }

    if (state.gate.length && !state.inService) {
      const { t: arrival, job } = state.gate[0];
      const canHandle = earth
        ? state.stock + EPS >= job.load
        : site.storage - state.stock + EPS >= job.load;
      if (canHandle) {
        state.gate.shift();
        if (job.inbound) job.inbound.serviceStart = t;
        state.gateWait += t - arrival;
        if (earth) state.stock = Math.max(0, state.stock - job.load);
        state.inService = { t: t + site.handling, job };
      }
    }

    const wasFinished = state.finish !== null;
    let phase = t < start ? 'scheduled' : state.workEnd === null ? 'unfinished' : 'handling';
    if (t >= start && t < DAY && state.workEnd === null) {
      const target = Math.min(site.volume - state.worked, site.rate / 60);
      const available = earth ? site.storage - state.stock : state.stock;
      const worked = Math.min(target, Math.max(0, available));
      phase = worked <= EPS ? 'paused' : target - worked > EPS ? 'reduced' : 'working';
      if (target - worked > EPS) state.workIdle += (target - worked) / (site.rate / 60);
      if (worked > EPS) {
        state.firstWork ??= t;
        state.gap = 0;
        state.worked += worked;
        state.stock = Math.max(0, state.stock + (earth ? worked : -worked));
      } else if (state.firstWork !== null) {
        state.gap++;
        state.maxGap = Math.max(state.maxGap, state.gap);
      }
      if (site.volume - state.worked < EPS) {
        state.worked = site.volume;
        state.workEnd = t + 1;
      }
    }
    if (state.workEnd !== null && t >= state.workEnd && state.handled === state.trips && state.finish === null) {
      state.finish = t;
    }
    if (state.frames && !wasFinished) {
      if (state.finish !== null) phase = 'done';
      state.frames.push({ t, phase, worked: state.worked, handled: state.handled, stock: state.stock });
    }
    while (state.dispatched < state.trips && Math.max(0, start - site.lead + state.dispatched * site.interval) <= t) {
      const truck = state.fleet.find(vehicle => vehicle.available <= t);
      if (!truck) break;
      const job = {
        id: state.dispatched + 1,
        load: Math.min(site.payload, site.volume - state.dispatched * site.payload),
        truck
      };
      truck.available = Infinity;
      requests.push(createRequest(state, job, 'in', t));
      state.dispatched++;
    }
  }

  function summarize(state) {
    const { site, offset, start, finish, trips, handled, worked, passages } = state;
    const reasons = [];
    if (start < Math.max(site.earliest, site.predecessor)) reasons.push('선행공정 또는 작업 시작 제한');
    if (start >= site.latest) reasons.push('허용 작업시간 종료 이후 시작');
    if (start - site.lead < 0) reasons.push('첫 배차가 전날로 넘어감');
    if (finish === null) reasons.push('당일 작업·상하차 물량 미완료');
    if (finish !== null && finish > site.latest) reasons.push('작업 종료시각 초과');
    if (site.kind === 'pour' && state.maxGap > site.maxGap) reasons.push('연속 타설 중단 허용시간 초과');
    if (state.blockedPassages) reasons.push('공사차량 통행 제한시간 위반');
    if (site.shared && passages !== trips) reasons.push('당일 공유구간 통행 미완료');
    const truckCost = (state.roadWait + state.gateWait) * site.truckRate / 60;
    const equipmentCost = state.workIdle * site.equipmentRate / 60;
    const laborCost = state.workIdle * site.laborRate / 60;
    const changeCost = offset === 0 ? 0 : site.changeFixed + Math.abs(offset) * site.changeRate / 60;
    const total = finish === null || (site.shared && passages !== trips)
      ? null
      : Math.round(truckCost + equipmentCost + laborCost + changeCost);
    return {
      id: site.id, start, firstWork: state.firstWork, finish, trips, handled, worked, passages, offset,
      roadWait: state.roadWait, gateWait: state.gateWait, workIdle: state.workIdle,
      blockedPassages: state.blockedPassages,
      maxGap: state.maxGap, successorDelay: finish === null ? null : Math.max(0, finish - site.successor),
      reasons, cost: { truck: truckCost, equipment: equipmentCost, labor: laborCost, change: changeCost, total },
      requests: state.requests, loads: state.loads, frames: state.frames
    };
  }

  function simulate(config, road, offsets, active, { free = false, details = false } = {}) {
    const states = active.map(i => stateFor(config.sites[i], offsets[i], details));
    const queue = [];
    const hasRoad = states.some(state => state.site.shared);
    let overlap = 0;
    let peakQueue = 0;
    let queuedA = 0;
    let queuedB = 0;
    const trace = details ? [] : null;
    const from = Math.max(0, Math.min(...states.map(state => state.start - state.site.lead)));
    for (let t = Math.min(from, DAY); t <= DAY; t++) {
      const requests = [];
      for (const state of states) advanceSite(state, t, requests);
      if (t === DAY) break;

      // Rotate same-minute priority by clock parity rather than always favoring A.
      if (requests.length > 1 && t % 2) requests.sort((a, b) => b.state.site.id.localeCompare(a.state.site.id));
      for (const request of requests) {
        if (modeledApproach(request) && !free) queue.push(request);
        else pass(request, t, road);
      }
      let a = 0;
      let b = 0;
      for (let order = 0; order < road.slots[t].length && queue.length; order++) {
        pass(queue.shift(), t, road, road.slots[t][order], order);
      }
      if (hasRoad && !free) {
        for (const request of queue) {
          if (request.state.site.id === 'A') a++;
          else b++;
        }
        // Overlap counts simultaneous segment demand, including simultaneous passages without queue.
        const requestedA = requests.some(request => modeledApproach(request) && request.state.site.id === 'A');
        const requestedB = requests.some(request => modeledApproach(request) && request.state.site.id === 'B');
        const hadA = a > 0 || requestedA || queuedA > 0;
        const hadB = b > 0 || requestedB || queuedB > 0;
        if (hadA && hadB) overlap++;
        peakQueue = Math.max(peakQueue, a + b);
        queuedA = a;
        queuedB = b;
        if (trace && (hadA || hadB)) trace.push({ t, a, b, hadA, hadB });
      }
      if (states.every(state => state.finish !== null &&
          (!state.site.shared || state.passages === state.trips))) break;
    }
    return { sites: states.map(summarize), overlap, peakQueue, trace };
  }

  function signedDelta(a, b) {
    return a === null || b === null ? null : a - b;
  }

  function diagnostics(config, road, plan, offsets) {
    return plan.sites.map((site, i) => {
      const alone = simulate(config, road, offsets, [i]).sites[0];
      const free = simulate(config, road, offsets, [i], { free: true }).sites[0];
      return {
        alone, free, extraRoad: alone.passages === site.trips || !config.sites[i].shared
          ? (site.passages === site.trips || !config.sites[i].shared ? site.roadWait - alone.roadWait : null)
          : null,
        extraFinish: signedDelta(site.finish, alone.finish),
        extraIdle: site.finish !== null && alone.finish !== null ? site.workIdle - alone.workIdle : null,
        roadFinish: signedDelta(site.finish, free.finish)
      };
    });
  }

  function makeCandidate(simulation, baseline, offsets) {
    const gains = simulation.sites.map((site, i) => signedDelta(baseline.sites[i].cost.total, site.cost.total));
    const valid = simulation.sites.every(site => site.reasons.length === 0);
    const noLoss = gains.every(gain => gain !== null && gain >= 0);
    const anyGain = gains.some(gain => gain !== null && gain > 0);
    return {
      ...simulation, offsets, gains, valid,
      bothGain: noLoss && gains.every(gain => gain > 0),
      win: valid && noLoss && anyGain
    };
  }

  function axis(flex, step) {
    const offsets = [0];
    for (let value = step; value < flex; value += step) offsets.push(-value, value);
    if (flex > 0) offsets.push(-flex, flex);
    return offsets;
  }

  function rank(a, b) {
    const benefit = candidate => candidate.gains.reduce((sum, gain) => sum + (gain ?? 0), 0);
    const movement = candidate => candidate.offsets.reduce((sum, offset) => sum + Math.abs(offset), 0);
    return Number(b.bothGain) - Number(a.bothGain) || benefit(b) - benefit(a) ||
      Math.min(...b.gains) - Math.min(...a.gains) || movement(a) - movement(b) ||
      a.offsets[0] - b.offsets[0] || a.offsets[1] - b.offsets[1];
  }

  function evaluate(config) {
    validate(config);
    const road = prepareRoad(config.road);
    const baseline = simulate(config, road, [0, 0], [0, 1], { details: true });
    const axes = config.sites.map(site => axis(site.flex, config.step));
    const count = axes[0].length * axes[1].length - 1;
    if (count > 1600) throw new Error('후보가 1,600개를 넘습니다. 탐색 간격을 늘리거나 변경 폭을 줄이세요.');
    const wins = [];
    const rejected = {};
    const near = [];
    let validCount = 0;

    for (const a of axes[0]) {
      for (const b of axes[1]) {
        if (a === 0 && b === 0) continue;
        const offsets = [a, b];
        const earlyReasons = config.sites.flatMap((site, i) => {
          const start = site.start + offsets[i];
          const reasons = [];
          if (start < Math.max(site.earliest, site.predecessor)) reasons.push(site.id + ' 선행공정 또는 작업 시작 제한');
          if (start >= site.latest) reasons.push(site.id + ' 허용 작업시간 종료 이후 시작');
          if (start - site.lead < 0) reasons.push(site.id + ' 첫 배차가 전날로 넘어감');
          return reasons;
        });
        if (earlyReasons.length) {
          for (const reason of earlyReasons) rejected[reason] = (rejected[reason] ?? 0) + 1;
          continue;
        }
        const result = makeCandidate(simulate(config, road, offsets, [0, 1]), baseline, offsets);
        if (!result.valid) {
          for (const site of result.sites) {
            for (const detail of site.reasons) {
              const reason = site.id + ' ' + detail;
              rejected[reason] = (rejected[reason] ?? 0) + 1;
            }
          }
          continue;
        }
        validCount++;
        if (result.win) wins.push(result);
        else near.push(result);
      }
    }
    wins.sort(rank);
    near.sort(rank);
    const best = wins.length ? inspect(config, wins[0].offsets, { baseline, road }) : null;
    return {
      baseline, causes: diagnostics(config, road, baseline, [0, 0]), best,
      wins: wins.slice(0, 10), near: near.slice(0, 3), winCount: wins.length, validCount, rejected, count
    };
  }

  function inspect(config, offsets, prepared) {
    if (!prepared) validate(config);
    if (!Array.isArray(offsets) || offsets.length !== 2 ||
        offsets.some((offset, i) => !Number.isInteger(offset) || Math.abs(offset) > config.sites[i].flex)) {
      throw new Error('조정값은 각 현장의 변경 허용 범위 안에 있는 정수 분이어야 합니다.');
    }
    const road = prepared?.road ?? prepareRoad(config.road);
    const baseline = prepared?.baseline ?? simulate(config, road, [0, 0], [0, 1]);
    const result = makeCandidate(simulate(config, road, offsets, [0, 1], { details: true }), baseline, offsets);
    return { ...result, causes: diagnostics(config, road, result, offsets) };
  }

  const engine = { evaluate, inspect, validate, signalFor, isGreen };
  if (typeof module !== 'undefined' && module.exports) module.exports = engine;
  else root.SiteFair = engine;
})(globalThis);
