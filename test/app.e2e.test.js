// app.js в настоящем браузере: тест поднимает server.js (временная папка
// данных), раздаёт статику из корня репозитория, подменяет адрес сервера в
// index.html и входит через форму, как пользователь. Покрытие app.js (V8)
// пишется в coverage/app/lcov.info — его читает crapper.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { API_KEY, startServer, json, bearer } = require('../server/test/harness');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) { chromium = null; }

const ROOT = path.join(__dirname, '..');
const PROD_SERVER = /window\._HM_SERVER_URL = '[^']*'/;
const USERS = {
  boss: { role: 'admin', password: 'boss-pass-123' },
  viewer: { role: 'comdep', password: 'viewer-pass-123' },
  guest: { role: 'other', password: 'guest-pass-123' },
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

function serveStatic() {
  const srv = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => srv.listen(0, '127.0.0.1', () => resolve({
    base: `http://127.0.0.1:${srv.address().port}`,
    stop: () => new Promise(r => srv.close(r)),
  })));
}

// В облачном контейнере внешние CDN (Leaflet, шрифты) идут через прокси
// окружения; без прокси браузер ходит напрямую. Статика и сервер — на разных
// портах loopback: проверка Local Network Access в Chromium с прокси такие
// запросы режет, поэтому в тесте она выключена.
function launchOptions() {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const opts = { args: ['--disable-features=LocalNetworkAccessChecks'] };
  if (proxy) opts.proxy = { server: proxy, bypass: '<-loopback>,127.0.0.1,localhost' };
  return opts;
}

// Базовая выгрузка для карт Узбекистана.
const DATASET = {
  _app: 'hm-data',
  cig: { name: 'Сигареты', recs: [{ lat: 41.3, lon: 69.25, vol: 5, fil: 'Ташкент', name: 'A' }] },
  sticks: { name: 'Стики', recs: [] },
};

// Карта «other» получает состояние, где каждая настройка не по умолчанию.
const RICH_STATE = require('./app-state.fixture');
// Карта «kg» — слой больше порога, который грузится фрагментами
// (CHUNK_LAYER_MIN_RECORDS в app.js); у части записей все текстовые поля.
const BIG_RECS = Array.from({ length: 12500 }, (_, i) => {
  const r = { lat: +(42.8 + (i % 500) / 10000).toFixed(5), lon: +(74.5 + Math.floor(i / 500) / 1000).toFixed(5), vol: (i % 7) + 1 };
  if (i % 3 === 0) r.name = 'Точка ' + (i % 40);
  if (i % 5 === 0) Object.assign(r, { addr: 'ул. ' + (i % 11), code: 'K' + i, hours: '9-18' });
  if (i % 4 === 0) r.x = { Канал: i % 8 ? 'Розница' : 'HoReCa', Сегмент: 'S' + (i % 3) };
  return r;
});
const BIG_STATE = { _app: 'hm-br', heatKeys: ['custom_big'], layers: { custom_big: { _userData: true, name: 'Большой', color: '#e31a1c', visible: true, recs: BIG_RECS } } };

async function seed(api) {
  const res = await api.request('/auth/login', json({ username: 'boss', password: USERS.boss.password }));
  const { token } = await res.json();
  const put = await api.request('/data', json(DATASET, { ...bearer(token), 'X-API-Key': API_KEY }));
  assert.equal(put.status, 200, 'dataset seeded');
  const state = await api.request('/state?map=other', json(RICH_STATE, { ...bearer(token), 'X-API-Key': API_KEY }));
  assert.equal(state.status, 200, 'rich state seeded');
  const big = await api.request('/state?map=kg', json(BIG_STATE, { ...bearer(token), 'X-API-Key': API_KEY }));
  assert.equal(big.status, 200, 'big layer seeded');
}

// Пути снимка, изменение которых не меняет отпечаток: такая правка не ушла бы
// на сервер (инвариант 1 в CLAUDE.md). Выполняется в странице.
function fingerprintBlindSpots() {
  /* global buildStateSnapshot, stateFingerprint */
  const META = new Set(['_v', '_app', '_savedAt', '_date', '_lazy']);
  const snap = buildStateSnapshot();
  const base = stateFingerprint(snap);
  const mutate = v => (typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : typeof v === 'string' ? v + 'x'
    : Array.isArray(v) ? v.concat([v.length && typeof v[0] === 'object' ? { ...v[0] } : 'zz'])
      : v && typeof v === 'object' ? { ...v, zz: 1 } : 'set');
  const blind = [];
  const probe = (path, edit) => { const s = structuredClone(snap); edit(s); if (stateFingerprint(s) === base) blind.push(path); };
  const nested = ['layers', 'customPtLayers', 'boundLayers'];
  for (const k of Object.keys(snap)) if (!META.has(k) && !nested.includes(k)) probe(k, s => { s[k] = mutate(s[k]); });
  // _userData — служебная метка своих слоёв, у сохранённых она всегда true.
  for (const [key, layer] of Object.entries(snap.layers)) {
    for (const f of Object.keys(layer)) if (f !== '_userData') probe(`layers.${key}.${f}`, s => { s.layers[key][f] = mutate(layer[f]); });
  }
  snap.customPtLayers.forEach((l, i) => {
    for (const f of Object.keys(l)) probe(`customPtLayers[${i}].${f}`, s => { s.customPtLayers[i][f] = mutate(l[f]); });
    (l.recs || []).forEach((r, j) => {
      for (const f of Object.keys(r)) probe(`customPtLayers[${i}].recs[${j}].${f}`, s => { s.customPtLayers[i].recs[j][f] = mutate(r[f]); });
    });
  });
  snap.boundLayers.forEach((l, i) => {
    for (const f of Object.keys(l)) probe(`boundLayers[${i}].${f}`, s => { s.boundLayers[i][f] = mutate(l[f]); });
    l.zones.forEach((z, j) => {
      for (const f of Object.keys(z)) probe(`boundLayers[${i}].zones[${j}].${f}`, s => { s.boundLayers[i].zones[j][f] = mutate(z[f]); });
    });
  });
  return blind;
}

async function writeLcov(entries, staticBase) {
  const v8toIstanbul = require('v8-to-istanbul');
  const libCoverage = require('istanbul-lib-coverage');
  const libReport = require('istanbul-lib-report');
  const reports = require('istanbul-reports');
  const map = libCoverage.createCoverageMap({});
  for (const entry of entries) {
    const url = new URL(entry.url);
    if (url.origin !== staticBase || url.pathname !== '/app.js') continue;
    const conv = v8toIstanbul(path.join(ROOT, 'app.js'), 0, { source: entry.source });
    await conv.load();
    conv.applyCoverage(entry.functions);
    map.merge(conv.toIstanbul());
  }
  const dir = path.join(ROOT, 'coverage', 'app');
  const context = libReport.createContext({ dir, coverageMap: map, defaultSummarizer: 'flat' });
  reports.create('lcovonly', { projectRoot: ROOT }).execute(context);
}

