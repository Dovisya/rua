import {bindFocus} from './focus.js';
// All readings are from the industrial PC, including while the user previews a simulated pose.
let paused=false;
const byId = id => document.getElementById(id);
const WINDOW_MS = 6000;
const readAge = value => {
  if (value == null || value === '') return null;
  const age = Number(value);
  if (!Number.isFinite(age) || age < 0) throw Error('stale');
  return age;
};

function status(panel, key, label) {
  panel.dataset.feed = key;
  const signal = panel.querySelector('.signal');
  if (signal.textContent !== label) signal.textContent = label;
}

// Use independent, serial polls so slow image decoding cannot queue additional requests.
function monitor(url, feed, interval, maxAge) {
  let timer, expiry, active;
  let failures = 0;
  async function tick() {
    if (document.hidden||paused) return;
    const started = performance.now();
    const request = new AbortController();
    active = request;
    const timeout = setTimeout(() => request.abort(), 2200);
    try {
      const response = await fetch(url, {cache: 'no-store', signal: request.signal});
      if (!response.ok) throw Error(response.headers.get('X-Camera-Error') || 'offline');
      const data = await feed.decode(response);
      try {
        if (request !== active) return;
        const age = Math.round((data.age ?? 0) + performance.now() - started);
        if (age >= maxAge || request.signal.aborted) throw Error('stale');
        feed.show(data, age);
        clearTimeout(expiry);
        expiry = setTimeout(() => feed.clear('stale'), maxAge - age);
        failures = 0;
      } finally {
        data.image?.close();
      }
    } catch (err) {
      if (request !== active) return;
      clearTimeout(expiry);
      feed.clear(err.message);
      failures++;
    } finally {
      clearTimeout(timeout);
      if (request === active) {
        active = null;
        const next = failures ? Math.min(2200, failures * 500) : interval - (performance.now() - started);
        timer = setTimeout(tick, Math.max(10, next));
      }
    }
  }
  function reset() {
    clearTimeout(timer);
    clearTimeout(expiry);
    active?.abort();
    active = null;
    failures = 0;
    feed.clear(paused?'paused':'waiting');
    if (!document.hidden) tick();
  }
  document.addEventListener('visibilitychange', reset);
  document.addEventListener('ruafeeds', reset);
  reset();
}

function bindCenterGuide(panel, canvas) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'aim-toggle';
  toggle.setAttribute('aria-label', canvas.getAttribute('aria-label') + '中心参考线');
  toggle.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5"/><path d="M12 2v6m0 8v6M2 12h6m8 0h6"/></svg>';
  panel.querySelector('.enlarge').before(toggle);

  const lines = 'M12 18h12M18 12v12M3 8V3h5m20 0h5v5M3 28v5h5m20 0h5v-5';
  canvas.insertAdjacentHTML('afterend',
    `<svg class="aim-mark" aria-hidden="true" viewBox="0 0 36 36" hidden><path d="${lines}"/><path d="${lines}"/></svg>`);
  const mark = canvas.nextElementSibling;
  function setGuide(on) {
    toggle.setAttribute('aria-pressed', String(on));
    toggle.title = (on ? '隐藏' : '显示') + '中心参考线 · 仅标示画面中心，未经空间标定';
    mark.toggleAttribute('hidden', !on);
  }
  setGuide(false);
  toggle.addEventListener('click', () => setGuide(toggle.getAttribute('aria-pressed') !== 'true'));
}

function camera(index, simple) {
  const panel = byId('camera' + index);
  const canvas = panel.querySelector('canvas');
  const context = canvas.getContext('2d', {alpha: false});
  const caption = panel.querySelector('.caption');
  const dimensions = panel.querySelector('.dimensions');
  const ageText = panel.querySelector('.frame-age');
  const absent = panel.querySelector('.no-frame');
  let frameId = null, lastReceived = null;
  absent.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="5" width="14" height="14" rx="3"/><path d="M16 10l6-4v12l-6-4"/></svg><span></span>';
  bindFocus(panel);
  if (!simple) bindCenterGuide(panel, canvas);
  monitor('/api/camera/' + index, {
    async decode(response) {
      const age = readAge(response.headers.get('X-Age-Ms'));
      const id = response.headers.get('X-Frame-Id');
      const blob = await response.blob();
      if (blob.type !== 'image/jpeg') throw Error('format');
      if (id && id === frameId) return {age, id};
      return {age, id, image: await createImageBitmap(blob)};
    },
    show({image, id, age}, elapsed) {
      if (image) {
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width;
          canvas.height = image.height;
        }
        context.drawImage(image, 0, 0);
        dimensions.textContent = image.width + ' × ' + image.height;
        frameId = id;
        lastReceived = Date.now();
        canvas.dataset.frameId = id ?? '';
      }
      canvas.hidden = caption.hidden = false;
      absent.hidden = true;
      ageText.textContent = age == null ? '帧龄未知' : '帧龄 ≈ ' + elapsed + ' ms';
      status(panel, age == null ? 'unknown' : 'live', age == null ? '已接收' : '实时');
    },
    clear(reason) {
      const waiting = reason === 'waiting';
      if (waiting || reason === 'paused') lastReceived = null;
      canvas.hidden = caption.hidden = true;
      frameId = null;
      delete canvas.dataset.frameId;
      context.clearRect(0, 0, canvas.width, canvas.height);
      absent.hidden = false;
      if (reason==='paused'||reason==='no-signal') {
        absent.lastElementChild.textContent=paused?'已暂停预览':'未收到视频信号，请检查画面来源';
        status(panel,'lost',paused?'已暂停':'无信号');
        return;
      }
      const note = absent.lastElementChild;
      if (lastReceived == null) {
        note.textContent = waiting ? '等待画面' : '尚未收到有效画面，正在重连';
        status(panel, waiting ? 'waiting' : 'lost', waiting ? '连接中' : '未出图');
      } else {
        const time = new Date(lastReceived).toTimeString().slice(0, 8);
        note.textContent = (reason === 'stale' ? '画面已过期' : '画面中断') + '，正在重连';
        note.append(document.createElement('br'), '最后收图 ' + time);
        status(panel, 'lost', '已断流');
      }
    }
  }, 100, 1000);
}

