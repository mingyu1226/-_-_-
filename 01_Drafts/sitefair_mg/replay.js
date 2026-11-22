// The replay reads existing engine events. Icon positions describe stages, not GPS locations.
(function (root) {
  'use strict';

  const phaseLabel = {
    scheduled: '작업 전', working: '작업 중', reduced: '작업량 감소',
    paused: '작업 중단', handling: '반출 마무리', done: '작업 완료', unfinished: '당일 미완료'
  };
  const volume = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });
  const money = new Intl.NumberFormat('ko-KR');
  const drawnQueueLimit = 6;
  const clock = t => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');

  function sampleSite(settings, result, time) {
    const { requests, loads, frames } = result;
    const first = frames[0];
    const frame = first && time >= first.t ? frames[Math.min(Math.floor(time) - first.t, frames.length - 1)] : null;
    const finished = new Map(loads.map(load => [load.trip, load.finished]));
    const waiting = [];
    const passages = [];
    const movements = [];
    let gateQueue = 0;
    let servicing = 0;
    for (const request of requests) {
      const { leg, ready, passedAt, serviceStart, trip, slotOrder } = request;
      if (leg !== 'in') continue;
      const released = request.passed === null ? null : passedAt / 60;
      if (settings.shared && ready <= time && (released === null || released > time)) waiting.push({ trip, ready });
      if (slotOrder !== undefined && Math.floor(released) === Math.floor(time)) passages.push({ trip, passedAt });
      if (released === null || released > time) continue;
      const arrival = Math.ceil(released) + settings.access;
      const finish = finished.get(trip);
      if (time < arrival) {
        movements.push({ trip, leg: 'in', progress: (time - released) / (arrival - released) });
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
      roadQueue: waiting.length, waiting, passages, movements, gateQueue, servicing
    };
  }

  function simulationBounds(baseline, candidate) {
    const sites = [baseline, candidate].filter(Boolean).flatMap(item => item.sites);
    const start = Math.min(...sites.map(site => site.frames[0]?.t ?? Math.max(0, site.start)));
    const end = Math.max(start + 1, ...sites.map(site => {
      const lastPass = site.requests.reduce((last, event) => Math.max(last, (event.passedAt ?? 0) / 60, event.ready), 0);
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
    return { start, end: Math.ceil(end), peak };
  }

  const accents = ['#60f0bb', '#afaaff'];
  const mapWidth = 720;
  const mapHeight = 410;
  const playbackMinutesPerSecond = 6;
  let cityLayer;
  const stopX = 254;
  const eastboundY = 225;
  const passage = [stopX, eastboundY];
  const sitesOnMap = [
    { x: 34, y: 26, terminal: [158, 106] },
    { x: 550, y: 281, terminal: [674, 361] }
  ];
  const routes = [
    {
      approach: [passage, [305, eastboundY], [322, 204], [322, 121], [307, 106], sitesOnMap[0].terminal],
      bypass: [[-16, 95], [22, 95], [36, 106], sitesOnMap[0].terminal],
      exit: [sitesOnMap[0].terminal, [36, 116], [22, 105], [-16, 105]]
    },
    {
      approach: [passage, [367, eastboundY], [598, eastboundY], [616, 243], [616, 342], [635, 361], sitesOnMap[1].terminal],
      bypass: [[736, 391], [631, 391], [620, 379], [635, 361], sitesOnMap[1].terminal],
      exit: [sitesOnMap[1].terminal, [640, 370], [622, 386], [635, 398], [736, 398]]
    }
  ];

  const gwangmyeongSites = [{ x: 255, y: 86 }, { x: 502, y: 104 }];
  const northboundStop = [186, 321];
  const gwangmyeongRoutes = [
    {
      approach: [northboundStop, [186, 239], [200, 225], [296, 225], [310, 211], [310, 166], [379, 166]],
      bypass: [[-16, 67], [241, 67], [255, 81], [255, 150], [271, 166], [379, 166]],
      exit: [[379, 166], [405, 166], [415, 156], [415, 78], [427, 66], [737, 66]]
    },
    {
      approach: [northboundStop, [186, 239], [200, 225], [608, 225], [620, 213], [620, 184], [626, 184]],
      bypass: [[737, 66], [680, 66], [666, 80], [666, 170], [652, 184], [626, 184]],
      exit: [[626, 184], [679, 184], [694, 199], [694, 278], [708, 292], [737, 292]]
    }
  ];

  function vehicleRoute(index, leg, shared, layout) {
    const route = (layout === 'gwangmyeong' ? gwangmyeongRoutes : routes)[index];
    return leg === 'out' ? route.exit : shared ? route.approach : route.bypass;
  }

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
      [[233, 10], [233, 151]], [[486, 10], [486, 155]], [[721, 80], [360, 80]],
      [[241, 258], [241, 405]], [[438, 258], [438, 405]], [[0, 327], [438, 327]]
    ];
    for (const street of streets) {
      line(ctx, street, '#2d3e55', 15);
      line(ctx, street, '#546781', 1, [4, 6]);
    }
    for (const [x, y, w, h] of [
      [247, 24, 32, 47], [187, 25, 31, 44], [371, 18, 92, 46], [516, 23, 68, 41], [601, 28, 91, 35],
      [504, 99, 49, 39], [566, 102, 49, 31], [639, 102, 54, 38],
      [37, 277, 43, 34], [99, 278, 41, 34], [153, 273, 61, 38],
      [30, 345, 62, 33], [109, 348, 102, 36], [268, 346, 68, 42],
      [392, 276, 34, 33], [465, 280, 59, 34], [390, 347, 36, 41], [461, 346, 65, 39]
    ]) {
      plate(ctx, x + 3, y + 4, w, h, 4, '#122237');
      plate(ctx, x, y, w, h, 4, '#2a3c54', '#465d75');
      plate(ctx, x + 6, y + 6, w - 12, h - 12, 2, '#30455e');
      line(ctx, [[x + 9, y + 11], [x + w - 10, y + 11]], '#4e627d', 1);
    }
    for (const [x, y, w] of [[374, 93, 101], [266, 272, 111]]) {
      plate(ctx, x, y, w, 53, 7, '#283f47', '#46626a');
      line(ctx, [[x + 12, y + 38], [x + 41, y + 19], [x + 64, y + 19], [x + w - 10, y + 35]], '#698486', 2);
      for (const [dx, dy] of [[18, 14], [41, 33], [59, 36], [74, 10], [78, 31]]) {
        plate(ctx, x + dx, y + dy, 10, 10, 5, '#4b7870', '#71958e');
      }
    }
  }

  function yards(ctx, samples, positions = sitesOnMap) {
    for (const [i, now] of samples.entries()) {
      const { x, y } = positions[i];
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(.68, 1);
      const stalled = now.phase === 'paused' || now.phase === 'reduced';
      plate(ctx, 0, 0, 214, 104, 9, stalled ? '#3c3026' : i ? '#292f53' : '#203e39',
        stalled ? '#efb56d' : i ? '#8079b3' : '#5b9d8a');
      plate(ctx, 6, 6, 202, 92, 6, 'transparent', stalled ? '#785d47' : i ? '#49547b' : '#3b625e');
      if (stalled) {
        for (let stripe = 12; stripe < 199; stripe += 14) {
          line(ctx, [[stripe, 10], [stripe + 7, 19]], '#a88355', 1.3);
        }
      }
      if (i) {
        for (let col = 0; col < 3; col++) {
          for (let row = 0; row < 2; row++) {
            plate(ctx, 24 + col * 44, 41 + row * 20, 35, 14, 2, '#485478', '#858dc6');
          }
        }
        plate(ctx, 162, 38, 30, 48, 4, '#393f61', '#707db0');
      } else {
        for (let row = 0; row < 3; row++) {
          line(ctx, [[21, 36 + row * 13], [62, 28 + row * 13], [103, 35 + row * 13]],
            stalled ? '#b38a53' : '#69a596', 2, [8, 4]);
        }
        plate(ctx, 147, 40, 45, 28, 4, '#405d54', '#87ae9e');
      }
      if (now.servicing) truck(ctx, 182, 80, i);
      for (let queue = 0; queue < Math.min(now.gateQueue, 2); queue++) {
        truck(ctx, 39 + queue * 41, 80, i, 0, true);
      }
      ctx.restore();
    }
  }

  function backgroundTraffic(demand, time) {
    if (!demand) return [];
    // These are schematic vehicles. The simulator only receives the band demand.
    const carCount = Math.min(8, Math.ceil(demand / 65));
    const cars = Array.from({ length: carCount }, (_, i) => {
      const progress = (time * 9 + i * 151) % 790;
      return { x: 753 - progress, y: i % 2 ? 166 : 189, direction: -1, kind: 'car', variant: i % 3 };
    });
    if (demand >= 80) {
      const cycle = (time + 6) % 79;
      const distance = cycle < 19 ? cycle * 10 : cycle < 22 ? 190 : (cycle - 3) * 10;
      const pullOver = Math.max(0, Math.min(1, (cycle - 15) / 4, (26 - cycle) / 4));
      cars.push({ x: 738 - distance, y: 165 - 20 * pullOver, direction: -1, kind: 'bus' });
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

  function vehiclePose(points, progress) {
    const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
    let distance = Math.max(0, Math.min(1, progress)) * lengths.reduce((sum, length) => sum + length, 0);
    let i = 0;
    while (i < lengths.length - 1 && distance > lengths[i]) distance -= lengths[i++];
    const [x, y] = points[i];
    const [nextX, nextY] = points[i + 1];
    return {
      x: x + (nextX - x) * distance / lengths[i],
      y: y + (nextY - y) * distance / lengths[i],
      angle: Math.atan2(nextY - y, nextX - x)
    };
  }

  function drawMap(ctx, config, samples, state, traffic) {
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    if (config.road.layout === 'gwangmyeong') {
      drawGwangmyeong(ctx, config, samples, state, traffic);
      return;
    }
    ctx.drawImage(cityBackground(), 0, 0, mapWidth, mapHeight);
    plate(ctx, 288, 28, 76, 354, 8, '#314157', '#526680');
    line(ctx, [[326, 34], [326, 380]], '#8596af', 1.3, [7, 6]);
    for (const road of [
      [[-12, 101], [18, 101], [35, 111], [309, 111], [326, 128], [326, 155]],
      [[616, 245], [616, 383], [628, 395], [733, 395]]
    ]) {
      line(ctx, road, '#566781', 25);
      line(ctx, road, '#36475b', 22);
    }
    yards(ctx, samples);
    plate(ctx, 18, 151, 684, 105, 10, '#35455c', '#62748a');
    line(ctx, [[29, 205], [691, 205]], '#dbc278', 1.6);
    for (const y of [178, 238]) line(ctx, [[28, y], [692, y]], '#788da8', 1, [7, 7]);
    plate(ctx, 289, 152, 74, 103, 1, '#3d4d61');
    line(ctx, [[37, eastboundY], [stopX - 7, eastboundY]], '#7fa99d', 1.4, [5, 6]);
    line(ctx, [[270, 210], [270, 236]], '#f3f1e9', 2.2);
    for (const left of [278, 369]) {
      for (let stripe = 0; stripe < 7; stripe++) {
        plate(ctx, left, 155 + stripe * 14, 7, 8, 0, '#aeb9ca');
      }
    }
    for (const [x, y] of [[40, eastboundY], [391, eastboundY]]) {
      line(ctx, [[x, y], [x + 18, y], [x + 11, y - 5]], '#b9cec8', 1.5);
      line(ctx, [[x + 18, y], [x + 11, y + 5]], '#b9cec8', 1.5);
    }
    plate(ctx, 376, 246, 25, 10, 3, '#151e2c', '#677584');
    plate(ctx, state.green ? 389 : 380, 248, 7, 6, 3, state.green ? '#68efb5' : '#ff8e88');

    visibleQueue(samples).forEach((entry, i) => truck(ctx, stopX - i * 34, eastboundY, entry.site, 0, true));

    if (traffic.length) {
      if (traffic.some(vehicle => vehicle.kind === 'bus')) {
        plate(ctx, 503, 135, 90, 16, 4, '#35465b', '#8d7c56');
      }
      paintTraffic(ctx, traffic);
    }

    drawSiteTraffic(ctx, config, samples);
  }

  function visibleQueue(samples) {
    const queue = samples.flatMap((sample, site) => sample.waiting.map(event => ({ ...event, site })));
    queue.sort((a, b) => a.ready - b.ready || (a.ready % 2 ? b.site - a.site : a.site - b.site) || a.trip - b.trip);
    return queue.slice(0, drawnQueueLimit);
  }

  function drawGwangmyeong(ctx, config, samples, state, traffic) {
    ctx.fillStyle = '#172538';
    ctx.fillRect(0, 0, mapWidth, mapHeight);
    for (const [x, y, columns, rows] of [[28, 92, 3, 4], [236, 310, 9, 2]]) {
      for (let col = 0; col < columns; col++) {
        for (let row = 0; row < rows; row++) {
          plate(ctx, x + col * 27, y + row * 36, 20, 26, 2, '#2d415a', '#425874');
        }
      }
    }
    for (const road of [
      [[-10, 66], [730, 66]], [[186, 225], [651, 225]], [[694, 170], [694, 292], [737, 292]]
    ]) {
      line(ctx, road, '#566781', 25);
      line(ctx, road, '#36475b', 22);
      line(ctx, road, '#7788a0', 1, [6, 7]);
    }
    plate(ctx, 425, 112, 49, 81, 5, '#303b49');
    line(ctx, [[449, 112], [449, 193]], '#f0ca84', 1.5, [4, 5]);
    plate(ctx, 465, 14, 172, 33, 5, '#31493f', '#567864');
    line(ctx, [[310, 225], [310, 176]], '#36475b', 20);
    line(ctx, [[620, 225], [620, 198]], '#36475b', 20);
    yards(ctx, samples, gwangmyeongSites);
    plate(ctx, 117, 0, 93, mapHeight, 5, '#35455c', '#62748a');
    plate(ctx, 0, 255, mapWidth, 54, 5, '#35455c', '#62748a');
    line(ctx, [[163, 2], [163, 253]], '#dbc278', 1.6);
    line(ctx, [[163, 311], [163, 409]], '#dbc278', 1.6);
    for (const [left, right] of [[3, 114], [212, 717]]) line(ctx, [[left, 282], [right, 282]], '#dbc278', 1.6);
    for (const x of [141, 185]) {
      line(ctx, [[x, 4], [x, 245]], '#879cb3', 1, [7, 7]);
    }
    line(ctx, [[171, 314], [201, 314]], '#f3f1e9', 2);
    for (let stripe = 0; stripe < 7; stripe++) plate(ctx, 122 + stripe * 12, 305, 6, 5, 0, '#aeb9ca');
    plate(ctx, 210, 314, 12, 22, 3, '#151e2c', '#677584');
    plate(ctx, 213, state.green ? 325 : 317, 6, 7, 3, state.green ? '#68efb5' : '#ff8e88');

    for (const vehicle of traffic) {
      const y = 4 + vehicle.x * .61;
      if (y < 12 || y > 400) continue;
      const bus = vehicle.kind === 'bus';
      plate(ctx, vehicle.y === 189 ? 129 : 146, y, bus ? 10 : 8, bus ? 23 : 13, 3,
        bus ? '#e1c67b' : '#b3c5d8');
    }
    visibleQueue(samples).forEach((entry, index) => {
      ctx.save();
      ctx.translate(northboundStop[0], northboundStop[1] + index * 15);
      ctx.scale(.55, .55);
      truck(ctx, 0, 0, entry.site, -Math.PI / 2, true);
      ctx.restore();
    });
    drawSiteTraffic(ctx, config, samples);
  }

  function drawSiteTraffic(ctx, config, samples) {
    const layout = config.road.layout;
    for (const [i, now] of samples.entries()) {
      const shared = config.sites[i].shared;
      const inboundRoute = vehicleRoute(i, 'in', shared, layout);
      line(ctx, shared ? inboundRoute.slice(1) : inboundRoute, i ? '#aaa1d5' : '#82bcad', 1.1, [4, 6]);
      for (const move of now.movements) {
        const points = move.leg === 'in' ? inboundRoute : vehicleRoute(i, move.leg, shared, layout);
        const { x, y, angle } = vehiclePose(points, move.progress);
        if (layout === 'gwangmyeong') {
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(.68, .68);
          truck(ctx, 0, 0, i, angle);
          ctx.restore();
        } else truck(ctx, x, y, i, angle);
      }
    }
  }

  function sceneData(config, results, position) {
    const samples = config.sites.map((site, i) => sampleSite(site, results.sites[i], position));
    const total = samples.reduce((sum, site) => sum + site.roadQueue, 0);
    const restricted = config.road.blocks.some(block => block.from <= position && position < block.to);
    const band = config.road.bands.find(row => row.from <= position && position < row.to);
    const capacity = band ? Math.max(0, band.capacity - band.background) : null;
    const engine = root.SiteFair;
    const green = engine.isGreen(engine.signalFor(config.road), Math.floor(position * 60 + 1e-8));
    return { samples, total, restricted, capacity, green, background: band?.background ?? 0 };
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

  function makePanel(container, label, shift, gwangmyeong) {
    const mapLabels = gwangmyeong
      ? '<span class="map-pill map-road">광명사거리 · 북행 모형</span>' +
        '<span class="map-pill map-a">A · 광명 4R</span><span class="map-pill map-b">B · 광명 5R</span>' +
        '<span class="map-pill gm-school">광명초</span><span class="map-pill gm-gwangi">광이로</span>' +
        '<span class="map-pill gm-main">광명로</span><span class="map-pill gm-oriro">오리로</span>'
      : '<span class="map-pill map-road">동향 신호교차로</span>' +
        '<span class="map-pill map-a">A · 토공 현장</span><span class="map-pill map-b">B · 타설 현장</span>' +
        '<span class="map-pill map-west">서향 통행</span><span data-stop class="map-pill map-bus" hidden>버스 정류장</span>';
    container.innerHTML = '<div class="scene-head"><div class="scene-heading"><h3>' + label + '</h3>' +
      (shift ? '<span>' + shift + '</span>' : '') + '</div><span data-count class="scene-queue"></span></div>' +
      '<div class="scene-map' + (gwangmyeong ? ' map-gwangmyeong' : '') + '"><canvas width="1440" height="820" aria-hidden="true"></canvas>' +
      mapLabels + '<span data-capacity class="map-pill map-capacity"></span></div>' +
      '<div data-gate class="gate-status"></div><div data-queue-detail class="queue-detail"></div>' +
      '<div data-sites class="scene-sites"></div>';
    const find = selector => container.querySelector(selector);
    return {
      ctx: find('canvas').getContext('2d'), count: find('[data-count]'), capacity: find('[data-capacity]'),
      queueDetail: find('[data-queue-detail]'), sites: find('[data-sites]'), stop: find('[data-stop]'), gate: find('[data-gate]')
    };
  }

  function paintPanel(panel, config, results, position, updateLabels, showTraffic) {
    const state = sceneData(config, results, position);
    const { samples, total, restricted, capacity, green, background } = state;
    drawMap(panel.ctx, config, samples, state, showTraffic ? backgroundTraffic(background, position) : []);
    if (panel.stop) panel.stop.hidden = !showTraffic || background < 80;
    const direction = config.road.layout === 'gwangmyeong' ? '북행' : '동향';
    const passed = samples.flatMap(site => site.passages).filter(event => event.passedAt <= position * 60).length;
    panel.count.innerHTML = direction + ' 진입 대기 <b>' + total + '대</b>' +
      (total > drawnQueueLimit ? ' <small>(그림 밖 ' + (total - drawnQueueLimit) + '대)</small>' : '');
    panel.count.classList.toggle('busy', total > 0);
    panel.capacity.textContent = restricted ? '공사차량 제한시간' : capacity === null ? '운영일 종료' : direction + ' 잔여 ' + capacity + '대/시';
    const phase = capacity === null ? '운영 종료' : direction + (green ? ' 녹색' : ' 적색');
    panel.gate.innerHTML = '<strong class="' + (green ? 'signal-green' : 'signal-red') + '">● ' + phase + '</strong>' +
      '<span>현재 분 누적 통과 ' + passed + '대 · 반대편 별도 통행</span>';
    if (!updateLabels) return;
    panel.queueDetail.innerHTML = samples.map((now, i) => '<span><i class="legend-dot ' + config.sites[i].id.toLowerCase() +
      '"></i>' + config.sites[i].id + ' 진입 대기 ' + now.roadQueue + '대 · ' +
      (config.sites[i].shared ? '접근·복귀 ' : '별도 경로 ') + now.movements.length + '대</span>').join('');
    panel.sites.innerHTML = config.sites.map((site, i) => siteMarkup(site, results.sites[i], samples[i])).join('');
  }

  function impactMarkup(baseline, candidate, demo) {
    if (!candidate) return '';
    const count = (value, suffix) => Number.isFinite(value) ? money.format(value) + suffix : '—';
    const delay = simulation => simulation.sites.map(site => count(site.successorDelay, '분')).join(' / ');
    const finish = simulation => simulation.sites.map(site => site.finish === null ? '—' : clock(site.finish)).join(' / ');
    if (!candidate.valid) return '<p class="replay-warning">이 조정안은 제약을 위반했습니다. 계산 내역에서 위반 사항을 확인할 수 있습니다.</p>';
    const saving = candidate.gains.map((gain, i) => '<span>' + (i ? 'B ' : 'A ') + count(gain, '원') + '</span>').join('');
    const primary = demo
      ? '<div><span>' + demo.focus + '</span><strong>' + count(demo.value(baseline), demo.unit) +
        ' → ' + count(demo.value(candidate), demo.unit) + '</strong></div>'
      : '<div><span>최대 병목 대기</span><strong>' + baseline.peakQueue + '대 → ' + candidate.peakQueue + '대</strong></div>';
    return '<div class="replay-impact">' + primary +
      (demo
        ? '<div><span>작업 완료 · A / B</span><strong>' + finish(baseline) + ' → ' + finish(candidate) + '</strong></div>'
        : '<div><span>후속작업 지연 · A / B</span><strong>' + delay(baseline) + ' → ' + delay(candidate) + '</strong></div>') +
      '<div><span>모형상 비용 차이 · 기존 − 조정</span><strong>' + saving + '</strong></div></div>';
  }

  function advancePlayback(position, elapsedMs, multiplier, end) {
    return Math.min(end, position + elapsedMs * playbackMinutesPerSecond * multiplier / 1000);
  }

  function mount(target, config, baseline, candidate, dialog, demo) {
    const bounds = simulationBounds(baseline, candidate);
    const demoPosition = demo?.jumpTo?.(baseline, config);
    const gwangmyeong = config.road.layout === 'gwangmyeong';
    const title = gwangmyeong ? '광명뉴타운 4R·5R 시뮬레이션' : '운송·공정 시뮬레이션';
    const context = gwangmyeong ? '2023년 동시 공사 시기 참고 · 공개 구역도 기반' : '기존안과 조정안을 같은 시각에 비교합니다.';
    const note = gwangmyeong
      ? '광이로는 두 구역 사이에 표시했습니다. 차량 경로·교통량·작업계획·비용은 시연 가정입니다. 배치도에 실측 축척은 없습니다.'
      : '가상 배치도 · 실측 축척 없음. 교차로를 지나는 현장은 같은 동향 통과 용량을 사용합니다.';
    target.innerHTML = '<div class="replay-heading"><div><h2>' + title + '</h2>' +
      '<p>' + context + '</p></div>' +
      '<div class="replay-heading-actions"><span class="replay-clock"><span>모의 시각</span><output data-clock aria-live="off"></output></span>' +
      '<button type="button" class="btn presentation-toggle" data-present>발표 모드</button></div></div>' +
      '<div class="replay-panels"><article class="simulation-pane" data-original aria-label="기존안"></article>' +
      (candidate ? '<article class="simulation-pane" data-proposed aria-label="조정안"></article>' :
        '<article class="simulation-pane simulation-empty"><h3>조정안</h3><p>비교할 추천안이 없습니다.</p>' +
        '<button class="btn subtle" type="button" data-candidate-controls>다른 일정 직접 비교</button></article>') + '</div>' +
      '<div class="replay-controls" aria-label="시뮬레이션 재생 제어">' +
      '<button type="button" class="btn secondary" data-play>재생</button>' +
      '<button type="button" class="btn subtle" data-reset>처음</button>' +
      '<button type="button" class="btn subtle" data-peak>' +
      (demoPosition !== undefined ? demo.jumpLabel : candidate ? '대기열 차이' : '최대 대기열') + '</button>' +
      '<button type="button" class="btn subtle" data-end>종료 시점</button>' +
      '<label for="replay-speed">배속</label><select id="replay-speed" title="1배는 실제 1초당 모의 6분">' +
      '<option value="0.5">0.5배</option><option value="1" selected>1배</option>' +
      '<option value="1.5">1.5배</option><option value="2">2배</option></select>' +
      '<label class="traffic-toggle"><input type="checkbox" data-traffic checked><i aria-hidden="true"></i>버스·승용차 표시</label>' +
      '<div class="replay-slider"><span>' + clock(bounds.start) + '</span><input data-time type="range" min="' +
      bounds.start + '" max="' + bounds.end + '" step="1" aria-label="시뮬레이션 시각"><span>' +
      clock(bounds.end) + '</span></div></div>' +
      impactMarkup(baseline, candidate, demo) +
      '<p class="replay-note">' + note + '</p>';
    const find = selector => target.querySelector(selector);
    const output = find('[data-clock]');
    const time = find('[data-time]');
    const play = find('[data-play]');
    const speed = find('#replay-speed');
    const traffic = find('[data-traffic]');
    const present = find('[data-present]');
    const original = makePanel(find('[data-original]'), '기존안', null, gwangmyeong);
    const shift = candidate?.offsets.map((offset, i) => {
      const id = config.sites[i].id;
      return id + (offset === 0 ? ' 유지' : ' ' + Math.abs(offset) + '분 ' + (offset < 0 ? '앞당김' : '늦춤'));
    }).join(' · ');
    const proposed = candidate ? makePanel(find('[data-proposed]'), candidate.valid ? '조정안' : '조정안 · 제약 위반', shift, gwangmyeong) : null;
    const holder = target.parentNode;
    const sibling = target.nextSibling;
    let minute = -1;
    const highlight = Math.min(bounds.end, demoPosition ?? bounds.peak + 59 / 60);
    let position = highlight;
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
      }
      output.value = clock(minute) + (minute === 1440 ? '' : ':' + String(Math.floor(value * 60 + 1e-8) % 60).padStart(2, '0'));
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
    find('[data-peak]').addEventListener('click', () => seek(highlight));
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

  const replay = { mount, sampleSite, simulationBounds, advancePlayback, backgroundTraffic, vehiclePose, vehicleRoute };
  if (typeof module !== 'undefined' && module.exports) module.exports = replay;
  else root.SiteFairReplay = replay;
})(globalThis);
