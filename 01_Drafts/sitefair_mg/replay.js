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
    for (const request of requests) {
      const { leg, ready, passed, serviceStart, trip } = request;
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
      roadQueue, inboundQueue, outboundQueue, waiting, movements, gateQueue, servicing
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
  const siteX = [176, 470];
  const mapWidth = 640;
  const mapHeight = 344;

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

  function yards(ctx, samples) {
    for (const [i, now] of samples.entries()) {
      const x = 32 + i * 301;
      const stalled = now.phase === 'paused' || now.phase === 'reduced';
      plate(ctx, x, 217, 274, 100, 11, stalled ? '#352e25' : i ? '#242e51' : '#213d39',
        stalled ? '#efb56d' : i ? '#68689d' : '#4b8b79');
      if (stalled) {
        for (let stripe = x + 13; stripe < x + 250; stripe += 15) {
          line(ctx, [[stripe, 222], [stripe + 8, 232]], '#ac8556', 1);
        }
      }
      if (i) {
        for (let col = 0; col < 3; col++) {
          for (let row = 0; row < 2; row++) {
            plate(ctx, x + 27 + col * 43, 250 + row * 22, 34, 14, 2, '#485478', '#858dc6');
          }
        }
        for (let row = 0; row < 3; row++) {
          line(ctx, [[x + 173, 250 + row * 16], [x + 240, 250 + row * 16]], '#7f86b4', 2, [5, 5]);
        }
      } else {
        for (let row = 0; row < 3; row++) {
          line(ctx, [[x + 27, 253 + row * 13], [x + 98, 245 + row * 13], [x + 129, 253 + row * 13]],
            stalled ? '#a7824d' : '#588f81', 2, [9, 5]);
        }
        plate(ctx, x + 169, 261, 79, 32, 5, '#293c41', '#577970');
        plate(ctx, x + 183, 266, 49, 21, 2, '#49685e', '#86a899');
      }
      if (now.servicing) truck(ctx, siteX[i] + 29, 292, i);
      for (let queue = 0; queue < Math.min(now.gateQueue, 2); queue++) {
        truck(ctx, siteX[i] - 32 - queue * 30, 291, i, 0, true);
      }
    }
  }

  function drawMap(ctx, config, samples, restricted) {
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.fillStyle = '#182639';
    ctx.fillRect(0, 0, mapWidth, mapHeight);
    for (let x = 0; x < mapWidth; x += 24) line(ctx, [[x, 0], [x, mapHeight]], '#233349', 1);
    for (let y = 0; y < mapHeight; y += 24) line(ctx, [[0, y], [mapWidth, y]], '#233349', 1);
    yards(ctx, samples);

    for (const [i, site] of config.sites.entries()) {
      const x = siteX[i];
      const bend = i === 0 ? 86 : 570;
      const route = site.shared ? [[x, 166], [x, 241]] : [[bend, 202], [x, 202], [x, 241]];
      line(ctx, route, '#52647a', 38);
      line(ctx, route, '#2d3c50', 34);
      line(ctx, route, '#7f90a6', 1.2, [5, 5]);
    }
    plate(ctx, 18, 76, 604, 102, 11, '#34435a', '#62748a');
    line(ctx, [[25, 128], [615, 128]], '#a7b4c6', 1.5, [9, 7]);
    for (const [i, site] of config.sites.entries()) {
      if (!site.shared) continue;
      const x = siteX[i];
      plate(ctx, x - 9, 160, 18, 18, 2, '#52617a');
      line(ctx, [[x - 14, 182], [x + 14, 182]], accents[i], 1.5);
    }
    plate(ctx, 226, 79, 188, 96, 5, restricted ? '#59363c' : '#364d63', restricted ? '#eb9a9f' : '#6f91ae');
    line(ctx, [[233, 128], [407, 128]], '#aabac9', 1.1, [8, 6]);
    for (const [y, direction] of [[105, 1], [151, -1]]) {
      for (const x of [62, 552]) {
        line(ctx, [[x - direction * 12, y], [x + direction * 9, y]], '#afbed1', 1.5);
        line(ctx, [[x + direction * 3, y - 4], [x + direction * 9, y], [x + direction * 3, y + 4]], '#afbed1', 1.5);
      }
      const next = samples.flatMap((site, i) =>
        site.waiting.filter(item => item.leg === (direction === 1 ? 'in' : 'out')).map(item => ({ ...item, site: i }))
      ).sort((a, b) => a.ready - b.ready);
      next.slice(0, 5).forEach((entry, j) => {
        truck(ctx, (direction === 1 ? 391 : 249) - direction * j * 35, y, entry.site, direction === 1 ? 0 : Math.PI, true);
      });
    }
    for (const [i, now] of samples.entries()) {
      const shared = config.sites[i].shared;
      for (const move of now.movements) {
        const towardSite = move.leg === 'in';
        const progress = towardSite ? move.progress : 1 - move.progress;
        const side = towardSite ? -8 : 8;
        const x = siteX[i] + side;
        const bend = i === 0 ? 86 : 570;
        if (!shared && progress < .52) {
          truck(ctx, bend + (siteX[i] - bend) * (progress / .52), 202 + side, i,
            (i === 0) === towardSite ? 0 : Math.PI);
        } else {
          const y = shared ? 179 + progress * 65 : 202 + (progress - .52) * 41 / .48;
          truck(ctx, x, y, i, towardSite ? Math.PI / 2 : -Math.PI / 2);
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
    return { samples, total, restricted, capacity };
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
      '<div class="scene-map"><canvas width="1280" height="688" aria-hidden="true"></canvas>' +
      '<span class="map-pill map-road">공유 병목</span><span data-capacity class="map-pill map-capacity"></span>' +
      '<span class="map-pill map-a">A · 덤프트럭</span><span class="map-pill map-b">B · 레미콘</span></div>' +
      '<div data-queue-detail class="queue-detail"></div><div data-sites class="scene-sites"></div>';
    const find = selector => container.querySelector(selector);
    return {
      ctx: find('canvas').getContext('2d'), count: find('[data-count]'), capacity: find('[data-capacity]'),
      queueDetail: find('[data-queue-detail]'), sites: find('[data-sites]')
    };
  }

  function paintPanel(panel, config, results, position, updateLabels) {
    const { samples, total, restricted, capacity } = sceneData(config, results, position);
    drawMap(panel.ctx, config, samples, restricted);
    if (!updateLabels) return;
    panel.count.innerHTML = '병목 대기 <b>' + total + '대</b>';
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
      '<label for="replay-speed">속도</label><select id="replay-speed"><option value="2">느리게</option>' +
      '<option value="6" selected>기본</option><option value="15">빠르게</option></select>' +
      '<div class="replay-slider"><span>' + clock(bounds.start) + '</span><input data-time type="range" min="' +
      bounds.start + '" max="' + bounds.end + '" step="1" aria-label="시뮬레이션 시각"><span>' +
      clock(bounds.end) + '</span></div></div>' +
      impactMarkup(baseline, candidate) +
      '<p class="replay-note">차량은 계산 기록을 따라 움직입니다. 도로와 차량 위치는 시연용 개념도입니다.</p>';
    const find = selector => target.querySelector(selector);
    const output = find('[data-clock]');
    const time = find('[data-time]');
    const play = find('[data-play]');
    const speed = find('#replay-speed');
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

    function draw(value, force = false) {
      const nextMinute = Math.floor(value);
      const update = force || nextMinute !== minute;
      if (update) {
        minute = nextMinute;
        time.value = minute;
        time.setAttribute('aria-valuetext', clock(minute));
        output.value = clock(minute);
      }
      paintPanel(original, config, baseline, value, update);
      if (proposed) paintPanel(proposed, config, candidate, value, update);
    }

    function pause() {
      if (handle !== null) cancelAnimationFrame(handle);
      handle = null;
      last = null;
      lastPaint = null;
      play.textContent = '재생';
    }

    function seek(value) {
      pause();
      position = value;
      draw(value, true);
    }

    function tick(timestamp) {
      if (last !== null) position = Math.min(bounds.end, position + Math.min(100, timestamp - last) * Number(speed.value) / 1000);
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
        if (minute >= bounds.end) seek(bounds.start);
        play.textContent = '일시정지';
        handle = requestAnimationFrame(tick);
      }
    });
    time.addEventListener('input', () => seek(Number(time.value)));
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

  const replay = { mount, sampleSite, simulationBounds };
  if (typeof module !== 'undefined' && module.exports) module.exports = replay;
  else root.SiteFairReplay = replay;
})(globalThis);