test('app in the browser', { skip: !chromium && 'playwright is not installed' }, async t => {
  const api = await startServer(USERS, { HM_VERSION_GAP_MS: '0' });   // каждая правка — точка возврата
  await seed(api);
  const web = await serveStatic();
  const browser = await chromium.launch(launchOptions());
  const coverage = [];
  t.after(async () => {
    await writeLcov(coverage, web.base);
    await browser.close();
    await web.stop();
    await api.stop();
  });

  async function open(user, map = 'comdep') {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(`${web.base}/index.html`, async route => {
      const res = await route.fetch({ maxRetries: 2 });
      route.fulfill({ response: res, body: (await res.text()).replace(PROD_SERVER, `window._HM_SERVER_URL = '${api.base}'`) });
    });
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    // Не ждём 'load': он зависит от внешних CDN (шрифты); форму и готовность
    // карты тест ждёт сам.
    await page.goto(`${web.base}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.fill('#auth-user', user);
    await page.fill('#auth-pass', USERS[user].password);
    await page.click('#auth-submit');
    await page.waitForSelector('#map-cards [data-country]');
    const country = await page.evaluate(id => mapInfo(id).country, map);
    await page.click(`#map-cards [data-country="${country}"]`);
    const card = `#map-cards .map-card[data-map="${map}"]`;
    await page.waitForFunction(sel => {
      const el = document.querySelector(sel);
      return (el && el.offsetParent) || (typeof stateReady !== 'undefined' && stateReady);
    }, card, { timeout: 30000 });
    if (await page.locator(card).isVisible()) await page.click(card);
    await page.waitForFunction(() => typeof stateReady !== 'undefined' && stateReady, null, { timeout: 30000 });
    return {
      page, errors,
      close: async () => { coverage.push(...await page.coverage.stopJSCoverage()); await ctx.close(); },
    };
  }

  // Страница «Админ» (admin.html) — своя вкладка браузера со входом.
  async function openAdmin(hash = '') {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.route(`${web.base}/admin.html*`, async route => {
      const res = await route.fetch({ maxRetries: 2 });
      route.fulfill({ response: res, body: (await res.text()).replace(PROD_SERVER, `window._HM_SERVER_URL = '${api.base}'`) });
    });
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await page.goto(`${web.base}/admin.html${hash}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ad-login:not([hidden])');
    await page.fill('#ad-user', 'boss');
    await page.fill('#ad-pass', USERS.boss.password);
    await page.click('#ad-login-btn');
    await page.waitForSelector('#ad-app:not([hidden])');
    return {
      page, errors,
      close: async () => { coverage.push(...await page.coverage.stopJSCoverage()); await ctx.close(); },
    };
  }

  await t.test('helpers give the expected results', async () => {
    const s = await open('boss');
    const cases = require('./app-helpers.cases');
    // Выражение может вернуть промис (асинхронный помощник) — дожидаемся его.
    const got = await s.page.evaluate(exprs => Promise.all(exprs.map(async src => {
      try { return { v: JSON.stringify(await (0, eval)(src)) }; } catch (e) { return { err: String(e) }; }
    })), cases.map(c => c[0]));
    const wrong = cases
      .map(([expr, want], i) => ({ expr, want, got: got[i].err || (got[i].v === undefined ? undefined : JSON.parse(got[i].v)) }))
      .filter(c => !isDeepStrictEqual(c.got, JSON.parse(JSON.stringify(c.want))));
    assert.deepEqual(wrong, []);
    await s.close();
  });

  await t.test('saved state: every field is restored, reaches the fingerprint and survives re-apply', async () => {
    const s = await open('boss', 'other');
    // Записи тепловых слоёв грузятся лениво — сначала дожидаемся их.
    const snap = await s.page.evaluate(async () => { await ensureLayerRecords(heatKeys); return buildStateSnapshot(); });
    for (const key of Object.keys(RICH_STATE).filter(k => !k.startsWith('_'))) {
      assert.deepStrictEqual(snap[key], RICH_STATE[key], `restored ${key}`);
    }
    assert.deepEqual(await s.page.evaluate(fingerprintBlindSpots), [], 'every field changes the fingerprint');
    const again = await s.page.evaluate(() => {
      const before = buildStateSnapshot();
      applySnapshot(structuredClone(before));
      const after = buildStateSnapshot();
      return { same: stateFingerprint(before) === stateFingerprint(after), before, after };
    });
    for (const k of ['_savedAt', '_date']) { delete again.before[k]; delete again.after[k]; }
    assert.deepStrictEqual(again.after, again.before);
    assert.equal(again.same, true);
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  await t.test('older saved formats are migrated on apply', async () => {
    const s = await open('boss');
    const got = await s.page.evaluate(() => {
      applySnapshot({
        _app: 'hm-br', heatKeys: ['cig', 'custom_b'],
        layers: { cig: { name: 'Сигареты' }, custom_b: { name: 'Б', showTags: true, recs: [{ lat: 41.3, lon: 69.2, vol: 2 }] } },
        retailPts: [
          { id: 'r1', lat: '41.3', lon: '69.2', name: 'Старая', photos: [{ id: 'a' }, null, {}] },
          { id: 'bad', lat: 'x', lon: 1 },
          { id: 'r2', lat: 41.4, lon: 69.3, color: 'url(//evil.example)' },
        ],
        retailLayer: { color: '#123456', visible: false },
        tashkentScope: 'city', addrSrcKey: 'custom_b', addrRefKey: '__cpt__cpt_retail_legacy',
        city: 'Самарканд', heatBoost: 3, heatStyle: 'weird', recBasis: 'nope', covR: 900, recShow: false,
      });
      const snap = buildStateSnapshot();
      const legacy = snap.customPtLayers.find(l => l.id === 'cpt_retail_legacy');
      applySnapshot({ _app: 'hm-br', _meta: true, heatKeys: ['custom_m'], layers: { custom_m: { name: 'М', recordCount: 42 } } });
      const m = DS.custom_m;
      applySnapshot({ _app: 'hm-br', city: 'Атлантида', addrSrcKeys: ['x'], cityScope: 'nowhere' });
      return {
        heatKeys: snap.heatKeys, b: [snap.layers.custom_b.name, snap.layers.custom_b.recs.length, snap.layers.custom_b.stats.n],
        legacy: legacy && [legacy.color, legacy.visible, legacy.manual, legacy.shape, legacy.recs.map(r => [r.id, r.lat, r.lon, r.photos])],
        legacyColors: legacy && legacy.recs.map(r => r.color || ''),
        scope: snap.cityScope, addr: [snap.addrSrcKeys, snap.addrRefKeys], cities: snap.selectedCities,
        heatBoost: snap.heatBoost, heatStyle: snap.heatStyle, showPointsAll: snap.showPointsAll, recGone: !['recBasis', 'covR', 'topN', 'recShow'].some(k => k in snap),
        manifest: [m.name, m._recordsLoaded, m.recs.length, m.stats.n],
        after: [selectedCities, addrSrcKeys, cityScope],
      };
    });
    assert.deepStrictEqual(got, {
      heatKeys: ['custom_b'], b: ['Б', 1, 1],
      legacy: ['#123456', false, true, 'star', [['r1', 41.3, 69.2, [{ id: 'a' }]], ['r2', 41.4, 69.3, []]]],
      legacyColors: ['', ''],
      scope: 'city', addr: [['custom_b'], ['__cpt__cpt_retail_legacy']], cities: ['Самарканд'],
      heatBoost: 1, heatStyle: 'spots', showPointsAll: true, recGone: true,
      manifest: ['М', false, 0, 42],
      after: [[], ['x'], 'city'],
    });
    await s.close();
  });

  await t.test('a large layer arrives in chunks with every record field intact', async () => {
    const s = await open('boss', 'kg');
    await s.page.evaluate(() => ensureLayerRecords(['custom_big']));
    await s.page.waitForFunction(() => DS.custom_big._recordsLoaded && !DS.custom_big._recordsLoading, null, { timeout: 60000 });
    const recs = await s.page.evaluate(() => buildStateSnapshot().layers.custom_big.recs);
    assert.equal(recs.length, BIG_RECS.length);
    const wrong = recs.findIndex((r, i) => !isDeepStrictEqual(r, BIG_RECS[i]));
    assert.equal(wrong, -1, wrong < 0 ? '' : `record ${wrong}: ${JSON.stringify(recs[wrong])} vs ${JSON.stringify(BIG_RECS[wrong])}`);
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  // CLAUDE.md, инвариант 15: учётка без админ-прав открывает карту с чистого
  // листа, но город админа сохраняется.
  await t.test('a viewer opens the admin\'s map from a clean start', async () => {
    const s = await open('guest', 'other');
    const v = await s.page.evaluate(() => {
      const snap = buildStateSnapshot();
      return {
        heat: Object.values(snap.layers).map(l => l.visible), points: snap.customPtLayers.map(l => l.visible),
        showPointsAll: snap.showPointsAll, addr: [snap.addrSrcKeys, snap.addrRefKeys, snap.rtExclKeys],
        rt: [snap.rtRadius, snap.rtRadiusOp, snap.rtExclRadius, snap.rtExclOp],
        districts: [snap.districtsOn, snap.distOpacity], boundSel: snap.boundSel, cities: snap.selectedCities,
        admin: isAdmin(),
        // Адреска с пустым выбором считается без ошибок (пустой результат).
        addrRuns: (() => { try { runAddrFilter(); return true; } catch (e) { return String(e); } })(),
      };
    });
    assert.deepStrictEqual(v, {
      heat: [false], points: [false], showPointsAll: true, addr: [[], [], []],
      rt: [1000, 'lte', 150, 'lt'], districts: [true, 0.04], boundSel: [], cities: RICH_STATE.selectedCities,
      admin: false, addrRuns: true,
    });
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  // Решение владельца 28.10.2026: границы может создавать любая учётка; у
  // зрителя они личные — видны только ему и сохраняются между входами.
  await t.test('a viewer creates own boundaries that persist and stay private', async () => {
    const s = await open('guest', 'other');
    const ui = await s.page.evaluate(() => {
      const box = document.getElementById('bounds-ui');
      return {
        sections: [...box.querySelectorAll('.bz-sec')].map(e => e.textContent),
        ownerLayerEditable: !!box.querySelector('[data-bzdel="bl1"], [data-bzdraw="bl1"], [data-bzren="bl1"]'),
        canCreate: !!box.querySelector('[data-bzcreate]'),
      };
    });
    assert.deepEqual(ui, { sections: ['Границы владельца карты', 'Мои границы', 'Яркость заливки'], ownerLayerEditable: false, canCreate: true });
    await s.page.click('#bounds-tab');
    await s.page.click('#bounds-ui [data-bzcreate]');
    await s.page.fill('#bz-new-name', 'мой район');
    await s.page.click('#bounds-ui [data-bznew="draw"]');
    const saved = s.page.waitForResponse(r => r.url().includes('/my/bounds') && r.request().method() === 'POST');
    await s.page.evaluate(() => bdrawAddZone([L.latLng(41.30, 69.20), L.latLng(41.30, 69.25), L.latLng(41.33, 69.25)]));
    assert.equal((await saved).status(), 200);
    const editable = await s.page.evaluate(() => {
      const l = boundLayers.find(x => x.own);
      return { name: l.name, zones: l.zones.length, del: !!document.querySelector(`#bounds-ui [data-bzdel="${l.id}"]`) };
    });
    assert.deepEqual(editable, { name: 'Мой район', zones: 1, del: true });
    assert.deepEqual(s.errors, []);
    await s.close();

    const again = await open('guest', 'other');
    await again.page.waitForFunction(() => boundLayers.some(l => l.own));
    const kept = await again.page.evaluate(() => {
      const own = boundLayers.filter(l => l.own);
      return { own: own.map(l => [l.name, l.zones.length]), inSnapshot: buildStateSnapshot().boundLayers.map(l => l.name) };
    });
    assert.deepEqual(kept, { own: [['Мой район', 1]], inSnapshot: ['Мои зоны'] }, 'kept after sign-in, never in the map state');
    await again.close();

    const boss = await open('boss', 'other');
    const adminSees = await boss.page.evaluate(() => boundLayers.map(l => l.name));
    assert.deepEqual(adminSees, ['Мои зоны'], 'the admin does not see a viewer\'s boundaries');
    await boss.close();
  });

  // Решение владельца 03.11.2026: любая учётка загружает свои слои и точки,
  // видит их только она.
  await t.test('a viewer uploads own layers and points that persist and stay private', async () => {
    const s = await open('guest', 'other');
    const upload = async (createBtn, name, csv) => {
      await s.page.click(createBtn);
      await s.page.fill('#cl-name', name);
      await s.page.click('#cl-create');
      const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), s.page.click('#cl-upload')]);
      const saved = s.page.waitForResponse(r => r.url().includes('/my/layers') && r.request().method() === 'POST', { timeout: 30000 });
      await chooser.setFiles({ name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      assert.equal((await saved).status(), 200);
    };
    await s.page.waitForFunction(() => _ownLayersReady === currentMap);
    await upload('#add-layer-btn', 'мои продажи', 'Название,Широта,Долгота,Значение\nА,41.3,69.2,5\nБ,41.31,69.21,3\n');
    await s.page.click('.side-tab[data-tab="tab-points"]');
    await upload('#add-custom-pt-btn', 'мои киоски', 'Название,Широта,Долгота\nКиоск,41.305,69.205\n');
    assert.deepEqual(s.errors, []);
    await s.close();

    const again = await open('guest', 'other');
    await again.page.waitForFunction(() => _ownLayersReady === currentMap && customPtLayers.some(l => l.own));
    const kept = await again.page.evaluate(() => {
      const snap = buildStateSnapshot();
      return {
        heat: heatKeys.filter(k => DS[k].own).map(k => [DS[k].name, DS[k].recs.length]),
        points: customPtLayers.filter(l => l.own).map(l => [l.name, l.recs.length]),
        inMapSnapshot: [Object.values(snap.layers).map(l => l.name), snap.customPtLayers.map(l => l.name)],
      };
    });
    assert.deepEqual(kept, {
      heat: [['Мои продажи', 2]], points: [['Мои киоски', 1]],
      inMapSnapshot: [['Продажи'], ['Мои точки']],
    });
    await again.close();

    const boss = await open('boss', 'other');
    const adminSees = await boss.page.evaluate(() => [heatKeys.map(k => DS[k].name), customPtLayers.map(l => l.name)]);
    assert.deepEqual(adminSees, [['Продажи'], ['Мои точки']], 'the admin does not see a viewer\'s layers');
    await boss.close();
  });

  // Решение владельца 04.11.2026: страница «Админ» — общие слои для выбранных
  // карт и права учёток.
  await t.test('admin uploads a shared layer and sets account rights on the admin page', async () => {
    const adm = await openAdmin('#layers');
    const { page } = adm;
    await page.waitForSelector('#l-src [data-src]');
    await page.click('#l-shared');
    await page.fill('#s-name', 'общий рынок');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#s-pick')]);
    const saved = page.waitForResponse(r => r.url().endsWith('/shared/layers/one') && r.request().method() === 'POST');
    await chooser.setFiles({ name: 'm.csv', mimeType: 'text/csv', buffer: Buffer.from('Название,Широта,Долгота,Значение\nА,41.3,69.2,5\nБ,42.8,74.6,3\n') });
    assert.equal((await saved).status(), 200);
    // Права: guest получает ручные точки и теряет свои слои.
    await page.click('.a-nav a[data-sec="users"]');
    await page.click('[data-user="guest"]');
    for (const perm of ['manual', 'layers']) {
      await page.waitForSelector(`[data-uperm="${perm}"]`);
      const done = page.waitForResponse(r => r.url().endsWith('/auth/perms'));
      const fresh = page.waitForResponse(r => r.url().endsWith('/auth/users'));
      await page.click(`[data-uperm="${perm}"]`);
      assert.equal((await done).status(), 200);
      await fresh;
    }
    assert.deepEqual(adm.errors, []);
    await adm.close();

    const boss = await open('boss', 'other');
    await boss.page.waitForFunction(() => heatKeys.some(k => DS[k].shared));
    assert.deepEqual(await boss.page.evaluate(() => [heatKeys.filter(k => DS[k].shared).map(k => DS[k].name), buildStateSnapshot().heatKeys.some(k => DS[k].shared)]),
      [['Общий рынок'], false], 'shown on the map, not written into the map state');
    await boss.close();

    for (const [user, map] of [['guest', 'other'], ['viewer', 'comdep']]) {
      const s = await open(user, map);
      await s.page.waitForFunction(() => heatKeys.some(k => DS[k] && DS[k].shared));
      const seen = await s.page.evaluate(() => {
        const k = heatKeys.find(x => DS[x].shared);
        return { name: DS[k].name, n: DS[k].recs.length, editable: canEditLayer(DS[k]) };
      });
      assert.deepEqual(seen, { name: 'Общий рынок', n: 2, editable: false }, `${user} on ${map}`);
      if (user === 'guest') {
        assert.equal(await s.page.isVisible('#add-layer-btn'), false, 'own layers right taken away');
        await s.page.click('.side-tab[data-tab="tab-points"]');
        assert.equal(await s.page.isVisible('#add-manual-pt-btn'), true, 'manual points right given');
      }
      await s.close();
    }
  });

  // Решение владельца 05.11.2026: слой карты, в том числе ручные точки, можно
  // сделать общим; админ продолжает править его на карте.
  await t.test('admin makes the manual points layer shared and keeps editing it', async () => {
    const boss = await open('boss', 'other');
    boss.page.on('dialog', d => d.accept());
    await boss.page.click('.side-tab[data-tab="tab-points"]');
    const shared = boss.page.waitForResponse(r => r.url().endsWith('/shared/layers/one'));
    await boss.page.click('[data-cpshare="cpt_1"]');
    // Окно выбора карт: «все карты», но без Кыргызстана.
    await boss.page.uncheck('[data-dlg-map][value="kg"]');
    await boss.page.click('#sh-dlg-ok');
    assert.equal((await shared).status(), 200);
    await boss.page.waitForFunction(() => customPtLayers.some(l => l.shared && l.name === 'Мои точки'));
    const after = await boss.page.evaluate(() => ({
      inMap: buildStateSnapshot().customPtLayers.map(l => l.name),
      shared: customPtLayers.filter(l => l.shared).map(l => [l.name, l.manual, l.recs.length, canEditLayer(l), canDeleteLayer(l)]),
    }));
    assert.deepEqual(after, { inMap: [], shared: [['Мои точки', true, 1, true, true]] });
    const whereShared = async () => boss.page.evaluate(async () => (await (await authFetch(SERVER_URL + '/shared/layers/all')).json())
      .layers.filter(l => l.name === 'Мои точки').map(l => [l.maps, l.except]));
    assert.deepEqual(await whereShared(), [[['*'], ['kg']]]);
    const edit = boss.page.waitForResponse(r => r.url().endsWith('/shared/layers/one'));
    await boss.page.evaluate(() => {
      customPtLayers.find(l => l.shared).recs.push({ id: 'p2', name: 'Вторая', lat: 41.31, lon: 69.26 });
      saveState();
    });
    assert.equal((await edit).status(), 200);
    // Удаление общего слоя на карте убирает его только с этой карты.
    const hidden = boss.page.waitForResponse(r => r.url().endsWith('/shared/layers/hide'));
    const removeFromMap = boss.page.locator('[data-cpdel^="cpt_s_"]');
    await removeFromMap.click();
    assert.equal((await hidden).status(), 200);
    // Response headers can arrive before mapsPost reads the body and redraws the list.
    await removeFromMap.waitFor({ state: 'detached' });
    assert.equal(await boss.page.evaluate(() => customPtLayers.some(l => l.shared && l.name === 'Мои точки')), false, 'gone from this map');
    assert.deepEqual(await whereShared(), [[['*'], ['kg', 'other']]], 'still shared elsewhere');
    assert.deepEqual(boss.errors, []);
    await boss.close();

    const viewer = await open('viewer', 'comdep');
    await viewer.page.waitForFunction(() => customPtLayers.some(l => l.shared && l.name === 'Мои точки'));
    const seen = await viewer.page.evaluate(() => customPtLayers.filter(l => l.shared && l.manual).map(l => [l.name, l.recs.map(r => r.name), canEditLayer(l)]));
    assert.deepEqual(seen, [['Мои точки', ['Киоск', 'Вторая'], false]]);
    await viewer.close();
  });

  await t.test('Mongolia has its own frame, city search, statistics and selectable regions without warehouses', async () => {
    const s = await open('boss', 'mn');
    const { page } = s;
    const initial = await page.evaluate(() => ({
      mapId: currentMap, country: COUNTRY, cities: CITIES.length, regions: cityDistricts().length,
      loadedUz: !!DATA._loaded, warehouses: !!document.querySelector('#ex-import'),
      frame: map.getBounds().contains(countryFrame()), template: sampleLocation(),
      layers: toRecs([{ lat: 47.91, lon: 106.91 }, { lat: 49.03, lon: 104.08 }]).map(r => r.fil),
      aimag: boundZones().find(z => zoneHas(z, 46.36111, 108.36111))?.name,
    }));
    assert.deepEqual(initial, {
      mapId: 'mn', country: 'mn', cities: 23, regions: 22, loadedUz: false, warehouses: false, frame: true,
      template: { lat: 47.90771, lon: 106.88324, addr: 'г. Улан-Батор, ул. Примерная 1' },
      layers: ['Улан-Батор', 'Эрдэнэт'], aimag: 'Говь-Сумбэр',
    });
    await page.click('#city-filter-trigger');
    await page.fill('#city-filter-search', 'Улаанбаатар');
    await page.click('[data-city-option="Улан-Батор"]');
    const info = await page.textContent('#city-info');
    assert.match(info, /1\s673\s279/);
    assert.match(info, /₮/);
    assert.doesNotMatch(info, /NaN|undefined|Кыргызстан|Нацкомстат РУз/);
    await page.fill('#city-filter-search', 'Erdenet');
    await page.click('[data-city-option="Эрдэнэт"]');
    assert.match(await page.textContent('#city-info'), /1\s775\s818/);
    await page.keyboard.press('Escape');
    await page.click('#map-switch');
    await page.click('[data-countries]');
    await page.waitForSelector('[data-country="uz"]');
    await page.click('[data-country="uz"]');
    assert.equal(await page.locator('#map-cards [data-map="mn"], #map-cards [data-map="kg"]').count(), 0);
    await page.click('#picker-back');
    assert.equal(await page.locator('#map-cards button:enabled').count(), 3);
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  // Владелец: «Все города» — камера отдаляется на весь Узбекистан, а не
  // улетает к случайной точке с ошибочными координатами.
  await t.test('all cities frames the whole country, ignoring stray points', async () => {
    const s = await open('boss');
    const view = await s.page.evaluate(async () => {
      DS.custom_far = { key: 'custom_far', name: 'Далёкая', color: '#e31a1c', visible: true, recs: [{ lat: 10, lon: 10, vol: 1 }], stats: statsOf([{ vol: 1 }]), _recordsLoaded: true };
      heatKeys.push('custom_far');
      selectedCities = [];
      focusCityView(false);
      await new Promise(r => setTimeout(r, 1500));
      const c = map.getCenter(), b = map.getBounds();
      delete DS.custom_far; heatKeys = heatKeys.filter(k => k !== 'custom_far');
      return { lat: c.lat, lon: c.lng, containsUz: b.contains(L.latLngBounds([[37.18, 55.99], [45.59, 73.15]])), zoom: map.getZoom() };
    });
    assert.ok(view.lat > 37 && view.lat < 46 && view.lon > 55 && view.lon < 74, `centre inside Uzbekistan: ${view.lat}, ${view.lon}`);
    assert.ok(view.zoom >= 4 && view.zoom <= 7, `country zoom, got ${view.zoom}`);
    assert.equal(view.containsUz, true, 'the whole country is in view');
    await s.close();
  });

  // Владелец 06.11.2026: создавать новые учётки на странице «Админ».
  await t.test('admin creates and deletes an account on the admin page', async () => {
    const boss = await openAdmin('#users');
    const { page } = boss;
    await page.click('#u-new');
    await page.fill('#n-name', 'Anna.K');
    await page.fill('#n-pass', 'anna-pass-123');
    await page.check('[data-nmap][value="comdep"]');
    const created = page.waitForResponse(r => r.url().endsWith('/auth/users/create'));
    await page.click('#n-create');
    assert.equal((await created).status(), 200);
    await page.click('#a-dlg-ok');   // «Учётка создана»: логин и пароль для человека
    const canLogin = async () => (await api.request('/auth/login', json({ username: 'anna.k', password: 'anna-pass-123' }))).status;
    assert.equal(await canLogin(), 200, 'the new account signs in');
    await page.waitForSelector('#u-del');
    await page.click('#u-del');
    const deleted = page.waitForResponse(r => r.url().endsWith('/auth/users/delete'));
    await page.click('#a-dlg-ok');
    assert.equal((await deleted).status(), 200);
    assert.equal(await canLogin(), 401, 'deleted account cannot sign in');
    await page.click('[data-user="viewer"]');
    await page.waitForSelector('#u-pw');
    assert.equal(await page.isVisible('#u-del'), false, 'accounts from Render have no delete button');
    assert.deepEqual(boss.errors, []);
    await boss.close();
  });

  // Владелец: админ удаляет любую точку из любого слоя — из самого слоя, у всех.
  await t.test('admin deletes a single point from a heat layer and a points layer', async () => {
    const boss = await open('boss', 'comdep');
    boss.page.on('dialog', d => d.accept());
    const saved = () => boss.page.waitForResponse(r => r.url().includes('/state?map=comdep') && r.request().method() === 'POST');
    let done = saved();
    await boss.page.evaluate(() => {
      const recs = [{ name: 'Тепло 1', lat: 41.30, lon: 69.20, vol: 4 }, { name: 'Тепло 2', lat: 41.31, lon: 69.25, vol: 6 }];
      recs.forEach(r => { r.fil = cityOf(r.lat, r.lon); });
      DS.custom_del = { key: 'custom_del', name: 'Тепло', color: '#e31a1c', ramp: 'custom', opacity: 1, intensity: 1, visible: true, showTags: true,
        recs, stats: statsOf(recs), _recordsLoaded: true, _userData: true };
      heatKeys.push('custom_del');
      customPtLayers.push({ id: 'cpt_del', name: 'Киоски', color: '#2ca25f', visible: true, shape: 'circle', size: 30, opacity: 1,
        recs: [{ name: 'Киоск 1', lat: 41.30, lon: 69.20 }, { name: 'Киоск 2', lat: 41.32, lon: 69.28 }] });
      showPointsAll = true;   // точки тепловых слоёв видны при включённых «Точках»
      buildHeatUI(); buildCustomPtUI(); renderHeat(); renderTags(true); renderCustomPoints();
      map.setView([41.31, 69.24], 13, { animate: false });
      saveState();
    });
    assert.equal((await done).status(), 200);
    // Слой точек: клик по метке → «Удалить точку».
    await boss.page.evaluate(() => customPtLayers.find(l => l.id === 'cpt_del')._group.eachLayer(m => {
      if (m.getTooltip && m.getTooltip() && /Киоск 2/.test(m.getTooltip().getContent())) m.openPopup();
    }));
    done = saved();
    await boss.page.click('.leaflet-popup [data-ptdel]');
    assert.equal((await done).status(), 200);
    // Тепловой слой: ярлык точки → «Удалить точку».
    await boss.page.evaluate(() => tagRoot.eachLayer(m => { if (m.getTooltip() && m.getTooltip().getContent() === 'Тепло 1') m.openPopup(); }));
    done = saved();
    await boss.page.click('.leaflet-popup [data-ptdel]');
    assert.equal((await done).status(), 200);
    assert.deepEqual(await boss.page.evaluate(() => [DS.custom_del.recs.map(r => r.name), DS.custom_del.stats.n,
      customPtLayers.find(l => l.id === 'cpt_del').recs.map(r => r.name)]), [['Тепло 2'], 1, ['Киоск 1']]);
    assert.deepEqual(boss.errors, []);
    await boss.close();

    const viewer = await open('viewer', 'comdep');
    const seen = await viewer.page.evaluate(() => [DS.custom_del.stats.n, customPtLayers.find(l => l.id === 'cpt_del').recs.map(r => r.name),
      delPointBtnHtml(DS.custom_del), delPointBtnHtml(customPtLayers.find(l => l.id === 'cpt_del'))]);
    assert.deepEqual(seen, [1, ['Киоск 1'], '', ''], 'gone for everyone; a viewer has no delete button');
    await viewer.close();
  });

  await t.test('admin chooses which maps an account sees', async () => {
    const boss = await openAdmin('#users');
    const { page } = boss;
    await page.click('[data-user="viewer"]');
    const viewerMaps = async () => {
      const { token } = await (await api.request('/auth/login', json({ username: 'viewer', password: USERS.viewer.password }))).json();
      return (await (await api.request('/maps', { headers: bearer(token) })).json()).maps.map(m => m.id);
    };
    const saved = async action => {
      const done = page.waitForResponse(r => r.url().endsWith('/auth/maps'));
      const fresh = page.waitForResponse(r => r.url().endsWith('/auth/users'));
      await action();
      assert.equal((await done).status(), 200);
      await fresh;
    };
    assert.deepEqual([await page.isChecked('[data-umap][value="comdep"]'), await page.isChecked('[data-umap][value="kg"]')], [true, false], 'what it sees now');
    await saved(() => page.check('[data-grant="mn"]'));
    assert.deepEqual(await viewerMaps(), ['comdep', 'mn']);
    const granted = await open('viewer', 'mn');
    assert.equal(await granted.page.evaluate(() => COUNTRY), 'mn');
    await saved(() => page.uncheck('[data-grant="mn"]'));
    await granted.page.reload({ waitUntil: 'domcontentloaded' });
    await granted.page.waitForSelector('[data-country="mn"]:disabled');
    assert.deepEqual(await granted.page.locator('#map-cards button:enabled').evaluateAll(els => els.map(b => b.dataset.country)), ['uz']);
    assert.deepEqual(granted.errors, []);
    await granted.close();
    await saved(() => page.check('[data-umap][value="kg"]'));
    assert.deepEqual(await viewerMaps(), ['comdep', 'kg']);
    await saved(() => page.uncheck('[data-umap][value="kg"]'));
    assert.deepEqual(await viewerMaps(), ['comdep']);
    assert.deepEqual(boss.errors, []);
    await boss.close();
  });

  // Владелец 06.11.2026: «Админ» — отдельная страница; на ней все слои и точки
  // всех карт, роли и правила, память сервера.
  await t.test('the admin page manages layers, points, who sees a map and server memory', async () => {
    const boss = await open('boss', 'comdep');
    const palette = await boss.page.evaluate(() => {
      const side = getComputedStyle(document.querySelector('#side'));
      const base = getComputedStyle(document.querySelector('#map'));
      return [side.colorScheme, base.backgroundColor, base.filter];
    });
    assert.deepEqual(palette, ['dark', 'rgb(237, 241, 247)', 'none'], 'dark panels keep the map surface light');
    const [popup] = await Promise.all([boss.page.waitForEvent('popup'), boss.page.click('#admin-open')]);
    await popup.waitForURL(/\/admin\.html$/, { waitUntil: 'commit' });
    assert.match(popup.url(), /\/admin\.html$/, 'the map opens the admin page in its own tab');
    await boss.close();

    const adm = await openAdmin('#layers');
    const { page } = adm;
    await page.click('[data-src="map:comdep"]');
    await page.click('[data-lpts][data-key="cpt_del"]');
    await page.waitForSelector('#p-table [data-pti]');
    assert.deepEqual(await page.$$eval('#p-table tbody tr td:nth-child(2)', tds => tds.map(td => td.textContent)), ['Киоск 1']);
    await page.check('#p-table [data-pti="0"]');
    await page.click('#p-del');
    let done = page.waitForResponse(r => r.url().endsWith('/admin/points/delete'));
    await page.click('#a-dlg-ok');
    assert.equal((await done).status(), 200);
    await page.keyboard.press('Escape');
    await page.click('[data-lren][data-key="custom_del"]');
    await page.fill('#a-dlg-input', 'тепло новое');
    done = page.waitForResponse(r => r.url().endsWith('/admin/layers/update'));
    await page.click('#a-dlg-ok');
    assert.equal((await done).status(), 200);
    const st = await api.readStored('comdep');
    assert.deepEqual([st.customPtLayers.find(l => l.id === 'cpt_del').recs.length, st.layers.custom_del.name], [0, 'Тепло новое']);

    // «Кто видит карту» — галочки учёток в настройках карты.
    await page.click('.a-nav a[data-sec="maps"]');
    await page.click('[data-medit="kg"]');
    await page.check('[data-mwho][value="guest"]');
    done = page.waitForResponse(r => r.url().endsWith('/auth/maps'));
    await page.click('#mf-submit');
    assert.equal((await done).status(), 200);
    const guestMaps = async () => {
      const { token } = await (await api.request('/auth/login', json({ username: 'guest', password: USERS.guest.password }))).json();
      return (await (await api.request('/maps', { headers: bearer(token) })).json()).maps.map(m => m.id);
    };
    assert.deepEqual(await guestMaps(), ['other', 'kg']);
    await page.waitForSelector('#a-drawer', { state: 'hidden' });
    await page.click('[data-medit="kg"]');
    await page.uncheck('[data-mwho][value="guest"]');
    done = page.waitForResponse(r => r.url().endsWith('/auth/maps'));
    await page.click('#mf-submit');
    assert.equal((await done).status(), 200);
    assert.deepEqual(await guestMaps(), ['other']);

    await page.click('.a-nav a[data-sec="server"]');
    await page.waitForSelector('#s-body .a-row');
    assert.ok((await page.textContent('#s-body')).includes('Карта «Com Dep»'));
    assert.ok((await page.textContent('#s-body')).includes('Память сервера'));
    await page.click('.a-nav a[data-sec="home"]');
    await page.waitForSelector('.a-stat');
    assert.deepEqual(adm.errors, []);
    await adm.close();
  });

  // Владелец 06.11.2026: зоны границ — переименовать, свой цвет, правка формы.
  await t.test('boundary Excel includes hidden layers, waits for chunks and counts overlaps once', async () => {
    const s = await open('viewer');
    const { page } = s;
    await page.waitForFunction(() => !!_updatePollTimer);
    await page.evaluate(() => {
      myPerms = {};
      applyRoleUI();
      const ring = (a, b) => [[a, 41], [b, 41], [b, 42], [a, 42], [a, 41]];
      const hole = [[69.4, 41.4], [69.6, 41.4], [69.6, 41.6], [69.4, 41.6], [69.4, 41.4]];
      const zones = [{ id: 'a', name: 'А', mp: [[ring(69, 70), hole]] },
        { id: 'b', name: 'Б', mp: [[ring(69, 69.3)]] }];
      boundLayers = [{ id: 'demo', name: 'Тест', visible: true, zones }];
      _bzOpen.add('demo');
      boundSel = ['demo:a', 'demo:b'];
      boundFilter.mode = 'out';
      selectedCities = ['Самарканд'];
      cityScope = 'city';
      const pt = (lon, name) => ({ lat: 41.5, lon, name, vol: 1 });
      heatKeys = ['custom_deferred'];
      DS.custom_deferred = { visible: false, name: 'Продажи', recs: [], _recordsLoaded: false };
      customPtLayers = [{ id: 'hidden', visible: false, name: 'Магазины',
        recs: [pt(69.2, 'Внутри'), pt(69.5, 'Вырез'), pt(71, 'Снаружи')] }];
      ensureLayerRecords = async () => {
        const d = DS.custom_deferred;
        d._recordsLoad = new Promise(resolve => setTimeout(() => {
          d.recs = [pt(69.25, 'Последняя')];
          d._recordsLoaded = true;
          resolve();
        }, 50));
      };
      bzInvalidate();
      buildBoundsUI();
    });
    await page.click('.side-tab[data-tab="tab-bounds"]');
    const download = async selector => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
      const data = fs.readFileSync(await file.path()).toString('base64');
      return page.evaluate(bytes => {
        const wb = XLSX.read(bytes, { type: 'base64' });
        return wb.SheetNames.map(n => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }));
      }, data);
    };
    const one = await download('[data-zone-export="demo:a"]');
    assert.deepEqual(one.map(rows => rows.length), [2, 2, 2]);
    assert.ok(one[1][1].includes('Последняя'));
    assert.ok(one[2][1].includes('Внутри'));
    const both = await download('[data-bzexport-all]');
    assert.deepEqual(both[0].at(-1).slice(-2), [1, 1]);
    assert.equal(both[2][1].at(-1), 'А, Б');
    await page.evaluate(() => {
      selectedCities = ['Янгиюль'];
      const [lat, lon] = window.HM_UZ_CITIES['Янгиюль'].center;
      customPtLayers.push({ id: 'manual', visible: false, manual: true, name: 'Ручные',
        recs: [{ lat, lon, name: 'Ручная точка' }] });
      updateCityFilterSummary();
    });
    const city = await download('[data-city-export]');
    assert.equal(city[1][1][0], 'Ручная точка');
    assert.equal(city[1][1].at(-1), 'Янгиюль');
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  await t.test('a boundary zone is renamed, recoloured and reshaped', async () => {
    const boss = await open('boss', 'comdep');
    const { page } = boss;
    await page.evaluate(() => {
      const ring = [[69.2, 41.29], [69.25, 41.29], [69.25, 41.34], [69.2, 41.34], [69.2, 41.29]];
      boundLayers.push({ id: 'bt', name: 'Тест', color: '#7b3294', visible: true, zones: [{ id: 'z1', name: 'Зона 1', mp: [[ring]] }] });
      _bzOpen.add('bt');
      boundsChanged();
    });
    await page.click('.side-tab[data-tab="tab-bounds"]');
    await page.click('[data-bzzren="bt:z1"]');
    await page.fill('.bz-zren', 'склад');
    await page.press('.bz-zren', 'Enter');
    await page.$eval('[data-bzzcol="bt:z1"]', el => { el.value = '#d7191c'; el.dispatchEvent(new Event('change')); });
    await page.click('[data-bzzedit="bt:z1"]');
    await page.waitForSelector('#bedit-bar:not([hidden])');
    assert.equal(await page.locator('.bz-vtx:not(.mid)').count(), 4);
    await page.locator('.bz-vtx.mid').first().click();
    assert.equal(await page.locator('.bz-vtx:not(.mid)').count(), 5, 'a click on a side adds a point');
    const box = await page.locator('.bz-vtx:not(.mid)').first().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 40, box.y - 30, { steps: 6 });
    await page.mouse.up();
    await page.click('#bedit-done');
    let zone = null;
    for (let i = 0; i < 40 && !(zone && zone.mp[0][0].length === 6); i++) {
      await new Promise(r => setTimeout(r, 250));
      const st = await api.readStored('comdep');
      const l = st && (st.boundLayers || []).find(x => x.id === 'bt');
      zone = l && l.zones[0];
    }
    assert.ok(zone, 'saved to the map state');
    assert.deepEqual([zone.name, zone.color, zone.mp[0][0].length], ['Склад', '#d7191c', 6]);
    assert.notDeepEqual(zone.mp[0][0][0], [69.2, 41.29], 'the dragged point moved');
    assert.deepEqual(zone.mp[0][0][0], zone.mp[0][0][5], 'the ring stays closed');
    assert.deepEqual(boss.errors, []);
    await boss.close();
  });

  // Владелец 06.11.2026: журнал действий учёток, ошибки и откат последних изменений.
  await t.test('the admin page shows the journal and rolls a map back', async () => {
    const adm = await openAdmin('#log');
    const { page } = adm;
    await page.waitForSelector('#lg-list .a-log');
    const text = await page.textContent('#lg-list');
    assert.ok(text.includes('сохранил карту'), 'map saves are in the journal');
    assert.ok(text.includes('создал учётку'), 'account changes are in the journal');
    await page.click('.a-nav a[data-sec="maps"]');
    await page.click('[data-medit="comdep"]');
    await page.waitForSelector('#mf-versions [data-restore]');
    await page.locator('#mf-versions [data-restore]').first().click();
    const done = page.waitForResponse(r => r.url().endsWith('/admin/versions/restore'));
    await page.click('#a-dlg-ok');
    assert.equal((await done).status(), 200);
    await page.keyboard.press('Escape');
    await page.click('.a-nav a[data-sec="log"]');
    await page.waitForSelector('#lg-list .a-log');
    assert.ok((await page.textContent('#lg-list')).includes('вернул карту «Com Dep»'), 'the rollback is in the journal');
    // «Отменить» прямо в строке журнала.
    await page.locator('#lg-list [data-undo]').first().click();
    const undone = page.waitForResponse(r => r.url().endsWith('/admin/versions/restore'));
    await page.click('#a-dlg-ok');
    assert.equal((await undone).status(), 200);
    assert.deepEqual(adm.errors, []);
    await adm.close();
  });

  await t.test('a recovery link offers only missing layers, keeps latest points and reloads the restored map', async () => {
    const { token } = await (await api.request('/auth/login', json({ username: 'boss', password: USERS.boss.password }))).json();
    const write = (url, body) => api.request(url, json(body, { ...bearer(token), 'X-API-Key': API_KEY }));
    const { map } = await (await write('/maps', { name: 'Sample recovery' })).json();
    const zone = { id: 'z1', name: 'Площадь', mp: [[[[69.20, 41.28], [69.22, 41.3], [69.24, 41.28], [69.20, 41.28]]]] };
    const base = { _app: 'hm-br', heatKeys: [], layers: {}, customPtLayers: [] };
    const url = '/state?map=' + map.id;
    await write(url, { ...base, boundLayers: [{ id: 'b1', name: 'Контуры', zones: [zone] }],
      customPtLayers: [{ id: 'cpt_aaa', name: 'Другой слой', recs: [] }] });
    const added = [{ id: 'cpt_bbb', name: 'Новые', recs: [{ lat: 41.2, lon: 69.2 }, { lat: 41.3, lon: 69.3 }] }];
    await write(url, { ...base, boundLayers: [], customPtLayers: added });
    const adm = await openAdmin('?recover=Sample%20recovery#maps');
    const { page } = adm;
    await page.waitForSelector('#rc-preview .rc-item');
    assert.equal(await page.isChecked('#rc-preview [value="bounds:b1"]'), true);
    assert.equal(await page.isChecked('#rc-preview [value="points:cpt_aaa"]'), false);
    assert.equal(await page.locator('#rc-preview .rc-item').count(), 2);
    await page.click('.rc-controls button');
    const saved = page.waitForResponse(r => r.url().includes('/admin/versions/layers?map='));
    await page.click('#a-dlg-ok');
    assert.equal((await saved).status(), 200);
    await page.waitForSelector('#a-drawer-body a:has-text("Открыть карту")');
    const now = await (await api.request(url, { headers: bearer(token) })).json();
    assert.deepEqual(now.customPtLayers, added);
    assert.deepEqual(now.boundLayers[0].zones, [zone]);
    assert.deepEqual(adm.errors, []);
    await adm.close();
    const app = await open('boss', map.id);
    assert.deepEqual(await app.page.evaluate(() => [boundLayers[0].name, boundLayers[0].zones.length, buildStateSnapshot()._restoreId]), ['Контуры', 1, now._restoreId]);
    assert.deepEqual(app.errors, []);
    await app.close();
    await write('/maps/delete', { id: map.id, confirm: map.name });
  });

  await t.test('map groups overlapping points, isolates a layer temporarily and opens coincident records', async () => {
    const s = await open('boss');
    const { page } = s;
    await page.waitForFunction(() => !!_updatePollTimer);
    const setup = await page.evaluate(() => {
      selectedCities = [];
      boundSel = [];
      map.setView([41.31, 69.24], 12, { animate: false });
      customPtLayers = ['#3984E6', '#E85D75'].map((color, i) => ({
        id: 'demo' + i, name: 'Слой ' + i, color, visible: true, radiusOn: !i, density: !!i,
        recs: [{ name: 'Магазин ' + i, lat: 41.31, lon: 69.24 }],
      }));
      customPtLayers[1].recs.push({ name: 'Киоск', lat: 41.34, lon: 69.21 });
      renderCustomPoints();
      return pointGroups.getLayers()[0]._keys.size;
    });
    assert.equal(setup, 2);
    await page.click('.point-cluster');
    await page.click('.point-list button:last-child');
    await page.waitForSelector('.leaflet-popup .pp-title:text("Магазин 1")');
    await page.evaluate(() => map.closePopup());
    await page.hover('[data-focus-layer="p:demo0"]');
    assert.equal(await page.locator('.map-single.map-muted').count(), 1);
    assert.equal(await page.locator('[data-focus-layer="p:demo1"] .map-scale').count(), 1);
    await page.click('.radius-mode');
    await page.click('[data-focus-layer="p:demo0"]');
    assert.equal(await page.locator('.point-cluster').count(), 0);
    assert.equal(await page.locator('.map-single .point-dot').count(), 1);
    await page.click('.map-single');
    assert.equal(await page.evaluate(() => customPtLayers[0]._group.getLayers().length), 2);
    await page.click('.legend-reset');
    assert.equal(await page.locator('.point-cluster').count(), 1);
    await page.evaluate(() => map.setView([41.31, 69.24], 16, { animate: false }));
    assert.equal(await page.locator('.map-single .pin2').count(), 1);
    assert.deepEqual(await page.evaluate(() => customPtLayers.map(l => [l.visible, l._shownCount])), [[true, 1], [true, 2]]);
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  await t.test('address review separates co-located shops, applies nearest exclusions and exports the reviewed rows', async () => {
    const s = await open('viewer');
    const { page } = s;
    await page.waitForFunction(() => !!_updatePollTimer);
    await page.click('[data-tab="tab-analysis"]');
    const checks = await page.evaluate(() => {
      const rec = (name, code, metres) => ({ name, code, lat: 41.31 + metres * 180 / (Math.PI * 6371000), lon: 69.24 });
      const src = [rec('Магазин', 'A', 20), rec('Маркет', 'B', 20), rec('Киоск', 'C', 400), rec('Далеко', 'D', 500.2)];
      customPtLayers = [
        { id: 'src', name: 'Активная база', recs: src },
        { id: 'ref', name: 'Ориентиры', recs: [rec('Центр', 'R', 0)] },
        { id: 'ex', name: 'Исключения', recs: [rec('Рядом', 'X', 410), rec('Другая', 'A', 4000)] },
      ];
      selectedCities = []; boundSel = [];
      addrSrcKeys = ['__cpt__src']; addrRefKeys = ['__cpt__ref']; rtExclKeys = ['__cpt__ex'];
      rtRadius = 500; rtRadiusOp = 'lte'; rtExclRadius = 50; rtExclOp = 'gt';
      const far = runAddrFilter().rejected.map(p => p.code);
      rtExclOp = 'lt';
      src.push({ ...src[0] });
      addrMerge = true;
      const merged = runAddrFilter();
      src.pop(); addrMerge = false;
      const other = rec('За пределами', 'O', 21);
      other.fil = 'Самарканд';
      customPtLayers[1].recs.push(other);
      selectedCities = ['Ташкент'];
      const inside = runAddrFilter().points[0]._nearRef.name;
      addrOutside = true;
      const outside = runAddrFilter().points[0]._nearRef.name;
      addrOutside = false;
      syncControls();
      return [far, merged.merged, merged.points.length, inside, outside];
    });
    assert.deepEqual(checks, [['A', 'B'], 1, 2, 'Центр', 'За пределами']);
    await page.click('#btn-addr-preview');
    await page.waitForSelector('#ad-rows tr[data-index]');
    assert.deepEqual(await page.locator('#ad-tabs b').allTextContents(), ['2', '1', '1']);
    await page.click('#ad-rows button');
    await page.waitForSelector('.leaflet-popup');
    await page.click('[data-kind="rejected"]');
    assert.match(await page.locator('#ad-rows').innerText(), /Рядом/);
    await page.check('#ad-code');
    assert.equal(await page.isVisible('#ad-results'), false);
    await page.click('#btn-addr-preview');
    assert.deepEqual(await page.locator('#ad-tabs b').allTextContents(), ['1', '2', '1']);
    await page.uncheck('#ad-code');
    await page.click('#btn-addr-preview');
    await page.fill('#ad-search', 'Маркет');
    const sheet = await page.evaluate(async () => {
      await ensureSheetLibs();
      let rows;
      XLSX.writeFile = wb => { rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }); };
      await exportRetraffic();
      return [rows.length, rows[1][1], rows[0].includes('Объём')];
    });
    assert.deepEqual(sheet, [2, 'Маркет', false]);
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  await t.test('UZ cities search, outlines, reset and persisted theme', async () => {
    const s = await open('viewer');
    const { page } = s;
    await page.waitForFunction(() => !!_updatePollTimer);
    await page.click('#side hm-theme button');
    assert.equal(await page.evaluate(() => localStorage.getItem('hm_theme')), 'light');
    assert.deepEqual(await page.evaluate(() => [
      CITIES.length, citiesWithBounds(CITIES).length,
      CITIES.filter(c => cityScopeAvailable(c) && !inCityProper(c, ...window.HM_UZ_CITIES[c].center)),
    ]), [120, 119, []]);
    await page.click('#city-filter-trigger');
    for (const query of ['Янгиюсь', 'Янгийўл', 'Yangiyo‘l', 'Янгиюль']) {
      await page.fill('#city-filter-search', query);
      assert.equal(await page.isVisible('[data-city-option="Янгиюль"]'), true);
    }
    await page.press('#city-filter-search', 'Enter');
    await page.waitForFunction(() => map.getZoom() >= 11 && !map._animatingZoom);
    assert.deepEqual(await page.evaluate(() => [
      selectedCities, cityScope, cityOutlines.getLayers().length,
      recInCities({ lat: 41.121, lon: 69.06, fil: 'Ташкент' }),
      recInCities({ lat: 41.31, lon: 69.28, fil: 'Ташкент' }),
    ]), [['Янгиюль'], 'city', 3, true, false]);
    await page.click('#city-filter-trigger');
    await page.click('#city-filter-clear');
    assert.equal(await page.evaluate(() => cityOutlines.getLayers().length), 0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
    assert.deepEqual(s.errors, []);
    await s.close();
  });

  await t.test('admin signs in and the map starts without page errors', async () => {
    const s = await open('boss');
    assert.deepEqual(s.errors, []);
    assert.equal(await s.page.isVisible('#map'), true);
    await s.close();
  });

  // Видимость меняется с задержкой (hoverMenu, анимация) — ждём то, что
  // увидит пользователь, а не состояние в тот же тик.
  const shown = (page, sel) => page.locator(sel).waitFor({ state: 'visible', timeout: 5000 });
  const gone = (page, sel) => page.locator(sel).waitFor({ state: 'hidden', timeout: 5000 });

  await t.test('a hint opens on hover, stays pinned after click and closes on Escape', async () => {
    const s = await open('boss');
    const icon = s.page.locator('.tip-icon[data-tip]:visible').first();
    await icon.hover();
    await shown(s.page, '#hm-tip');
    await icon.click();
    await s.page.mouse.move(900, 400);
    await s.page.waitForTimeout(500);
    assert.equal(await s.page.isVisible('#hm-tip'), true, 'pinned hint survives leaving it');
    assert.equal(await icon.getAttribute('aria-expanded'), 'true');
    await icon.press('Escape');
    await gone(s.page, '#hm-tip');
    assert.equal(await icon.getAttribute('aria-expanded'), 'false');
    await s.close();
  });

  await t.test('the map switcher menu opens and closes on Escape', async () => {
    const s = await open('boss');
    await s.page.click('#map-switch');
    await shown(s.page, '#map-menu');
    assert.equal(await s.page.getAttribute('#map-switch', 'aria-expanded'), 'true');
    await s.page.keyboard.press('Escape');
    await gone(s.page, '#map-menu');
    assert.equal(await s.page.getAttribute('#map-switch', 'aria-expanded'), 'false');
    await s.close();
  });

  await t.test('distribution account opens only its new Uzbekistan map and saves a private file', async () => {
    const boss = await openAdmin('#users');
    await boss.page.click('#u-dist');
    await boss.page.fill('#n-name', 'expansion.test');
    const password = await boss.page.inputValue('#n-pass');
    await boss.page.click('#n-create');
    await boss.page.waitForSelector('#a-dlg-ok');
    await boss.close();
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const page = await ctx.newPage();
      page.on('dialog', d => d.accept());
      await page.route(web.base + '/index.html', async route => {
        const response = await route.fetch({ maxRetries: 2 });
        await route.fulfill({ response, body: (await response.text()).replace(PROD_SERVER, `window._HM_SERVER_URL = '${api.base}'`) });
      });
      await page.goto(web.base + '/index.html', { waitUntil: 'domcontentloaded' });
      assert.equal(await page.locator('.uz-region:visible').count(), 14);
      assert.equal(await page.locator('.uz-city:visible').count(), 12);
      await page.click('.atlas-switch button:nth-child(2)');
      assert.equal(await page.locator('.uz-shapes path:visible').count(), 6);
      await page.click('.atlas-switch button:nth-child(3)');
      assert.equal(await page.locator('.uz-radii circle:visible').count(), 3);
      assert.equal(await page.innerText('#atlas-title'), 'Зоны покрытия');
      await page.click('.login-help summary');
      assert.ok(await page.isVisible('.login-help p'));
      await page.click('.login-help summary');
      assert.equal(await page.isVisible('.login-help p'), false);
      await page.fill('#auth-user', 'expansion.test');
      await page.fill('#auth-pass', 'example');
      await page.click('#auth-reveal');
      assert.equal(await page.getAttribute('#auth-pass', 'type'), 'text');
      await page.route(api.base + '/auth/login', route => route.fulfill({
        status: 401, headers: { 'Access-Control-Allow-Origin': web.base, 'Access-Control-Allow-Credentials': 'true' },
      }), { times: 1 });
      await page.press('#auth-pass', 'Enter');
      await page.waitForSelector('#auth-err.show');
      assert.match(await page.innerText('#auth-err'), /Неверный логин/);
      assert.equal(await page.inputValue('#auth-pass'), '');
      assert.equal(await page.getAttribute('#auth-pass', 'type'), 'password');
      await page.fill('#auth-pass', password);
      await page.click('#auth-submit');
      await page.waitForSelector('[data-country="uz"]:enabled');
      assert.deepEqual(await page.locator('#map-cards button').evaluateAll(els => els.map(b => [b.dataset.country, b.disabled])),
        [['uz', false], ['kg', true], ['mn', true]]);
      await page.click('[data-country="uz"]');
      await page.waitForSelector('#ex-import');
      assert.equal(await page.evaluate(() => MAP_LIST.length), 1);
      assert.equal(await page.evaluate(async () => (await authFetch(SERVER_URL + '/state?map=comdep')).status), 403);
      await page.click('#ex-demo');
      assert.equal(await page.innerText('#ex-percent'), '39%');
      await page.waitForFunction(() => document.querySelectorAll('.ex-label:not([hidden])').length === 18);
      const boxes = await page.locator('.ex-label').evaluateAll(labels => labels.map(l => l.getBoundingClientRect().toJSON()));
      for (const [i,a] of boxes.entries()) for (const b of boxes.slice(i+1)) {
        assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, 'city labels never overlap');
      }
      await page.locator('.ex-label', { hasText: 'Термез' }).click();
      assert.equal(await page.innerText('#ex-city h2'), 'Термез');
      assert.ok(await page.locator('#ex-city').evaluate(el => el === document.activeElement));
      await page.keyboard.press('Escape');
      assert.equal(await page.innerText('.ex-label:focus'), 'Термез');
      await page.keyboard.press('Enter');
      const estimate = await page.innerText('.ex-demographics summary');
      assert.match(estimate, /Курильщики 21\+\s*≈\s*[\d\s]+/);
      await page.click('.ex-demographics summary');
      assert.match(await page.innerText('.ex-demographics'), /10,15%/);
      assert.match(await page.innerText('#ex-city .ex-near'), /Самарканд[\s\S]*274 км/);
      await page.click('#ex-show-trip');
      assert.match(await page.innerText('#ex-distance'), /139 км/);
      await page.click('#ex-overview');
      await page.click('#ex-kpi button:nth-child(3)');
      assert.equal(await page.getAttribute('#ex-kpi button:focus', 'aria-pressed'), 'true');
      await page.locator('.ex-area').first().click();
      await page.click('#ex-city-close');
      assert.ok(await page.locator('.ex-area').first().evaluate(el => el === document.activeElement));
      assert.equal(await page.innerText('#ex-percent'), '39%', 'filter keeps the overall coverage');
      assert.ok(await page.locator('.ex-area').count() > 0);
      assert.equal(await page.locator('.ex-area span').first().innerText(), 'Вне радиуса');
      await page.click('#ex-measure');
      await page.selectOption('#ex-to', { index: 2 });
      assert.match(await page.innerText('#ex-distance'), /км/);
      await page.click('#ex-stop');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ex-demo');
      await page.setInputFiles('#ex-file', { name: 'example.csv', mimeType: 'text/csv',
        buffer: Buffer.from('Тип,Склад,Широта,Долгота,Радиус км,Город,Точка,Стики,Сигареты\nСклад,А,41.25,69.2,60,,,,\nТочка,А,41.31,69.28,,Ташкент,Пример,15,20') });
      await page.click('#ex-confirm button[value="save"]');
      await page.waitForSelector('#ex-msg:has-text("Личный файл")');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ex-overview');
      assert.match(await page.innerText('#ex-msg'), /Личный файл.*Точек 1/);
      await page.click('#ex-help');
      await page.click('#ex-try');
      await page.click('#ex-stop');
      assert.match(await page.innerText('#ex-msg'), /Личный файл.*Точек 1/);
      await page.fill('#ex-search', 'Ташкент');
      assert.equal(await page.locator('.ex-area:visible').count(), 1);
      await page.locator('.ex-area:visible').click();
      const [inside] = await Promise.all([page.waitForEvent('download'), page.click('#ex-inside')]);
      assert.match(inside.suggestedFilename(), /vse_tochki_tashkent.*\.xlsx/);
      await page.keyboard.press('Escape');
      await page.selectOption('#ex-kind', { index: 1 });
      assert.equal(await page.locator('.ex-area').count(), 12);
      await page.click('#ex-plan');
      assert.equal(await page.isVisible('#ex-cancel'), false);
      await page.locator('#map').click({ position: { x: 200, y: 200 } });
      assert.match(await page.innerText('#ex-gain'), /Сценарий/);
      assert.equal(await page.isVisible('#ex-cancel'), true);
      await page.click('#ex-cancel');
      assert.equal(await page.getAttribute('#ex-overview','aria-pressed'), 'true');
    } finally { await ctx.close(); }
  });
});
