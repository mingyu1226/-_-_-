// The replay reads existing engine events. Icon positions describe stages, not GPS locations.
(function (root) {
  'use strict';

  const phaseLabel = {
    scheduled: '작업 전', working: '작업 중', reduced: '작업량 감소',
    paused: '작업 중단', handling: '반출 마무리', done: '작업 완료', unfinished: '당일 미완료'
  };
  const volume = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });
  const money = new Intl.NumberFormat('ko-KR');
  const clock = t => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');

  function sampleSite(settings, result, time) {
    const { requests, loads, frames } = result;
    const first = frames[0];
    const frame = first && time >= first.t ? frames[Math.min(Math.floor(time) - first.t, frames.length - 1)] : null;
    const finished = new Map(loads.map(load => [load.trip, load.finished]));
    let roadQueue = 0;
    let inboundQueue = 0;
    let outboundQueue = 0;
    const movements = [];
    let gateQueue = 0;
    let servicing = 0;
    const waiting = [];
    const passages = [];
    for (const request of requests) {
      const { leg, ready, passed, serviceStart, trip, slotOrder } = request;
      if (passed === Math.floor(time) && slotOrder !== undefined) passages.push({ leg, trip, slotOrder });
      if (settings.shared && ready <= time && (passed === null || passed > time)) {
        roadQueue++;
        waiting.push({ trip, leg, ready });
        if (leg === 'in') inboundQueue++;
        else outboundQueue++;
      }
      if (leg !== 'in' || passed === null || passed > time) continue;
      const arrival = passed + settings.access;
      const finish = finished.get(trip);
      if (time < arrival) {
        movements.push({ trip, leg: 'in', progress: (time - passed) / settings.access });
      } else if (finish !== undefined && finish <= time && time < finish + settings.access) {
        movements.push({ trip, leg: 'out', progress: (time - finish) / settings.access });
      } else if (finish === undefined || time < finish) {
        if (serviceStart === undefined || serviceStart > time) gateQueue++;
        else servicing++;
      }
    }
    return {
      phase: frame?.phase ?? 'scheduled', worked: frame?.worked ?? 0,
      handled: frame?.handled ?? 0, stock: frame?.stock ?? 0,
      roadQueue, inboundQueue, outboundQueue, waiting, passages, movements, gateQueue, servicing
    };
  }

  function simulationBounds(baseline, candidate) {
    const sites = [baseline, candidate].filter(Boolean).flatMap(item => item.sites);
    const start = Math.min(...sites.map(site => site.frames[0]?.t ?? Math.max(0, site.start)));
    const end = Math.max(start + 1, ...sites.map(site => {
      const lastPass = site.requests.reduce((last, event) => Math.max(last, event.passed ?? 0, event.ready), 0);
      return Math.max(site.frames.at(-1)?.t ?? site.start, lastPass);
    }));
    const contrast = new Map();
    for (const entry of baseline.trace) contrast.set(entry.t, entry.a + entry.b);
    for (const entry of candidate?.trace ?? []) contrast.set(entry.t, (contrast.get(entry.t) ?? 0) - entry.a - entry.b);
    let peak = start;
    let difference = 0;
    for (const [time, value] of contrast) {
      if (Math.abs(value) > difference || Math.abs(value) === difference && difference > 0 && time < peak) {
        peak = time;
        difference = Math.abs(value);
      }
    }
    return { start, end, peak };
  }

  const accents = ['#60f0bb', '#afaaff'];
  const mapWidth = 720;
  const mapHeight = 410;
  const playbackMinutesPerSecond = 6;
  const displayedPassageFraction = .5;
  let cityLayer;
  const sitesOnMap = [
    { x: 34, y: 35, gate: 152, entry: 153, end: 122, bypass: 270, bend: 113 },
    { x: 471, y: 285, gate: 580, entry: 260, end: 291, bypass: 446, bend: 306 }
  ];

  function plate(ctx, x, y, w, h, radius, fill, border) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = fill;
    ctx.fill();
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function line(ctx, points, color, width, dash = []) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function truck(ctx, x, y, i, angle = 0, waiting = false) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    if (waiting) plate(ctx, -16, -10, 32, 20, 5, '#624930', '#a87850');
    plate(ctx, -13, -7, 27, 16, 3, '#0a101b');
    plate(ctx, -12, -6, 24, 12, 3, accents[i]);
    if (i) {
      plate(ctx, -10, -4, 13, 8, 4, '#6866bd');
      line(ctx, [[-5, -4], [-2, 4]], '#d5d4ff', 2);
    } else {
      plate(ctx, -10, -4, 13, 8, 1, '#2a8e72');
      line(ctx, [[-7, -2], [0, -2]], '#93e9d0', 1);
    }
    plate(ctx, 6, -4, 5, 8, 1, '#17374b');
    line(ctx, [[-7, 7], [-3, 7]], '#070c13', 2);
    line(ctx, [[5, 7], [9, 7]], '#070c13', 2);
    ctx.restore();
  }

  function cityBlocks(ctx) {
    const streets = [
      [[282, 10], [282, 155]], [[486, 10], [486, 155]], [[721, 80], [285, 80]],
      [[241, 258], [241, 405]], [[438, 258], [438, 405]], [[0, 327], [438, 327]]
    ];
    for (const street of streets) {
      line(ctx, street, '#2d3e55', 15);
      line(ctx, street, '#546781', 1, [4, 6]);
    }
    for (const [x, y, w, h] of [
      [305, 21, 52, 43], [371, 18, 92, 46], [516, 23, 68, 41], [601, 28, 91, 35],
      [504, 99, 49, 39], [566, 102, 49, 31], [639, 102, 54, 38],
      [37, 277, 43, 34], [99, 278, 41, 34], [153, 273, 61, 38],
      [30, 345, 62, 33], [109, 348, 102, 36], [268, 346, 68, 42], [352, 344, 62, 39]
    ]) {
      plate(ctx, x + 3, y + 4, w, h, 4, '#122237');
      plate(ctx, x, y, w, h, 4, '#2a3c54', '#465d75');
      plate(ctx, x + 6, y + 6, w - 12, h - 12, 2, '#30455e');
      line(ctx, [[x + 9, y + 11], [x + w - 10, y + 11]], '#4e627d', 1);
    }
    for (const [x, y, w] of [[310, 96, 153], [266, 272, 148]]) {
      plate(ctx, x, y, w, 53, 7, '#283f47', '#46626a');
      line(ctx, [[x + 12, y + 38], [x + 41, y + 19], [x + 93, y + 19], [x + w - 10, y + 35]], '#698486', 2);
      for (const [dx, dy] of [[23, 17], [59, 34], [81, 36], [115, 12], [120, 35]]) {
        plate(ctx, x + dx, y + dy, 10, 10, 5, '#4b7870', '#71958e');
      }
    }
  }

  function yards(ctx, samples) {
    for (const [i, now] of samples.entries()) {
      const { x, y } = sitesOnMap[i];
      const stalled = now.phase === 'paused' || now.phase === 'reduced';
      plate(ctx, x, y, 214, 104, 9, stalled ? '#3c3026' : i ? '#292f53' : '#203e39',
        stalled ? '#efb56d' : i ? '#8079b3' : '#5b9d8a');
      plate(ctx, x + 6, y + 6, 202, 92, 6, 'transparent', stalled ? '#785d47' : i ? '#49547b' : '#3b625e');
      if (stalled) {
        for (let stripe = x + 12; stripe < x + 199; stripe += 14) {
          line(ctx, [[stripe, y + 10], [stripe + 7, y + 19]], '#a88355', 1.3);
        }
      }
      if (i) {
        for (let col = 0; col < 3; col++) {
          for (let row = 0; row < 2; row++) {
            plate(ctx, x + 24 + col * 44, y + 41 + row * 20, 35, 14, 2, '#485478', '#858dc6');
          }
        }
        plate(ctx, x + 162, y + 38, 30, 48, 4, '#393f61', '#707db0');
      } else {
        for (let row = 0; row < 3; row++) {
          line(ctx, [[x + 21, y + 36 + row * 13], [x + 62, y + 28 + row * 13], [x + 103, y + 35 + row * 13]],
            stalled ? '#b38a53' : '#69a596', 2, [8, 4]);
        }
        plate(ctx, x + 147, y + 40, 45, 28, 4, '#405d54', '#87ae9e');
      }
      const staging = i ? y + 80 : y + 81;
      if (now.servicing) truck(ctx, x + 182, staging, i);
      for (let queue = 0; queue < Math.min(now.gateQueue, 2); queue++) {
        truck(ctx, x + 39 + queue * 29, staging, i, 0, true);
      }
    }
  }

  function backgroundTraffic(demand, time) {
    if (!demand) return [];
    // These are schematic vehicles. The simulator only receives the band demand.
    const carCount = Math.min(8, Math.ceil(demand / 65));
    const cars = Array.from({ length: carCount }, (_, i) => {
      const direction = i % 2 ? -1 : 1;
      const progress = (time * (i % 2 ? 8.1 : 9.2) + Math.floor(i / 2) * 182 + (i % 2 ? 41 : 0)) % 790;
      const x = direction === 1 ? progress - 33 : 753 - progress;
      return { x, y: direction === 1 ? 168 : 244, direction, kind: 'car', variant: i % 3 };
    });
    if (demand >= 80) {
      const cycle = (time + 6) % 79;
      const stopped = cycle >= 58 && cycle < 61;
      const x = stopped ? 548 : cycle < 58 ? -32 + cycle * 10 : 548 + (cycle - 61) * 10;
      const pullOver = Math.max(0, Math.min(1, (cycle - 54) / 4, (65 - cycle) / 4));
      cars.push({ x, y: 168 - 24 * pullOver, direction: 1, kind: 'bus' });
    }
    return cars;
  }

  function paintTraffic(ctx, traffic) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(23, 132, 674, 146);
    ctx.clip();
    for (const { x, y, direction, kind, variant } of traffic) {
      ctx.save();
      ctx.translate(x, y);
      if (direction < 0) ctx.rotate(Math.PI);
      if (kind === 'bus') {
        plate(ctx, -21, -8, 42, 16, 3, '#e1c67b', '#fff1c4');
        plate(ctx, -15, -4, 23, 8, 1, '#655938');
        plate(ctx, 12, -5, 6, 10, 1, '#473f31');
      } else {
        plate(ctx, -9, -5, 18, 10, 3, ['#c5d5e6', '#90abc6', '#dbadb2'][variant]);
        plate(ctx, -2, -3, 6, 6, 2, '#4d617c');
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function cityBackground() {
    if (cityLayer) return cityLayer;
    cityLayer = document.createElement('canvas');
    cityLayer.width = mapWidth * 2;
    cityLayer.height = mapHeight * 2;
    const ctx = cityLayer.getContext('2d');
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.fillStyle = '#172538';
    ctx.fillRect(0, 0, mapWidth, mapHeight);
    for (let x = 0; x < mapWidth; x += 24) line(ctx, [[x, 0], [x, mapHeight]], '#223349', 1);
    for (let y = 0; y < mapHeight; y += 24) line(ctx, [[0, y], [mapWidth, y]], '#223349', 1);
    cityBlocks(ctx);
    return cityLayer;
  }

  function directionFor(site, leg) {
    return (site === 1) === (leg === 'in') ? 1 : -1;
  }

  function gateTraffic(samples, position) {
    const waiting = { eastbound: [], westbound: [] };
    const passages = [];
    for (const [site, sample] of samples.entries()) {
      for (const event of sample.waiting) {
        const direction = directionFor(site, event.leg);
        waiting[direction === 1 ? 'eastbound' : 'westbound'].push({ ...event, site, direction });
      }
      for (const event of sample.passages) {
        passages.push({ ...event, site, direction: directionFor(site, event.leg) });
      }
    }
    for (const row of Object.values(waiting)) row.sort((a, b) => a.ready - b.ready);
    passages.sort((a, b) => a.slotOrder - b.slotOrder);
    const step = (position % 1) * passages.length / displayedPassageFraction;
    const index = Math.floor(step);
    const current = passages[index];
    return {
      waiting, passages,
      crossing: current ? { ...current, progress: step - index } : null
    };
  }

  function drawGate(ctx, control, restricted) {
    const left = 274;
    const right = 446;
    const lane = 207;
    plate(ctx, left, lane - 12, right - left, 24, 3, restricted ? '#623b45' : '#39566b', '#98b4cb');
    for (const side of [-1, 1]) {
      const y = lane + side * 17;
      line(ctx, [[left - 7, y], [right + 7, y]], '#694c35', 5);
      line(ctx, [[left - 7, y], [right + 7, y]], '#e6b362', 2.5, [6, 5]);
    }
    for (const [x, row, direction, y] of [
      [left - 8, control.waiting.eastbound, 1, 195],
      [right + 8, control.waiting.westbound, -1, 219]
    ]) {
      line(ctx, [[x, y - 8], [x, y + 8]], '#f5d7a7', 2.5);
      const active = control.crossing?.direction === direction;
      plate(ctx, x - 4, y - 11, 8, 5, 2, active ? '#77f3bf' : '#f5a67e', '#243446');
      row.slice(0, 5).forEach((event, i) => {
        truck(ctx, x - direction * (19 + i * 34), y, event.site, direction > 0 ? 0 : Math.PI, true);
      });
    }
    if (control.crossing) {
      const { site, direction, progress } = control.crossing;
      const x = direction > 0 ? left + progress * (right - left) : right - progress * (right - left);
      truck(ctx, x, lane, site, direction > 0 ? 0 : Math.PI);
    }
  }

  function drawMap(ctx, config, samples, restricted, traffic, control, position) {
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.drawImage(cityBackground(), 0, 0, mapWidth, mapHeight);
    yards(ctx, samples);

    for (const [i, site] of config.sites.entries()) {
      const { gate, entry, end, bypass, bend } = sitesOnMap[i];
      const route = site.shared ? [[gate, entry], [gate, end]] : [[bypass, bend], [gate, bend], [gate, end]];
      line(ctx, route, '#636c83', 30);
      line(ctx, route, '#34445a', 26);
      line(ctx, route, '#9aabbd', 1, [5, 5]);
    }
    plate(ctx, 18, 151, 684, 111, 10, '#35455c', '#62748a');
    for (const y of [181, 232]) {
      line(ctx, [[28, y], [692, y]], '#7a90a6', 1.3, [7, 7]);
    }
    for (const [i, site] of config.sites.entries()) {
      if (!site.shared) continue;
      const { gate, entry } = sitesOnMap[i];
      line(ctx, [[gate - 12, entry], [gate + 12, entry]], accents[i], 2);
    }
    drawGate(ctx, control, restricted);
    if (traffic.length) {
      if (traffic.some(vehicle => vehicle.kind === 'bus')) {
        plate(ctx, 498, 134, 98, 19, 4, '#35465b', '#8d7c56');
        plate(ctx, 593, 136, 10, 5, 2, '#dfc882');
      }
      paintTraffic(ctx, traffic);
    }

    for (const [i, now] of samples.entries()) {
      const { gate, end, bypass, bend } = sitesOnMap[i];
      const shared = config.sites[i].shared;
      for (const move of now.movements) {
        const towardSite = move.leg === 'in';
        const currentPassage = shared && towardSite ? control.passages.find(event =>
          event.site === i && event.leg === 'in' && event.trip === move.trip) : null;
        const crossingEnd = currentPassage
          ? displayedPassageFraction * (currentPassage.slotOrder + 1) / control.passages.length : 0;
        const minuteFraction = position % 1;
        if (minuteFraction < crossingEnd) continue;
        const arrivalProgress = currentPassage
          ? (minuteFraction - crossingEnd) / (1 - crossingEnd) / config.sites[i].access : move.progress;
        const progress = towardSite ? arrivalProgress : 1 - move.progress;
        const side = towardSite ? -7 : 7;
        const turnY = shared ? (towardSite === (i === 1) ? 195 : 219) : bend;
        const routeX = shared ? (i ? 457 : 263) : bypass;
        const horizontal = Math.abs(gate - routeX);
        const vertical = Math.abs(end - turnY);
        const distance = progress * (horizontal + vertical);
        if (distance < horizontal) {
          const x = routeX + Math.sign(gate - routeX) * distance;
          truck(ctx, x, turnY + (towardSite ? -5 : 5), i, (routeX < gate) === towardSite ? 0 : Math.PI);
        } else {
          const y = turnY + Math.sign(end - turnY) * (distance - horizontal);
          truck(ctx, gate + side, y, i, (end > turnY) === towardSite ? Math.PI / 2 : -Math.PI / 2);
        }
      }
    }
  }

  function sceneData(config, results, position) {
    const samples = config.sites.map((site, i) => sampleSite(site, results.sites[i], position));
    const total = samples.reduce((sum, site) => sum + site.roadQueue, 0);
    const restricted = config.road.blocks.some(block => block.from <= position && position < block.to);
    const band = config.road.bands.find(row => row.from <= position && position < row.to);
    const capacity = band ? Math.max(0, band.capacity - band.background) : null;
    return { samples, total, restricted, capacity, background: band?.background ?? 0 };
  }

  function siteMarkup(site, actual, now) {
    const highlighting = now.phase === 'paused' || now.phase === 'reduced';
    const kind = site.kind === 'earth' ? '토공' : '콘크리트 타설';
    const reason = !highlighting ? '' : site.kind === 'earth' ? '적치 공간 부족' : '공급 대기';
    const show = n => volume.format(n);
    return '<div class="scene-work ' + site.id.toLowerCase() + (highlighting ? ' is-paused' : '') + '">' +
      '<div class="scene-work-top"><strong>' + site.id + ' · ' + kind + '</strong>' +
      '<span class="work-phase' + (highlighting ? ' phase-alert' : '') + '">' + phaseLabel[now.phase] + '</span></div>' +
      '<div class="scene-work-amount"><strong>' + show(now.worked) + '</strong><span> / ' + show(site.volume) + ' m³</span></div>' +
      '<progress value="' + now.worked + '" max="' + site.volume + '" aria-label="' + site.id + ' 작업량"></progress>' +
      '<div class="scene-work-stats"><span>상하차 ' + now.handled + '/' + actual.trips + '회</span><span>' +
      (reason || (site.kind === 'earth' ? '적치 ' : '공급 ') + show(now.stock) + '/' + show(site.storage) + ' m³') +
      '</span></div></div>';
  }

  function makePanel(container, label, shift) {
    container.innerHTML = '<div class="scene-head"><div class="scene-heading"><h3>' + label + '</h3>' +
      (shift ? '<span>' + shift + '</span>' : '') + '</div><span data-count class="scene-queue"></span></div>' +
      '<div class="scene-map"><canvas width="1440" height="820" aria-hidden="true"></canvas>' +
      '<span class="map-pill map-road">공용 1차로 · 교행 제한</span><span data-capacity class="map-pill map-capacity"></span>' +
      '<span class="map-pill map-a">A · 덤프트럭</span><span class="map-pill map-b">B · 레미콘</span>' +
      '<span data-stop class="map-pill map-bus" hidden>버스 정류장</span></div>' +
      '<div data-gate class="gate-status"></div><div data-queue-detail class="queue-detail"></div>' +
      '<div data-sites class="scene-sites"></div>';
    const find = selector => container.querySelector(selector);
    return {
      ctx: find('canvas').getContext('2d'), count: find('[data-count]'), capacity: find('[data-capacity]'),
      queueDetail: find('[data-queue-detail]'), sites: find('[data-sites]'), stop: find('[data-stop]'), gate: find('[data-gate]')
    };
  }

  function paintPanel(panel, config, results, position, updateLabels, showTraffic) {
    const { samples, total, restricted, capacity, background } = sceneData(config, results, position);
    const gate = gateTraffic(samples, position);
    drawMap(panel.ctx, config, samples, restricted, showTraffic ? backgroundTraffic(background, position) : [], gate, position);
    if (!updateLabels) return;
    panel.stop.hidden = !showTraffic || background < 80;
    panel.count.innerHTML = '진입 전 대기 <b>' + total + '대</b>';
    const [westSide, eastSide] = [gate.waiting.eastbound.length, gate.waiting.westbound.length];
    const passed = gate.passages.length;
    const status = passed ? '이번 분 통과 ' + passed + '대' : total ? '이번 분 공사차량 통과 배정 없음' : '공사차량 진입 대기 없음';
    panel.gate.innerHTML = '<span>서측 ' + westSide + '대 · 동측 ' + eastSide + '대</span><strong>' + status + '</strong>';
    panel.count.classList.toggle('busy', total > 0);
    panel.capacity.textContent = restricted ? '통행 제한시간' : capacity === null ? '운영일 종료' : '여유 ' + capacity + '대/시';
    panel.queueDetail.innerHTML = samples.map((now, i) => '<span><i class="legend-dot ' + config.sites[i].id.toLowerCase() +
      '"></i>' + config.sites[i].id + ' 대기 ' + now.roadQueue + '대 · ' +
      (config.sites[i].shared ? '접근·복귀 ' : '별도 경로 ') + now.movements.length + '대</span>').join('');
    panel.sites.innerHTML = config.sites.map((site, i) => siteMarkup(site, results.sites[i], samples[i])).join('');
  }

  function impactMarkup(baseline, candidate) {
    if (!candidate) return '';
    const count = (value, suffix) => Number.isFinite(value) ? money.format(value) + suffix : '—';
    const delay = simulation => simulation.sites.map(site => count(site.successorDelay, '분')).join(' / ');
    if (!candidate.valid) return '<p class="replay-warning">이 조정안은 제약을 위반했습니다. 계산 내역에서 위반 사항을 확인할 수 있습니다.</p>';
    const saving = candidate.gains.map((gain, i) => '<span>' + (i ? 'B ' : 'A ') + count(gain, '원') + '</span>').join('');
    return '<div class="replay-impact">' +
      '<div><span>최대 병목 대기</span><strong>' + baseline.peakQueue + '대 → ' + candidate.peakQueue + '대</strong></div>' +
      '<div><span>후속작업 지연 · A / B</span><strong>' + delay(baseline) + ' → ' + delay(candidate) + '</strong></div>' +
      '<div><span>증분비용 절감</span><strong>' + saving + '</strong></div></div>';
  }

  function advancePlayback(position, elapsedMs, multiplier, end) {
    return Math.min(end, position + elapsedMs * playbackMinutesPerSecond * multiplier / 1000);
  }

  function mount(target, config, baseline, candidate, dialog) {
    const bounds = simulationBounds(baseline, candidate);
    target.innerHTML = '<div class="replay-heading"><div><h2>운송·공정 시뮬레이션</h2>' +
      '<p>기존안과 조정안을 같은 시각에 비교합니다.</p></div>' +
      '<div class="replay-heading-actions"><span class="replay-clock"><span>모의 시각</span><output data-clock aria-live="off"></output></span>' +
      '<button type="button" class="btn presentation-toggle" data-present>발표 모드</button></div></div>' +
      '<div class="replay-panels"><article class="simulation-pane" data-original aria-label="기존안"></article>' +
      (candidate ? '<article class="simulation-pane" data-proposed aria-label="조정안"></article>' :
        '<article class="simulation-pane simulation-empty"><h3>조정안</h3><p>비교할 추천안이 없습니다.</p>' +
        '<button class="btn subtle" type="button" data-candidate-controls>다른 일정 직접 비교</button></article>') + '</div>' +
      '<div class="replay-controls" aria-label="시뮬레이션 재생 제어">' +
      '<button type="button" class="btn secondary" data-play>재생</button>' +
      '<button type="button" class="btn subtle" data-reset>처음</button>' +
      '<button type="button" class="btn subtle" data-peak>' + (candidate ? '대기열 차이' : '최대 대기열') + '</button>' +
      '<button type="button" class="btn subtle" data-end>종료 시점</button>' +
      '<label for="replay-speed">배속</label><select id="replay-speed" title="1배는 실제 1초당 모의 6분">' +
      '<option value="0.5">0.5배</option><option value="1" selected>1배</option>' +
      '<option value="1.5">1.5배</option><option value="2">2배</option></select>' +
      '<label class="traffic-toggle"><input type="checkbox" data-traffic checked><i aria-hidden="true"></i>버스·승용차 표시</label>' +
      '<div class="replay-slider"><span>' + clock(bounds.start) + '</span><input data-time type="range" min="' +
      bounds.start + '" max="' + bounds.end + '" step="1" aria-label="시뮬레이션 시각"><span>' +
      clock(bounds.end) + '</span></div></div>' +
      impactMarkup(baseline, candidate) +
      '<p class="replay-note">공용 1차로를 가정한 계산입니다. 통과 동작은 분 단위 기록을 재생합니다. 버스·승용차는 주변 도로 연출입니다.</p>';
    const find = selector => target.querySelector(selector);
    const output = find('[data-clock]');
    const time = find('[data-time]');
    const play = find('[data-play]');
    const speed = find('#replay-speed');
    const traffic = find('[data-traffic]');
    const present = find('[data-present]');
    const original = makePanel(find('[data-original]'), '기존안');
    const shift = candidate?.offsets.map((offset, i) => {
      const id = config.sites[i].id;
      return id + (offset === 0 ? ' 유지' : ' ' + Math.abs(offset) + '분 ' + (offset < 0 ? '앞당김' : '늦춤'));
    }).join(' · ');
    const proposed = candidate ? makePanel(find('[data-proposed]'), candidate.valid ? '조정안' : '조정안 · 제약 위반', shift) : null;
    const holder = target.parentNode;
    const sibling = target.nextSibling;
    let minute = -1;
    let position = bounds.peak;
    let handle = null;
    let last = null;
    let lastPaint = null;
    let untouchedPreview = true;

    function draw(value, force = false) {
      const nextMinute = Math.floor(value);
      const update = force || nextMinute !== minute;
      if (update) {
        minute = nextMinute;
        time.value = minute;
        time.setAttribute('aria-valuetext', clock(minute));
        output.value = clock(minute);
      }
      paintPanel(original, config, baseline, value, update, traffic.checked);
      if (proposed) paintPanel(proposed, config, candidate, value, update, traffic.checked);
    }

    function pause() {
      if (handle !== null) cancelAnimationFrame(handle);
      handle = null;
      last = null;
      lastPaint = null;
      play.textContent = '재생';
    }

    function seek(value) {
      untouchedPreview = false;
      pause();
      position = value;
      draw(value, true);
    }

    function tick(timestamp) {
      if (last !== null) position = advancePlayback(position, timestamp - last, Number(speed.value), bounds.end);
      last = timestamp;
      if (lastPaint === null || timestamp - lastPaint >= 32 || position >= bounds.end) {
        draw(position);
        lastPaint = timestamp;
      }
      if (position < bounds.end) handle = requestAnimationFrame(tick);
      else pause();
    }

    function restorePresentation() {
      if (target.parentNode !== dialog) return;
      holder.insertBefore(target, sibling);
      present.textContent = '발표 모드';
      present.focus({ preventScroll: true });
    }

    present.addEventListener('click', () => {
      if (dialog.open) dialog.close();
      else {
        dialog.append(target);
        present.textContent = '발표 모드 닫기';
        dialog.showModal();
        present.focus();
      }
    });
    dialog.addEventListener('close', restorePresentation);
    find('[data-candidate-controls]')?.addEventListener('click', () => {
      if (dialog.open) {
        dialog.addEventListener('close', () => document.getElementById('manual-a').focus(), { once: true });
        dialog.close();
      } else document.getElementById('manual-a').focus();
    });

    play.addEventListener('click', () => {
      if (handle !== null) pause();
      else {
        if (untouchedPreview || minute >= bounds.end) seek(bounds.start);
        play.textContent = '일시정지';
        handle = requestAnimationFrame(tick);
      }
    });
    time.addEventListener('input', () => seek(Number(time.value)));
    traffic.addEventListener('change', () => draw(position, true));
    find('[data-reset]').addEventListener('click', () => seek(bounds.start));
    find('[data-peak]').addEventListener('click', () => seek(bounds.peak));
    find('[data-end]').addEventListener('click', () => seek(bounds.end));
    draw(position, true);
    return () => {
      pause();
      dialog.removeEventListener('close', restorePresentation);
      if (target.parentNode === dialog) {
        if (dialog.open) dialog.close();
        restorePresentation();
      }
    };
  }

  const replay = { mount, sampleSite, simulationBounds, advancePlayback, backgroundTraffic, gateTraffic };
  if (typeof module !== 'undefined' && module.exports) module.exports = replay;
  else root.SiteFairReplay = replay;
})(globalThis);
