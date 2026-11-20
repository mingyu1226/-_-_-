// The replay reads existing engine events. Icon positions describe stages, not GPS locations.
(function (root) {
  'use strict';

  const phaseLabel = {
    scheduled: '작업 전', working: '작업 중', reduced: '작업량 감소',
    paused: '작업 중단', handling: '반출 마무리', done: '작업 완료', unfinished: '당일 미완료'
  };
  const volume = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });
  const clock = t => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');

  function sampleSite(settings, result, time) {
    const { requests, loads, frames } = result;
    const first = frames[0];
    const frame = first && time >= first.t ? frames[Math.min(time - first.t, frames.length - 1)] : null;
    const finished = new Map(loads.map(load => [load.trip, load.finished]));
    let roadQueue = 0;
    let inboundQueue = 0;
    let outboundQueue = 0;
    const movements = [];
    let gateQueue = 0;
    let servicing = 0;
    for (const request of requests) {
      const { leg, ready, passed, serviceStart, trip } = request;
      if (settings.shared && ready <= time && (passed === null || passed > time)) {
        roadQueue++;
        if (leg === 'in') inboundQueue++;
        else outboundQueue++;
      }
      if (leg !== 'in' || passed === null || passed > time) continue;
      const arrival = passed + settings.access;
      const finish = finished.get(trip);
      if (time < arrival) {
        movements.push({ leg: 'in', progress: (time - passed) / settings.access });
      } else if (finish !== undefined && finish <= time && time < finish + settings.access) {
        movements.push({ leg: 'out', progress: (time - finish) / settings.access });
      } else if (finish === undefined || time < finish) {
        if (serviceStart === undefined || serviceStart > time) gateQueue++;
        else servicing++;
      }
    }
    return {
      phase: frame?.phase ?? 'scheduled', worked: frame?.worked ?? 0,
      handled: frame?.handled ?? 0, stock: frame?.stock ?? 0,
      roadQueue, inboundQueue, outboundQueue, movements, gateQueue, servicing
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

  function symbols(count, color) {
    return Array.from({ length: Math.min(6, count) }, () => '<i class="vehicle ' + color + '"></i>').join('') +
      (count > 6 ? '<small>+' + (count - 6) + '</small>' : '');
  }

  function siteMarkup(settings, actual, now) {
    const tint = settings.id.toLowerCase();
    const highlighting = now.phase === 'paused' || now.phase === 'reduced' ? ' phase-alert' : '';
    const show = n => volume.format(n);
    const kind = settings.kind === 'earth' ? '토공 · 덤프' : '타설 · 레미콘';
    return '<div class="scene-work ' + tint + '"><div class="scene-work-top"><strong>' + settings.id + ' · ' + kind +
      '</strong><span class="work-phase' + highlighting + '">' + phaseLabel[now.phase] + '</span></div>' +
      '<progress value="' + now.worked + '" max="' + settings.volume + '" aria-label="' + settings.id + ' 작업량"></progress>' +
      '<div class="scene-work-stats"><span>' + show(now.worked) + ' / ' + show(settings.volume) + ' m³</span>' +
      '<span>' + now.handled + '/' + actual.trips + '회</span></div>' +
      '<div class="scene-buffer">' + (settings.kind === 'earth' ? '적치량' : '공급 여유분') + ' ' +
      show(now.stock) + ' / ' + show(settings.storage) + ' m³</div></div>';
  }

  function paintPanel(container, config, results, minute, label) {
    const samples = config.sites.map((settings, i) => sampleSite(settings, results.sites[i], minute));
    const total = samples.reduce((sum, site) => sum + site.roadQueue, 0);
    const restricted = config.road.blocks.some(block => block.from <= minute && minute < block.to);
    const band = config.road.bands.find(row => row.from <= minute && minute < row.to);
    const capacity = band ? Math.max(0, band.capacity - band.background) : null;
    container.innerHTML =
      '<div class="scene-head"><h4>' + label + '</h4><span class="scene-queue' + (total ? ' busy' : '') +
      '">병목 대기 <b>' + total + '대</b></span></div>' +
      '<div class="scene"><div class="scene-road-title"><span>공유 병목</span><span>' +
      (restricted ? '통행 제한시간' : capacity === null ? '운영일 종료' : '여유 ' + capacity + '대/시') + '</span></div>' +
      '<div class="scene-road' + (restricted ? ' restricted' : '') + '">' +
      samples.map((site, i) => '<div class="road-queue" title="진입 ' + site.inboundQueue + '대 · 복귀 ' + site.outboundQueue + '대"><span>' + config.sites[i].id +
        '</span><div class="vehicle-list" aria-hidden="true">' + symbols(site.roadQueue, i ? 'b' : 'a') +
        '</div><b>' + site.roadQueue + '대</b></div>').join('') + '</div>' +
      '<div class="scene-links">' + samples.map((site, i) => {
        const shared = config.sites[i].shared;
        return '<div class="scene-link"><span class="scene-stem' + (shared ? '' : ' bypass') +
          '"></span><div class="scene-travel' + (shared ? '' : ' bypass') + '" aria-hidden="true">' +
          site.movements.map(({ leg, progress }) => {
            const position = leg === 'in' ? 8 + progress * 84 : 92 - progress * 84;
            return '<i class="vehicle ' + (i ? 'b' : 'a') + ' motion-' + leg + '" style="left:' + position + '%"></i>';
          }).join('') + '</div><span>' + (shared ? '접근·복귀' : '별도 경로') + ' ' + site.movements.length + '대</span>' +
          '<span>현장 대기 ' + site.gateQueue + ' · 상하차 ' + site.servicing + '</span></div>';
      }).join('') + '</div>' +
      '<div class="scene-sites">' + config.sites.map((settings, i) => siteMarkup(settings, results.sites[i], samples[i])).join('') +
      '</div></div>';
  }

  function mount(target, config, baseline, candidate) {
    const bounds = simulationBounds(baseline, candidate);
    target.innerHTML = '<div class="replay-heading"><div><h3>2D 운송·작업 시뮬레이션</h3>' +
      '<p>두 현장의 차량과 작업 상태를 분 단위로 확인합니다.</p></div>' +
      '<span class="replay-clock"><span>모의 시각</span><output data-clock aria-live="off"></output></span></div>' +
      '<div class="replay-controls" aria-label="시뮬레이션 재생 제어">' +
      '<button type="button" class="btn secondary" data-play>재생</button>' +
      '<button type="button" class="btn subtle" data-reset>처음</button>' +
      '<button type="button" class="btn subtle" data-peak>대기열 차이 보기</button>' +
      '<label for="replay-speed">속도</label><select id="replay-speed"><option value="2">느리게</option>' +
      '<option value="6" selected>기본</option><option value="15">빠르게</option></select>' +
      '<div class="replay-slider"><span>' + clock(bounds.start) + '</span><input data-time type="range" min="' +
      bounds.start + '" max="' + bounds.end + '" step="1" aria-label="시뮬레이션 시각"><span>' +
      clock(bounds.end) + '</span></div></div>' +
      '<div class="replay-panels"><article class="simulation-pane" data-original aria-label="기존안"></article>' +
      (candidate ? '<article class="simulation-pane" data-proposed aria-label="조정안"></article>' :
        '<article class="simulation-pane simulation-empty"><h4>조정안</h4><p>비교할 추천안이 없습니다.</p>' +
        '<a href="#candidate-controls">다른 일정 직접 비교</a></article>') + '</div>' +
      '<p class="replay-note">병목 대기 아이콘과 현장 접근 차량은 계산 기록을 재생합니다. 차량 위치와 경로는 개념도입니다.</p>';
    const find = selector => target.querySelector(selector);
    const output = find('[data-clock]');
    const time = find('[data-time]');
    const play = find('[data-play]');
    const speed = find('#replay-speed');
    const peak = find('[data-peak]');
    peak.textContent = candidate ? '대기열 차이 보기' : '최대 대기열 보기';
    const original = find('[data-original]');
    const proposed = find('[data-proposed]');
    let minute = bounds.peak;
    let position = minute;
    let handle = null;
    let last = null;

    function draw(value) {
      minute = value;
      time.value = value;
      time.setAttribute('aria-valuetext', clock(value));
      output.value = clock(value);
      paintPanel(original, config, baseline, value, '기존안');
      if (proposed) paintPanel(proposed, config, candidate, value, candidate.valid ? '조정안' : '조정안 · 제약 위반');
    }

    function pause() {
      if (handle !== null) cancelAnimationFrame(handle);
      handle = null;
      last = null;
      play.textContent = '재생';
    }

    function seek(value) {
      pause();
      position = value;
      draw(value);
    }

    function tick(timestamp) {
      if (last !== null) position = Math.min(bounds.end, position + Math.min(100, timestamp - last) * Number(speed.value) / 1000);
      last = timestamp;
      const value = Math.floor(position);
      if (value !== minute) draw(value);
      if (value < bounds.end) handle = requestAnimationFrame(tick);
      else pause();
    }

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
    peak.addEventListener('click', () => seek(bounds.peak));
    draw(minute);
    return pause;
  }

  const replay = { mount, sampleSite, simulationBounds };
  if (typeof module !== 'undefined' && module.exports) module.exports = replay;
  else root.SiteFairReplay = replay;
})(globalThis);
