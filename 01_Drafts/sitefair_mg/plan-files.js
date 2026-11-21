// Browser/Node CSV support for the same configuration shape as a saved JSON plan.
(function (root) {
  'use strict';

  const header = ['구분', '항목', '값', '단위'];
  const meta = [['provenance', 'assumed · estimated · actual'], ['source', '출처와 가정'], ['step', '분']];
  const sites = [
    ['name', '현장명'], ['shared', 'TRUE · FALSE'], ['volume', 'm³'], ['payload', 'm³/회'],
    ['rate', 'm³/시'], ['storage', 'm³'], ['fleet', '대'], ['interval', '분'],
    ['lead', '분'], ['access', '분'], ['handling', '분'], ['turnaround', '분'],
    ['start', 'HH:MM'], ['earliest', 'HH:MM'], ['predecessor', 'HH:MM'], ['latest', 'HH:MM'],
    ['successor', 'HH:MM'], ['flex', '분'], ['truckRate', '원/대·시'], ['equipmentRate', '원/시'],
    ['laborRate', '원/시'], ['changeFixed', '원'], ['changeRate', '원/시']
  ];
  const interval = [['from', 'HH:MM'], ['to', 'HH:MM']];
  const band = [...interval, ['capacity', '대/시'], ['background', '대/시']];
  const signal = [['cycle', '초'], ['green', '초']];
  const road = [['name', '교차로 접근부 이름']];
  const layout = ['layout', 'generic · gwangmyeong'];

  function parseRows(text) {
    text = text.replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let value = '';
    let inside = false;
    let closed = false;
    const finish = () => { row.push(value.trim()); value = ''; closed = false; };
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (inside) {
        if (char !== '"') value += char;
        else if (text[i + 1] === '"') { value += '"'; i++; }
        else { inside = false; closed = true; }
      } else if (char === ',') finish();
      else if (char === '\r' || char === '\n') {
        if (char === '\r' && text[i + 1] === '\n') i++;
        finish();
        if (row.some(Boolean)) rows.push(row);
        row = [];
      } else if (char === '"' && !value && !closed) inside = true;
      else if (char === '"' || (closed && char.trim())) throw new Error('CSV의 따옴표 형식을 확인하세요.');
      else value += char;
    }
    if (inside) throw new Error('CSV에 닫히지 않은 따옴표가 있습니다.');
    finish();
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }

  function numberValue(value, label, time) {
    if (time && /^\d{1,2}:\d{2}$/.test(value)) {
      const [hour, minute] = value.split(':').map(Number);
      if (hour < 24 && minute < 60 || hour === 24 && minute === 0) return hour * 60 + minute;
    } else if (time ? /^\d+$/.test(value) : /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) {
      const result = Number(value);
      if (Number.isFinite(result)) return result;
    }
    throw new Error(label + (time ? '에 HH:MM 또는 자정 이후 분을 입력하세요.' : '에 숫자를 입력하세요.'));
  }

  function parse(text) {
    const rows = parseRows(text);
    const first = rows.shift();
    if (!first || first.length !== header.length || !header.every((key, i) => first[i] === key)) {
      throw new Error('CSV 템플릿의 머리글을 사용하세요. Excel에서는 CSV UTF-8 형식으로 저장하세요.');
    }
    const groups = new Map();
    for (const row of rows) {
      const [group, key, value] = row;
      if (row.length !== 4 || !group || !key) throw new Error('CSV는 구분·항목·값·단위 4열을 사용합니다.');
      if (!groups.has(group)) groups.set(group, new Map());
      const items = groups.get(group);
      if (items.has(key)) throw new Error(group + '의 ' + key + ' 항목이 중복됩니다.');
      items.set(key, value);
    }
    function section(group, keys) {
      const items = groups.get(group) ?? new Map();
      const result = Object.fromEntries(keys.map(([key, unit]) => {
        const label = group + ' / ' + key;
        const value = items.get(key);
        if (!value) throw new Error(label + ' 값이 비어 있습니다.');
        items.delete(key);
        if (key === 'shared') {
          if (!/^(true|false)$/i.test(value)) throw new Error(label + '에 TRUE 또는 FALSE를 입력하세요.');
          return [key, value.toLowerCase() === 'true'];
        }
        const parsed = ['name', 'source', 'provenance', 'layout'].includes(key) ? value : numberValue(value, label, unit === 'HH:MM');
        return [key, parsed];
      }));
      if (items.size) throw new Error(group + '에 인식할 수 없는 항목이 있습니다. 템플릿의 항목명을 사용하세요.');
      groups.delete(group);
      return result;
    }
    const ordered = prefix => [...groups.keys()]
      .filter(group => new RegExp('^' + prefix + '[1-9][0-9]*$').test(group))
      .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)));
    const config = {
      ...section('plan', meta),
      road: { ...section('road', groups.get('road')?.has('layout') ? [...road, layout] : road),
        ...(groups.has('signal') ? { signal: section('signal', signal) } : {}),
        bands: ordered('band').map(group => section(group, band)),
        blocks: ordered('limit').map(group => section(group, interval)) },
      sites: ['A', 'B'].map(id => ({
        ...section(id, id === 'B' ? [...sites, ['maxGap', '분']] : sites),
        id, kind: id === 'A' ? 'earth' : 'pour'
      }))
    };
    if (groups.size) throw new Error('인식할 수 없는 구분 · ' + [...groups.keys()].join(', '));
    return config;
  }

  function template(config) {
    const rows = [header];
    function add(group, values, specs) {
      for (const [key, unit] of specs) {
        const value = values[key];
        const output = unit === 'HH:MM'
          ? String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0')
          : typeof value === 'boolean' ? String(value).toUpperCase() : value;
        rows.push([group, key, output, unit]);
      }
    }
    add('plan', config, meta);
    add('road', config.road, config.road.layout === undefined ? road : [...road, layout]);
    if (config.road.signal) add('signal', config.road.signal, signal);
    config.road.bands.forEach((values, i) => add('band' + (i + 1), values, band));
    config.road.blocks.forEach((values, i) => add('limit' + (i + 1), values, interval));
    config.sites.forEach(site => add(site.id, site, site.id === 'B' ? [...sites, ['maxGap', '분']] : sites));
    const csv = value => {
      const text = String(value);
      return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
    };
    return '\uFEFF' + rows.map(row => row.map(csv).join(',')).join('\r\n') + '\r\n';
  }

  const planFiles = { parse, template };
  if (typeof module !== 'undefined' && module.exports) module.exports = planFiles;
  else root.SiteFairPlanFiles = planFiles;
})(globalThis);