function forceSensor() {
  const panel = byId('force');
  const grid = panel.querySelector('.force-grid');
  const ageText = byId('forceAge');
  const samples = [];
  const axes = ['Fx', 'Fy', 'Fz', 'Tx', 'Ty', 'Tz'].map((label, i) => {
    const cell = document.createElement('div');
    cell.className = 'force-cell';
    const color = ['#c74653', '#14845f', '#416bd6'][i % 3];
    cell.innerHTML = '<div class="line"><b>' + label + '</b><span class="reading">—</span></div>' +
      '<svg aria-hidden="true" viewBox="0 0 120 32" preserveAspectRatio="none">' +
      '<path d="M0 16H120" stroke="#e1e6f0" stroke-dasharray="2 2"/>' +
      '<path fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>';
    cell.querySelector('b').style.color = color;
    const path = cell.querySelector('path:last-child');
    path.setAttribute('stroke', color);
    grid.append(cell);
    return {number: cell.querySelector('.reading'), path};
  });
  function graph(time) {
    // Same zero-centered range for all forces, separate shared range for torques.
    const scales = [0.01, 0.001];
    for (const point of samples) {
      point.values.forEach((v, i) => {
        const group = i < 3 ? 0 : 1;
        scales[group] = Math.max(scales[group], Math.abs(v));
      });
    }
    axes.forEach(({path}, i) => {
      const scale = scales[i < 3 ? 0 : 1];
      path.setAttribute('d', samples.map((point, j) => {
        const x = 120 * (1 - (time - point.time) / WINDOW_MS);
        const y = 16 - 14 * point.values[i] / scale;
        return (j ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
      }).join(''));
    });
  }
  monitor('/api/force', {
    async decode(response) {
      const {values, ageMs, unit, seq, error} = await response.json();
      if (error || !Array.isArray(values) || values.length !== 6 || !values.every(Number.isFinite)) {
        throw Error(error || 'format');
      }
      return {values, age: readAge(ageMs), seq, unit};
    },
    show({values, age, unit, seq}, elapsed) {
      ageText.textContent = age == null ? '时间未知' : '≈ ' + elapsed + ' ms';
      if (seq != null && samples.at(-1)?.seq === seq) return;
      const time = performance.now();
      samples.push({time, values, seq});
      while (samples[0].time < time - WINDOW_MS) samples.shift();
      axes.forEach(({number}, i) => {
        const v = values[i], places = i < 3 ? 2 : 3;
        number.textContent = Number(v.toFixed(places)) === 0 ? (0).toFixed(places) : v.toFixed(places);
      });
      graph(time);
      byId('forceUnits').textContent = unit || '力 N　力矩 N·m';
      status(panel, age == null ? 'unknown' : 'live', age == null ? '已接收' : '实时');
    },
    clear(reason) {
      samples.length = 0;
      axes.forEach(({number, path}) => {
        number.textContent = '—';
        path.removeAttribute('d');
      });
      ageText.textContent = '';
      if (reason === 'paused') status(panel,'waiting','已暂停');
      else if (reason === 'waiting') status(panel, 'waiting', '连接中');
      else status(panel, 'lost', reason === 'stale' ? '数据过期' : '未收到数据');
    }
  }, 100, 500);
}

export function initTelemetry(simple = false) {
  camera(0, simple);
  camera(1, simple);
  if (simple) return;
  forceSensor();
  const toggle=byId('pauseFeeds');
  toggle.onclick=()=>{
    paused=!paused;
    toggle.textContent=paused?'恢复实时预览':'暂停预览，释放相机与力传感器';
    document.dispatchEvent(new Event('ruafeeds'));
  };
}
