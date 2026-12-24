/* global module */
/* Карта дистрибуции. В файле координаты центров задаются независимо
   от отгрузок, иначе территории без точек исчезали бы из анализа. */
(function () {
  'use strict';
  const key = s => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const num = s => key(s) ? Number(key(s).replace(',', '.')) : NaN;
  const zoneKey = (city, district) => JSON.stringify([key(city), key(district)]);
  const fmt = n => n == null ? '—' : n.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
  const approx = n => n == null ? '—' : '≈ '+fmt(n);
  const percent = v => (100*v).toLocaleString('ru-RU',{maximumFractionDigits:2})+'%';
  const km = n => fmt(n) + ' км';

  function parse(rows) {
    if (!rows.length || rows.length > 200000) throw Error('Ожидается от 1 до 200 000 строк');
    const depots = new Map(), areas = new Map(), points = [];
    rows.forEach((row, i) => {
      const r = Object.fromEntries(Object.entries(row).map(([k,v]) => [key(k), String(v ?? '').trim()]));
      const fail = text => { throw Error('Строка ' + (i + 2) + ' · ' + text); };
      function coords(a,b) {
        const lat = num(a), lon = num(b);
        if (!(lat >= 37 && lat <= 46 && lon >= 55 && lon <= 74)) fail('проверьте широту и долготу в пределах Узбекистана');
        return [lat,lon];
      }
      const type = key(r.тип || 'Точка'), city = r.город, district = r.район || '';
      const pos = coords(r.широта || r.lat, r.долгота || r.lon);
      if (type === 'город' || type === 'район') {
        if (!city || (type === 'район') !== !!district) fail('заполните город, для района также укажите его название');
        const pop = r.население ? num(r.население) : null;
        if (pop !== null && !(Number.isSafeInteger(pop) && pop >= 0)) fail('проверьте население');
        const id = zoneKey(city,district);
        if (areas.has(id)) fail('повтор территории');
        areas.set(id,{city,district,pos,pop});
        return;
      }
      const name = r.склад, id = key(name);
      if (!id) fail('не заполнен столбец «Склад»');
      if (type === 'склад' || r['широта склада'] || r['долгота склада']) {
        const radius = num(r['радиус км'] || r.радиус);
        if (!(radius > 0 && radius <= 2000)) fail('радиус склада должен быть больше 0 и не больше 2 000 км');
        const site = type === 'склад' ? pos : coords(r['широта склада'],r['долгота склада']);
        const old = depots.get(id);
        if (old && (old.radius !== radius || String(old.pos) !== String(site))) fail('разные координаты или радиусы одного склада');
        depots.set(id,{name,pos:site,radius});
      }
      if (type === 'склад') return;
      if (type !== 'точка' || !city || !r.точка) fail('укажите тип строки, название точки и город');
      const cig = num(r.сигареты || 0), sticks = num(r.стики || 0);
      if (![cig,sticks].every(v => Number.isFinite(v) && v >= 0)) fail('проверьте объёмы отгрузки');
      points.push({name:r.точка, code:r.код || '', city,district,pos,cig,sticks,id});
    });
    for (const p of points) if (!depots.has(p.id)) throw Error('Нет координат и радиуса склада «' + p.id + '». Добавьте строку «Склад»');
    if (!depots.size) throw Error('Добавьте хотя бы один склад');
    return {depots:[...depots.values()],areas:[...areas.values()],points};
  }

  // Расстояние до ближайшего склада и попадание в любой радиус — разные показатели.
  function coverage(pos, sites, distance) {
    let nearest = null, min = Infinity, count = 0;
    for (const site of sites) {
      const d = distance(pos,site.pos);
      if (d < min) { nearest = site; min = d; }
      if (d <= site.radius) count++;
    }
    return {nearest,min,count};
  }
  // Та же модель, что в «Городе». Считаем после применения населения из файла.
  function estimateAdults(pop, share, male, female) {
    if (!Number.isFinite(pop) || ![share,male,female].every(v=>Number.isFinite(v) && v>=0 && v<=1)) return null;
    const adults = pop * share;
    return {adults:Math.round(adults), smokers:Math.round(adults * ((male + female) / 2))};
  }
  if (typeof module !== 'undefined') { module.exports = {parse, coverage, estimateAdults}; return; }

  const columns = ['Тип','Склад','Широта','Долгота','Радиус км','Город','Район','Население','Код','Точка','Стики','Сигареты'];
  const example = [
    ['Склад','Центральный',41.25,69.2,60],
    ['Точка','Центральный',41.31,69.28,'','Ташкент','','','A01','Пример',15,20],
    ['Город','',40.522,68.78,'','Гулистан'],
    ['Район','',41.35,69.21,'','Ташкент','Алмазарский район']
  ];
  async function download(rows, name) {
    try {
      await ensureSheetLibs();
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'Экспансия');
      XLSX.writeFile(book,name + '.xlsx');
    } catch (_) { toast('Не удалось создать Excel', 'err'); }
  }

  window.startExpansion = async ({map,centers,stats,hav,smokeM,smokeF,id,admin,upload,multiple,request,key:writeKey}) => {
    const distance = (a,b) => hav(...a,...b) / 1000;
    const app = document.getElementById('app');
    app.classList.add('exp-mode');
    const panel = document.createElement('aside');
    panel.id = 'expansion';
    app.prepend(panel);
    panel.innerHTML = `
      <header><span class="ex-logo"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="m3 11 13-7 13 7-13 7Z" fill="currentColor"/><path d="m3 16 13 7 13-7M3 22l13 7 13-7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/></svg></span><div><h1>Дистрибуция</h1><small>Узбекистан</small></div>
        ${multiple ? '<button id="ex-maps">Карты</button>' : ''}<hm-theme></hm-theme><button id="ex-exit" aria-label="Выйти" title="Выйти"><svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5m-1-9h12m-5-5 5 5-5 5"/></svg></button></header>
      <div id="ex-scroll">
        <p id="ex-msg" role="status">Загружаем данные…</p>
        <div id="ex-content" hidden>
          <div id="ex-welcome">
            <div class="ex-hero">
              <svg viewBox="0 0 360 156" aria-hidden="true">
                <defs>
                  <pattern id="ex-grid" width="48" height="24" patternUnits="userSpaceOnUse"><path d="M0 0 48 24M48 0 0 24" stroke="var(--acc-l)" opacity=".17" stroke-width=".7"/></pattern>
                  <linearGradient id="ex-land" x2="1" y2="1"><stop stop-color="var(--acc)"/><stop offset="1" stop-color="var(--acc-d)"/></linearGradient>
                  <g id="ex-depot">
                    <path fill="var(--acc-d)" d="m0 0 39 20 55-28-39-20Z"/>
                    <path fill="var(--card)" d="M0-26 18-47 40-26V18L0-2Z"/>
                    <path fill="var(--acc-l2)" d="m40-28 47-24v46L40 18Z"/>
                    <path fill="var(--acc)" d="M17-49 66-74 90-52 40-26Z"/>
                    <path fill="var(--acc-l)" d="M-3-26 17-49 66-74 47-51 0-24Z"/>
                    <path fill="var(--ink)" d="m7-19 24 12V13L7 1Z"/>
                    <path d="m48-20 31-16m-31 22 31-16M10-12 28-3m-18-3 18 9" stroke="var(--acc-d)" stroke-width="3"/>
                  </g>
                  <g id="ex-map-pin">
                    <ellipse rx="16" ry="7" fill="var(--acc-l)" opacity=".3"/>
                    <path d="M0 0Q-14-16-14-24a14 14 0 0 1 28 0Q14-16 0 0" fill="var(--card)"/>
                    <circle cy="-24" r="6" fill="var(--acc-d)"/>
                  </g>
                </defs>
                <rect width="360" height="156" fill="url(#ex-grid)"/>
                <path d="m35 92 121-60 55 27 39-19 87 44-122 61-50-25-39 19Z" fill="url(#ex-land)" opacity=".38"/>
                <path d="m45 89 84 42 62-31 44 22 78-39-64-32-44 22-56-28-55 28" stroke="var(--acc)" fill="none" stroke-width="2" stroke-dasharray="5 4"/>
                <use href="#ex-depot" x="125" y="94"/>
                <use href="#ex-map-pin" x="45" y="89"/><use href="#ex-map-pin" x="313" y="83"/>
                <use href="#ex-map-pin" transform="translate(235 122) scale(.72)"/>
              </svg>
              <h2>Куда доставлять дальше?</h2>
              <p>Посмотрите, какие города уже в радиусе доставки и где открыть следующий склад.</p>
              <button class="ex-primary" id="ex-demo">Открыть пример <span aria-hidden="true">→</span></button>
              <small>Два учебных склада · без сохранения</small>
            </div>
          </div>
          <div id="ex-demo-bar" hidden>Учебные данные <button id="ex-stop">Закрыть пример</button></div>
          <div id="ex-error" role="alert" hidden></div>
          <div id="ex-work">
            <nav aria-label="Задачи карты">
              <button id="ex-overview">${uiIcon('shape',18)}Покрытие</button>
              <button id="ex-measure">${uiIcon('pin',18)}Расстояние</button>
              <button id="ex-plan">${uiIcon('plus',18)}Новый склад</button>
            </nav>
            <div id="ex-changes" hidden>Радиусы изменены для расчёта <button id="ex-restore">Сбросить</button></div>
            <section id="ex-route" hidden>
              <h2>Расстояние по прямой</h2>
              <p>От склада до города, района или другого склада. Дороги в расчёт не входят.</p>
              <label>Откуда<select id="ex-from"></select></label>
              <label>Куда<select id="ex-to"></select></label>
              <p id="ex-distance" role="status"></p>
              <label>Радиус доставки этого склада, км<input id="ex-radius" type="number" min="0.1" max="2000" step="any" required></label>
              <p>Измените радиус, чтобы сравнить варианты покрытия. Файл останется прежним.</p>

            </section>
            <section id="ex-scenario" hidden>
              <h2>Где открыть склад?</h2>
              <p>Укажите радиус доставки, чтобы оценить, сколько новых территорий охватит склад.</p>
              <label>Радиус нового склада, км<input id="ex-new-radius" type="number" min="0.1" max="2000" step="any" value="50" required></label>
              <div id="ex-gain" role="status"></div>
              <div class="ex-row"><button id="ex-move">Перенести склад</button><button id="ex-cancel">Убрать склад</button></div>
              <p>При выходе из режима пробный склад исчезнет.</p>
            </section>
            <div id="ex-coverage">
              <div class="ex-row"><select id="ex-kind" aria-label="Вид территории"><option>Города</option><option>Районы</option></select>
                <button id="ex-export">${uiIcon('download')} Отчёт Excel</button></div>
              <p id="ex-explain"></p>
              <div id="ex-summary"><div class="ex-summary-top"><span>Покрытие</span><strong id="ex-percent" aria-label="Доля территорий в радиусе доставки"></strong></div><div class="ex-track"><i></i></div>
              <div id="ex-kpi" aria-label="Фильтр по покрытию"></div></div>
              <div id="ex-filters">
                <input type="search" id="ex-search" placeholder="Найти город или район" aria-label="Найти город или район">
                <button id="ex-filter">В радиусе без отгрузок</button>
                <p id="ex-count"></p>
                <div id="ex-list"></div>
              </div>
            </div>
          </div>
          <section id="ex-data">
            <h2 id="ex-data-title">Ваши данные</h2>
            <p id="ex-scope"></p>
            <div class="ex-row"><button id="ex-import" class="ex-primary" ${upload?'':'hidden'}>${uiIcon('upload')} Загрузить файл</button>
            <input id="ex-file" hidden type="file" accept=".csv,.xlsx"><button id="ex-template">${uiIcon('sheet')} Скачать шаблон</button></div>
            <details><summary>Как заполнить шаблон</summary>
              <ol><li>Скачайте шаблон и замените примеры своими данными. Используйте первый лист Excel или CSV.</li>
              <li>Для каждого склада добавьте строку «Склад». Укажите название, широту, долготу и радиус доставки в километрах.</li>
              <li>Для каждой точки добавьте строку «Точка». Повторите название склада, укажите город, название точки, координаты и объёмы за один период. Для повторных поставок используйте один код точки.</li>
              <li>Дополнительные города и районы можно добавить без отгрузок. Укажите название, координаты центра и население. Для района заполните также город.</li></ol>
            </details>
          </section>
        </div>
      </div>
      <footer id="ex-foot" hidden><button id="ex-data-btn">${uiIcon('sheet')} Данные и шаблон</button><button id="ex-help">Как пользоваться?</button></footer>
      <dialog id="ex-confirm" aria-labelledby="ex-confirm-title">
        <h2 id="ex-confirm-title">Проверим файл</h2><p id="ex-preview"></p><p id="ex-warning"></p>
        <form method="dialog" class="ex-row"><button value="cancel">Отмена</button><button class="ex-primary" value="save">Загрузить</button></form>
      </dialog>
      <dialog id="ex-guide" aria-labelledby="ex-guide-title">
        <h2 id="ex-guide-title">Что показывает карта</h2>
        <p><b>Найти пробелы.</b> В «Покрытии» нажмите «Вне радиуса». Выберите город в списке, чтобы увидеть население, отгрузки и ближайший склад.</p>
        <p><b>Проверить поставки.</b> «В радиусе без отгрузок» покажет места, до которых склад может доставлять, но в файле нет объёмов.</p>
        <p><b>Сравнить варианты.</b> «Расстояние» измеряет путь по прямой. «Новый склад» показывает, какие города или районы добавятся к зоне доставки.</p>
        <form method="dialog" class="ex-row"><button id="ex-try">Посмотреть пример</button><button class="ex-primary">Понятно</button></form>
      </dialog>`;
    const controls = L.control({position:'topleft'});
    controls.onAdd = () => {
      const box = L.DomUtil.create('div','ex-controls');
      box.innerHTML = '<button id="ex-fit">'+uiIcon('shape',17)+' Вся карта</button><span id="ex-hint" hidden></span>';
      L.DomEvent.disableClickPropagation(box);
      return box;
    };
    controls.addTo(map);
    const legend = L.control({position:'bottomleft'});
    legend.onAdd = () => {
      const box = L.DomUtil.create('div','ex-legend');
      box.id = 'ex-legend';
      box.innerHTML = '<span>В радиусе</span><span>Вне радиуса</span><span>Склад</span><span>Точка отгрузки</span>';
      box.hidden = true;
      L.DomEvent.disableClickPropagation(box);
      return box;
    };
    legend.addTo(map);
    const el = name => document.getElementById('ex-'+name);
    el('exit').onclick = () => document.getElementById('logout-btn').click();
    if (multiple) el('maps').onclick = () => { sessionStorage.removeItem('hm_map'); location.reload(); };
    map.setMinZoom(4);
    map.invalidateSize();
    const fit = () => map.fitBounds([[37.18,55.99],[45.59,73.15]],{paddingTopLeft:[20,52],paddingBottomRight:[20,62]});
    fit();
    L.control.zoom({position:'topright'}).addTo(map);
    const group = L.layerGroup().addTo(map);
    // Географические слои используют палитру светлой подложки, независимо от оформления панелей.
    const css = name => getComputedStyle(document.documentElement).getPropertyValue('--'+name).trim();
    const green = css('rec-ink'), red = css('danger'), teal = css('acc-d'), ink = css('ink');
    // Natural Earth, Admin 0, 1:50m via world-atlas 2.0.2. Обзорный контур, не для расчётов.
    const outline = L.geoJSON({"type":"MultiPolygon","coordinates":[[[[70.948,42.248],[70.98,42.267],[71.038,42.284],[71.131,42.25],[71.214,42.206],[71.232,42.186],[71.229,42.163],[71.031,42.078],[70.912,42.038],[70.858,42.031],[70.843,42.019],[70.804,41.923],[70.728,41.906],[70.631,41.875],[70.563,41.831],[70.455,41.725],[70.181,41.571],[70.177,41.54],[70.203,41.514],[70.289,41.496],[70.408,41.449],[70.473,41.413],[70.645,41.46],[70.689,41.449],[70.735,41.401],[70.782,41.262],[70.861,41.226],[70.962,41.196],[71.027,41.187],[71.11,41.153],[71.225,41.14],[71.301,41.153],[71.394,41.123],[71.409,41.135],[71.419,41.342],[71.499,41.307],[71.545,41.309],[71.585,41.333],[71.607,41.368],[71.621,41.436],[71.603,41.503],[71.639,41.535],[71.664,41.541],[71.686,41.533],[71.697,41.515],[71.7,41.455],[71.758,41.429],[71.794,41.413],[71.826,41.361],[71.859,41.311],[71.88,41.194],[71.959,41.187],[72.053,41.165],[72.114,41.187],[72.165,41.173],[72.183,41.118],[72.179,41.068],[72.186,41.026],[72.211,41.014],[72.294,41.04],[72.363,41.043],[72.427,41.019],[72.507,40.982],[72.622,40.884],[72.658,40.87],[72.831,40.863],[72.867,40.842],[72.928,40.842],[72.989,40.861],[73.133,40.828],[73.137,40.811],[73.111,40.786],[72.773,40.651],[72.748,40.609],[72.679,40.555],[72.604,40.526],[72.568,40.524],[72.402,40.578],[72.384,40.566],[72.37,40.543],[72.37,40.519],[72.406,40.463],[72.388,40.427],[72.359,40.401],[72.255,40.423],[72.233,40.439],[72.233,40.455],[72.193,40.455],[72.132,40.439],[72.013,40.34],[71.97,40.29],[71.956,40.259],[71.902,40.241],[71.844,40.234],[71.772,40.187],[71.693,40.153],[71.668,40.179],[71.65,40.208],[71.628,40.217],[71.581,40.21],[71.52,40.208],[71.459,40.241],[71.376,40.276],[71.304,40.286],[71.095,40.271],[70.991,40.255],[70.959,40.239],[70.901,40.234],[70.653,40.201],[70.602,40.213],[70.566,40.267],[70.534,40.325],[70.469,40.345],[70.397,40.361],[70.372,40.384],[70.368,40.411],[70.379,40.439],[70.383,40.453],[70.548,40.562],[70.699,40.661],[70.714,40.668],[70.725,40.687],[70.75,40.722],[70.75,40.739],[70.638,40.779],[70.635,40.797],[70.656,40.816],[70.656,40.84],[70.577,40.911],[70.44,41.024],[70.401,41.035],[70.372,41.028],[70.318,40.92],[70.293,40.892],[70.138,40.821],[70.005,40.771],[69.774,40.684],[69.713,40.658],[69.67,40.661],[69.63,40.679],[69.497,40.767],[69.414,40.797],[69.356,40.767],[69.31,40.724],[69.313,40.635],[69.259,40.588],[69.205,40.566],[69.302,40.328],[69.295,40.297],[69.22,40.288],[69.274,40.198],[69.227,40.187],[69.112,40.208],[68.953,40.222],[68.651,40.182],[68.629,40.167],[68.622,40.147],[68.64,40.128],[68.784,40.127],[68.928,40.137],[68.968,40.12],[68.971,40.09],[68.957,40.071],[68.91,40.068],[68.806,40.05],[68.791,40.031],[68.788,40.014],[68.824,39.96],[68.863,39.927],[68.87,39.908],[68.852,39.891],[68.831,39.884],[68.798,39.91],[68.777,39.904],[68.77,39.882],[68.759,39.856],[68.734,39.837],[68.687,39.847],[68.64,39.838],[68.611,39.743],[68.586,39.635],[68.507,39.562],[68.464,39.536],[68.399,39.529],[68.302,39.538],[68.244,39.549],[68.078,39.564],[67.909,39.594],[67.718,39.621],[67.542,39.557],[67.492,39.519],[67.459,39.483],[67.427,39.465],[67.351,39.241],[67.358,39.217],[67.402,39.196],[67.618,39.151],[67.65,39.132],[67.668,39.109],[67.675,39.009],[67.693,38.995],[67.769,38.983],[67.877,38.983],[67.96,38.993],[68.046,38.984],[68.104,38.962],[68.132,38.927],[68.147,38.891],[68.046,38.67],[68.057,38.589],[68.086,38.474],[68.143,38.384],[68.251,38.295],[68.334,38.238],[68.352,38.212],[68.356,38.17],[68.341,38.116],[68.294,38.033],[68.237,37.96],[68.176,37.929],[68.089,37.835],[68.01,37.721],[67.862,37.571],[67.816,37.486],[67.798,37.245],[67.758,37.172],[67.754,37.2],[67.7,37.227],[67.607,37.222],[67.546,37.236],[67.517,37.267],[67.441,37.259],[67.319,37.21],[67.196,37.234],[67.07,37.335],[66.829,37.372],[66.523,37.349],[66.509,37.458],[66.512,37.599],[66.527,37.786],[66.628,37.932],[66.628,37.96],[66.606,37.986],[66.574,38.01],[66.39,38.05],[66.336,38.073],[66.264,38.118],[66.174,38.167],[66.095,38.2],[65.972,38.245],[65.857,38.269],[65.789,38.25],[65.728,38.226],[65.67,38.226],[65.612,38.238],[65.4,38.349],[65.076,38.54],[64.82,38.672],[64.658,38.736],[64.622,38.757],[64.532,38.816],[64.309,38.977],[64.162,38.953],[63.953,39.059],[63.762,39.161],[63.722,39.187],[63.506,39.377],[63.29,39.5],[63.056,39.634],[62.905,39.717],[62.65,39.859],[62.527,39.944],[62.484,39.976],[62.441,40.036],[62.376,40.331],[62.297,40.467],[62.189,40.542],[62.095,40.684],[62.016,40.894],[61.955,41.031],[61.904,41.094],[61.8,41.163],[61.645,41.239],[61.498,41.276],[61.444,41.274],[61.418,41.265],[61.386,41.252],[61.328,41.194],[61.242,41.189],[61.181,41.191],[61.12,41.212],[60.932,41.229],[60.868,41.248],[60.756,41.246],[60.515,41.217],[60.454,41.222],[60.202,41.349],[60.09,41.399],[60.068,41.427],[60.068,41.475],[60.104,41.545],[60.137,41.594],[60.122,41.646],[60.076,41.701],[60.076,41.76],[60.108,41.793],[60.176,41.783],[60.202,41.804],[60.191,41.835],[60.155,41.857],[60.108,41.908],[59.964,41.955],[59.942,41.974],[59.95,41.995],[59.975,42.019],[59.978,42.067],[59.982,42.132],[60,42.165],[60.007,42.191],[59.986,42.212],[59.935,42.236],[59.86,42.295],[59.762,42.302],[59.453,42.3],[59.356,42.323],[59.276,42.356],[59.201,42.482],[59.161,42.512],[59.122,42.524],[59.035,42.528],[58.931,42.54],[58.877,42.562],[58.729,42.677],[58.589,42.779],[58.531,42.682],[58.477,42.663],[58.355,42.672],[58.261,42.689],[58.207,42.666],[58.153,42.628],[58.16,42.602],[58.204,42.576],[58.29,42.528],[58.42,42.406],[58.477,42.34],[58.484,42.317],[58.474,42.3],[58.456,42.291],[58.43,42.291],[58.398,42.293],[58.376,42.312],[58.369,42.347],[58.326,42.399],[58.283,42.429],[58.232,42.448],[58.164,42.462],[58.074,42.486],[58.027,42.488],[57.984,42.458],[57.944,42.42],[57.923,42.335],[57.854,42.231],[57.815,42.189],[57.685,42.165],[57.383,42.156],[57.289,42.123],[57.228,42.085],[57.113,41.956],[57.034,41.915],[56.965,41.857],[56.983,41.67],[57.019,41.451],[57.077,41.39],[57.113,41.371],[57.12,41.35],[57.095,41.331],[57.066,41.307],[57.019,41.264],[56.965,41.265],[56.861,41.276],[56.774,41.288],[56.479,41.3],[56.242,41.311],[55.979,41.323],[55.979,41.552],[55.979,41.781],[55.979,42.01],[55.975,42.241],[55.975,42.47],[55.975,42.699],[55.975,42.929],[55.975,43.159],[55.975,43.389],[55.975,43.618],[55.975,43.847],[55.975,44.076],[55.975,44.307],[55.975,44.536],[55.975,44.765],[55.975,44.994],[56.101,45.024],[56.26,45.059],[56.411,45.093],[56.587,45.135],[56.792,45.182],[56.965,45.22],[57.17,45.267],[57.329,45.303],[57.476,45.338],[57.667,45.378],[57.962,45.441],[58.124,45.474],[58.29,45.51],[58.448,45.543],[58.556,45.555],[58.668,45.508],[58.808,45.442],[58.945,45.376],[59.082,45.31],[59.222,45.244],[59.359,45.178],[59.5,45.112],[59.636,45.046],[59.773,44.98],[59.914,44.916],[60.05,44.85],[60.187,44.784],[60.328,44.718],[60.464,44.652],[60.601,44.586],[60.742,44.52],[60.878,44.454],[61.008,44.394],[61.066,44.349],[61.098,44.248],[61.159,44.168],[61.271,44.083],[61.386,43.994],[61.526,43.876],[61.624,43.797],[61.724,43.713],[61.886,43.578],[61.991,43.493],[62.074,43.489],[62.239,43.51],[62.459,43.536],[62.635,43.559],[62.848,43.585],[63.049,43.609],[63.208,43.628],[63.445,43.613],[63.679,43.599],[63.848,43.588],[64.014,43.578],[64.208,43.566],[64.316,43.559],[64.442,43.552],[64.496,43.571],[64.604,43.614],[64.705,43.652],[64.813,43.694],[64.907,43.715],[65.004,43.649],[65.083,43.574],[65.17,43.494],[65.27,43.418],[65.368,43.371],[65.497,43.31],[65.569,43.205],[65.67,43.064],[65.735,42.972],[65.803,42.876],[65.9,42.915],[66.005,42.955],[66.102,42.991],[66.088,42.873],[66.077,42.767],[66.062,42.606],[66.048,42.472],[66.016,42.314],[66.012,42.194],[66.012,42.088],[66.008,42.005],[66.192,42.001],[66.329,41.998],[66.498,41.995],[66.516,41.889],[66.538,41.741],[66.574,41.607],[66.602,41.495],[66.646,41.349],[66.667,41.271],[66.71,41.179],[66.75,41.158],[66.815,41.142],[67.038,41.153],[67.225,41.163],[67.373,41.17],[67.528,41.177],[67.736,41.187],[67.805,41.165],[67.866,41.18],[67.934,41.196],[67.992,41.13],[68.021,41.097],[68.06,41.061],[68.114,41.029],[68.089,40.96],[68.057,40.861],[68.046,40.809],[68.111,40.753],[68.161,40.722],[68.291,40.656],[68.413,40.62],[68.496,40.609],[68.572,40.623],[68.6,40.66],[68.593,40.712],[68.557,40.765],[68.561,40.83],[68.582,40.877],[68.662,40.962],[68.737,41.041],[68.852,41.123],[68.986,41.205],[69.043,41.264],[69.065,41.366],[69.155,41.425],[69.248,41.46],[69.367,41.491],[69.4,41.541],[69.565,41.628],[69.662,41.672],[69.788,41.698],[69.961,41.753],[70.095,41.821],[70.224,41.946],[70.329,42.028],[70.415,42.078],[70.491,42.08],[70.541,42.04],[70.584,42.036],[70.613,42.055],[70.663,42.107],[70.714,42.168],[70.764,42.194],[70.861,42.208],[70.948,42.248]],[[70.653,40.937],[70.649,40.962],[70.62,41.002],[70.573,41.024],[70.552,41.015],[70.57,40.982],[70.624,40.934],[70.653,40.937]]],[[[71.207,39.892],[71.157,39.884],[71.063,39.885],[71.013,39.896],[71.045,39.976],[71.045,39.993],[71.041,39.995],[71.016,40.005],[70.973,40.038],[70.962,40.088],[70.977,40.134],[71.005,40.153],[71.023,40.149],[71.081,40.08],[71.131,40.059],[71.229,40.048],[71.178,39.979],[71.214,39.906],[71.207,39.892]]],[[[71.779,39.95],[71.754,39.908],[71.707,39.918],[71.668,39.946],[71.682,39.969],[71.736,39.981],[71.765,39.993],[71.79,39.995],[71.779,39.95]]]]}, {
      interactive:false, style:{color:teal,weight:1.4,opacity:.55,fillOpacity:.07}
    });
    const syncOutline = () => {
      if (map.getZoom() <= 7) outline.addTo(map).eachLayer(layer=>layer.bringToBack());
      else outline.remove();
    };
    map.on('zoomend',syncOutline);
    syncOutline();
    const query = '?map=' + encodeURIComponent(id);
    const personal = '/my/layers' + query, shared = '/state' + query;
    async function api(url, data) {
      const res = await request(url, {signal:AbortSignal.timeout(60000), ...(data ? {
        method:'POST', headers:{'Content-Type':'application/json','X-API-Key':writeKey},body:JSON.stringify(data)
      } : {})});
      if (!res.ok) throw Error((await res.json().catch(()=>({}))).error || 'Сервер вернул ' + res.status);
      return res.json();
    }
    const layerId = 'expansion-v1';
    let filter = 0;
    let mode, dataset, own, snapshot, sites, target, planning, trial, areas;
    const blank = {depots:[],points:[],areas:[]};
    const selected = () => sites[el('from').selectedIndex];
    const option = name => '<option>'+esc(name)+'</option>';
    function reset() {
      sites = dataset.depots.map(d => ({...d}));
      trial = target = null;
      planning = false;
      refreshShipments();
      el('from').innerHTML = sites.map(d=>option(d.name)).join('') || option('Нет складов');
      el('from').disabled = !sites.length;
      el('radius').value = selected()?.radius || 50;
      el('to').innerHTML = option('Выберите город, район или склад') + sites.map(d=>option('Склад · '+d.name)).join('') +
        areas.filter(a=>a.pos).map(a=>option(a.label)).join('');
    }
    function prepare(data,source) {
      dataset = data;
      const zones = new Map();
      const add = a => {
        const k = zoneKey(a.city,a.district);
        const old = zones.get(k);
        zones.set(k,{...old,...a,pop:a.pop ?? old?.pop, label:a.district ? a.district+' · '+a.city : a.city,
          codes:new Set(),cig:0,sticks:0});
      };
      for (const [city,pos] of Object.entries(centers)) add({city,pos,pop:stats[city]?.pop,note:stats[city]?.popNote});
      for (const d of window.HM_TSHK_DISTRICTS || []) {
        const geo = {type:'MultiPolygon',coordinates:d.mp};
        const pos = L.geoJSON(geo).getBounds().getCenter();
        add({city:'Ташкент',district:d.ru,geo,pos:[pos.lat,pos.lng],pop:d.pop,note:'Нацкомстат, 01.01.2026'});
      }
      for (const a of data.areas) add({...a,note:a.pop != null ? 'Из файла' : zones.get(zoneKey(a.city,a.district))?.note});
      const codes = new Set();
      for (const p of data.points) {
        const code = p.code || JSON.stringify([p.name,p.pos]);
        codes.add(code);
        for (const district of p.district ? ['',p.district] : ['']) {
          const k = zoneKey(p.city,district);
          if (!zones.has(k)) add({city:p.city,district});
          const z = zones.get(k);
          z.codes.add(code); z.cig += p.cig; z.sticks += p.sticks;
        }
      }
      const shares = new Map(Object.entries(stats).map(([city,s])=>[key(city),s.adult]));
      for (const zone of zones.values()) {
        zone.share = shares.get(key(zone.city));
        zone.estimate = estimateAdults(zone.pop,zone.share,smokeM,smokeF);
      }
      areas = [...zones.values()].sort((a,b)=>(b.pop||0)-(a.pop||0));
      el('msg').textContent = source + ' · Точек ' + fmt(codes.size) + ' · Складов ' + data.depots.length;
      el('content').hidden = false;
      el('error').hidden = true;
      el('kind').selectedIndex = 0;
      reset();
      showMode(sites.length ? 'overview' : 'data');
    }
    const names = document.createElement('div');
    names.className = 'ex-names';
    map.getContainer().append(names);
    L.DomEvent.disableClickPropagation(names);
    const card = document.createElement('section');
    card.id = 'ex-city';
    card.hidden = true;
    card.setAttribute('aria-labelledby','ex-city-title');
    card.tabIndex = -1;
    document.body.append(card);
    let active, opener;
    function closeDetails() {
      card.hidden = true;
      if (active) {
        active.label.classList.remove('is-active');
        active.dot.setStyle({weight:2,radius:sites.length?7:5});
        active.row.classList.remove('ex-selected');
        active.row.removeAttribute('aria-current');
        active = null;
      }
    }
    map.on('click popupopen',closeDetails);
    function dismissDetails() {
      if (!active) return;
      const target = opener.hidden ? active.row : opener;
      closeDetails();
      target.focus({preventScroll:true});
    }
    document.addEventListener('keydown', e => {
      if (e.key==='Escape' && active) dismissDetails();
    });

    function openDetails(item, source) {
      const {area:a,coverage:c,label,dot,row} = item;
      map.closePopup();
      closeDetails();
      active = item;
      opener = source;
      row.setAttribute('aria-current','true');
      label.classList.add('is-active');
      row.classList.add('ex-selected');
      dot.setStyle({weight:4,radius:10});
      const near = c.nearest;
      const gap = near && c.min-near.radius;
      const contour = a.district ? a.geo?.coordinates :
        Object.entries(window.HM_UZ_CITIES || {}).find(([name]) => key(name) === key(a.city))?.[1].mp;
      const total = a.sticks+a.cig;
      const share = total ? Math.round(100*a.sticks/total) : 0;
      const population = a.pop == null ? 'Нет данных' : fmt(a.pop);
      const point = map.latLngToContainerPoint(a.pos);
      card.classList.toggle('ex-city-left',point.x>map.getSize().x/2);
      card.innerHTML = `
        <header>
          <button type="button" id="ex-city-close" aria-label="Закрыть карточку">${uiIcon('x',18)}</button>
          <small>${a.district?'Район':'Город'} · Узбекистан</small>
          <h2 id="ex-city-title">${esc(a.label)}</h2>
          <span class="ex-state" style="--state:${near ? c.count ? green : red : teal}">${esc(a.status)}</span>
        </header>
        <div class="ex-city-body">
          <div class="ex-pair">
            <div>Население<strong>${population}</strong></div>
            <div>Точек отгрузки<strong>${fmt(a.codes.size)}</strong></div>
          </div>
          <details class="ex-demographics">
            <summary>
              <span>Жители 21+<strong>${approx(a.estimate?.adults)}</strong></span>
              <span>Курильщики 21+<strong>${approx(a.estimate?.smokers)}</strong></span>
              <small>${a.estimate?'Как рассчитана оценка':'Почему нет оценки'}</small>
            </summary>
            <p>${a.estimate ? `Доля жителей 21+ по оценке для ${a.district?'города в целом':'города'} — ${percent(a.share)}.
              Для расчёта приняты равные доли мужчин и женщин. Доля курящих среди взрослых по стране — ${percent(smokeM)} и ${percent(smokeF)} соответственно (ВОЗ, 2024, по справочнику проекта).` :
              'Для расчёта нужны население территории и доля жителей от 21 года.'}</p>
            ${a.estimate ? `<p>${fmt(a.estimate.adults)} × ${percent((smokeM+smokeF)/2)} ≈ ${fmt(a.estimate.smokers)} чел. Это модельная оценка. Отдельного замера для этой территории и возраста 21+ в справочнике нет.</p>` : ''}
          </details>
          <h3>Отгрузки</h3>
          <div class="ex-products">
            <div>Стики <b>${fmt(a.sticks)}</b></div>
            <div>Сигареты <b>${fmt(a.cig)}</b></div>
          </div>
          ${total ? `<div class="ex-mix" aria-label="Доля стиков ${share}%"><i style="width:${share}%"></i></div>` :
            '<div class="ex-no-sales">Нет отгрузок за период</div>'}
          ${near ? `<div class="ex-near">
            <small>Ближайший склад · по прямой</small>
            <div><b>${esc(near.name)}</b><strong>${km(c.min)}</strong></div>
            <p>Радиус ${km(near.radius)} · ${gap>0?'за пределами на '+km(gap):'запас '+km(-gap)}</p>
            <p>${c.count ? 'В зоне доставки · '+c.count+' '+plural(c.count,'склад','склада','складов') : 'Ни один склад не покрывает центр'}</p>
          </div>` : '<p>Загрузите склады, чтобы оценить покрытие.</p>'}
          ${a.note ? '<small class="ex-source">Население · '+esc(a.note)+'</small>' : ''}
          ${contour && dataset !== demo ? '<button type="button" id="ex-inside">'+uiIcon('sheet',16)+' Все точки внутри · Excel</button>' : ''}
          ${near && !trial ? '<button type="button" id="ex-show-trip">'+uiIcon('pin',16)+' Показать расстояние до склада</button>' : ''}
        </div>`;
      card.hidden = false;
      card.scrollTop = 0;
      el('city-close').onclick = dismissDetails;
      card.focus({preventScroll:true});
      if (el('inside')) el('inside').onclick = () => {
        const zone = { boxes: mpBoxes(contour) };
        const depots = new Map(dataset.depots.map(d => [key(d.name), d.name]));
        const rows = dataset.points.filter(p => zoneHas(zone, ...p.pos)).map(p =>
          [depots.get(p.id), p.code, p.name, ...p.pos, p.city, p.district || '', p.sticks, p.cig]);
        if (!rows.length) return toast('Внутри границы нет точек отгрузки', 'err');
        download([['Склад','Код','Точка','Широта','Долгота','Город','Район','Стики','Сигареты'], ...rows],
          'vse_tochki_' + translit(a.label));
      };
      if (el('show-trip')) el('show-trip').onclick = () => {
        showMode('measure');
        el('from').selectedIndex = sites.indexOf(near);
        el('radius').value = near.radius;
        el('to').selectedIndex = 1 + sites.length + areas.filter(x=>x.pos).indexOf(a);
        el('to').onchange();
        el('to').focus({preventScroll:true});
      };
    }

    // Размещаем подписи вокруг маркеров, сначала проверяя ближайшие позиции.
    let items = [];
    function layoutNames() {
      const size = map.getSize();
      const bounds = map.getContainer().getBoundingClientRect();
      const boxes = [];
      for (const node of map.getContainer().querySelectorAll('.leaflet-control:not([hidden]),.ex-site')) {
        const r = node.getBoundingClientRect();
        boxes.push([r.left-bounds.left,r.top-bounds.top,r.right-bounds.left,r.bottom-bounds.top]);
      }
      const visible = [];
      names.hidden = false;
      for (const item of items) {
        const {x,y} = map.latLngToContainerPoint(item.area.pos);
        item.label.hidden = x<0 || y<0 || x>size.x || y>size.y;
        if (!item.label.hidden) {
          boxes.push([x-9,y-9,x+9,y+9]);
          visible.push({item,x,y});
        }
      }
      const dims = visible.map(({item})=>[item.label.offsetWidth,item.label.offsetHeight]);
      visible.forEach(({item,x,y},index)=>{
        const [w,h] = dims[index];
        const node = item.label;
        for (const gap of [13,25,42,65]) {
          for (const [dx,dy] of [[0,-1],[0,1],[1,0],[-1,0],[1,-1],[-1,1],[-1,-1],[1,1]]) {
            const left = Math.round(x+dx*(gap+w/2)-w/2);
            const top = Math.round(y+dy*(gap+h/2)-h/2);
            const right = left+w, bottom = top+h;
            if (left<3 || top<3 || right>size.x-3 || bottom>size.y-4) continue;
            if (boxes.some(([l,t,r,b])=>left<r+3 && right>l-3 && top<b+3 && bottom>t-3)) continue;
            boxes.push([left,top,right,bottom]);
            node.style.left = left+'px';
            node.style.top = top+'px';
            const line = node.firstElementChild;
            const ax = Math.max(left+5,Math.min(right-5,x)), ay = Math.max(top+4,Math.min(bottom-4,y));
            line.style.cssText = 'left:'+(ax-left)+'px;top:'+(ay-top)+'px;width:'+Math.max(0,Math.hypot(x-ax,y-ay)-7)+'px;transform:rotate('+Math.atan2(y-ay,x-ax)+'rad)';
            return;
          }
        }
        node.hidden = true;
      });
    }
    map.on('movestart',()=>{ names.hidden = true; });
    map.on('moveend resize',layoutNames);
    document.fonts.ready.then(layoutNames);

    // Точки отгрузки зависят только от загруженного файла и радиусов реальных складов.
    const shipments = L.layerGroup().addTo(map);
    function refreshShipments() {
      shipments.clearLayers();
      const byId = new Map(sites.map(d=>[key(d.name),d]));
      for (const p of dataset.points) {
        const site = byId.get(p.id);
        const d = distance(site.pos,p.pos);
        L.circleMarker(p.pos,{radius:4,color:d>site.radius?red:ink,weight:1,fillColor:teal,fillOpacity:1})
          .bindPopup(()=>'<b>'+esc(p.name)+'</b><br>'+esc(site.name)+' · '+km(d)+(d>site.radius?' · вне радиуса':'')+
            '<br>Стики '+fmt(p.sticks)+' · Сигареты '+fmt(p.cig)).addTo(shipments);
      }
    }

    function draw() {
      closeDetails();
      names.replaceChildren();
      items = [];
      group.clearLayers();
      const from = selected(), all = trial ? [...sites,trial] : sites;
      const districts = el('kind').selectedIndex === 1;
      const zones = areas.filter(a=>!!a.district === districts);
      let covered = 0, unknown = 0;
      const added = [];
      for (const [i,site] of sites.entries()) el('to').options[i+1].disabled = site===from;
      const list = [];
      const stroke = css('card'), muted = css('mut');
      for (const site of all) {
        const color = site === trial ? teal : ink;
        L.circle(site.pos,{radius:site.radius*1000,color,weight:1.5,fillOpacity:0.06,
          dashArray:site===trial?'6 5':null,interactive:false}).addTo(group);
        L.marker(site.pos,{icon:L.divIcon({className:site===trial?'ex-site ex-trial':'ex-site',iconSize:[28,28],html:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="m3 8 9-5 9 5v13H3ZM7 21V10h10v11M7 14h10M7 17h10"/></svg>' }),title:site.name})
          .bindTooltip(esc(site.name)+' · '+km(site.radius))
          .on('click',()=>{
            if (site===trial || mode==='plan') return;
            if (mode!=='measure') showMode('measure');
            el('from').selectedIndex = sites.indexOf(site);
            el('from').onchange();
          }).addTo(group);
      }
      zones.forEach(a=>{
        const c = a.pos && coverage(a.pos,all,distance);
        if (!c?.nearest) unknown++;
        if (c?.count) covered++;
        if (trial && c?.count && !coverage(a.pos,sites,distance).count) added.push(a.label);
        const status = !a.pos ? 'Нет центра' : !c.nearest ? 'Нет складов' : c.count ? 'В радиусе' : 'Вне радиуса';
        const color = !c?.nearest ? muted : c.count ? green : red;
        const match = [true,c?.count,c?.nearest && !c.count,!a.pos,c?.count && !a.cig && !a.sticks][filter];
        a.status = status;
        a.closest = c?.nearest?.name;
        a.km = c?.nearest ? c.min : null;
        if (!match) return;
        const btn = document.createElement('button');
        btn.className = 'ex-area'+(c?.count?' ex-served':'');
        btn.dataset.search = key(a.label);
        btn.innerHTML = '<b><i style="background:'+color+'"></i>'+esc(a.label)+'</b><span>'+status+'</span><small>Население '+fmt(a.pop)+' · Точек '+a.codes.size+
          (a.km!=null?' · '+esc(a.closest)+' в '+km(a.km):' · Добавьте координаты центра в файл')+'</small>';
        btn.disabled = !a.pos;
        if (a.pos) {
          const label = document.createElement('button');
          label.type = 'button';
          label.className = 'ex-label';
          label.innerHTML = '<i aria-hidden="true"></i>'+esc(a.label);
          names.append(label);
          const dot = L.circleMarker(a.pos,{radius:sites.length?7:5,color:stroke,weight:2,fillColor:sites.length?color:teal,fillOpacity:1}).addTo(group);
          const item = {label,dot,area:a,coverage:c,row:btn};
          items.push(item);
          const choose = event => {
            if (mode!=='measure') return openDetails(item, event.currentTarget===btn ? btn : label);
            el('to').selectedIndex = 1 + sites.length + areas.filter(x=>x.pos).indexOf(a);
            el('to').onchange();
          };
          if (a.geo) L.geoJSON(a.geo,{style:{weight:1,color,fillOpacity:0.16},bubblingMouseEvents:false}).on('click',choose).addTo(group);
          dot.options.bubblingMouseEvents = false;
          dot.on('click',choose);
          dot.on('mouseover',()=>{ if (label.hidden) dot.bindTooltip(esc(a.label)).openTooltip(); });
          dot.on('mouseout',()=>dot.unbindTooltip());
          label.onclick = choose;
          btn.onclick = event => {
            map.setView(a.pos,districts?12:10,{animate:false});
            choose(event);
          };
        }
        list.push(btn);
      });
      layoutNames();
      el('list').replaceChildren(...list);
      filterList();
      const totals = [zones.length,covered,zones.length-covered-unknown,unknown];
      const metric = ['Все','В радиусе','Вне радиуса','Без центра'];
      const known = zones.length-unknown;
      const percent = known ? Math.round(100*covered/known) : 0;
      el('percent').textContent = known ? percent+'%' : '—';
      el('summary').style.setProperty('--coverage',percent+'%');
      el('kpi').replaceChildren();
      totals.forEach((n,i)=>{
        if (!n && i===3) return;
        const b = document.createElement('button');
        b.innerHTML = '<b>'+n+'</b>'+metric[i];
        b.setAttribute('aria-pressed',String(filter===i));
        b.onclick = () => {
          filter = i;
          draw();
          el('kpi').children[i].focus({preventScroll:true});
        };
        el('kpi').append(b);
      });
      el('filter').setAttribute('aria-pressed',String(filter===4));
      el('explain').textContent = 'Доля '+(districts?'районов':'городов')+', чей центр входит в радиус доставки.'+(unknown?' Без координат не учитываем.':'');
      el('distance').textContent = 'Выберите пункт назначения в списке или на карте.';
      if (mode==='measure' && from && target) {
        const d = distance(from.pos,target.pos);
        L.polyline([from.pos,target.pos],{color:ink,dashArray:'4 6',weight:2,interactive:false}).addTo(group);
        el('distance').innerHTML = '<b>'+km(d)+'</b>'+(d<=from.radius?'В радиусе этого склада':'За пределами радиуса на '+km(d-from.radius));
      }
      const adjusted = sites.some((site,i)=>site.radius!==dataset.depots[i].radius);
      el('changes').hidden = !adjusted;
      el('hint').hidden = !planning;
      el('hint').textContent = 'Укажите место на карте';
      map.getContainer().classList.toggle('ex-picking',planning);
      el('move').parentElement.hidden = !trial;
      el('move').hidden = planning;
      el('gain').textContent = planning ? (trial ? 'Укажите новое место на карте.' : 'Нажмите на карту, чтобы разместить склад.') : '';
      if (trial && !planning) {
        el('gain').innerHTML = '<small>Сценарий · '+(districts?'районы':'города')+'</small><b>'+ (covered-added.length)+' → '+covered+' в радиусе</b>';
        el('gain').append(added.length ? 'Добавятся ('+added.length+'): '+added.join(', ') : 'Новых территорий нет. Попробуйте другой радиус или место.');
      }
    }
    function clearFilters() {
      filter = 0;
      el('search').value = '';
    }
    function showMode(next) {
      mode = next;
      el('error').hidden = true;
      planning = mode==='plan';
      trial = target = null;
      el('to').selectedIndex = 0;
      el('route').hidden = mode!=='measure';
      el('scenario').hidden = mode!=='plan';
      el('coverage').hidden = mode!=='overview' && mode!=='plan';
      el('filters').hidden = mode!=='overview';
      el('summary').hidden = mode!=='overview';
      el('explain').hidden = mode!=='overview';
      el('export').hidden = mode!=='overview' || dataset===demo;
      el('data').hidden = mode!=='data';
      el('work').hidden = !sites.length;
      el('welcome').hidden = !!sites.length;
      el('legend').hidden = !sites.length;
      el('foot').hidden = !sites.length;
      el('demo-bar').hidden = dataset!==demo;
      el('try').hidden = dataset===demo;
      el('data-btn').hidden = dataset===demo;
      el('msg').hidden = !sites.length || dataset===demo;
      el('new-radius').value = 50;
      el('data-title').textContent = sites.length ? 'Загрузка данных' : 'Ваши данные';
      el('scope').textContent = !upload ? 'Попросите администратора загрузить файл со складами.' :
        admin ? 'Файл Excel или CSV обновит общую карту для всех пользователей.' : 'Загрузите Excel или CSV. Файл виден только вам.';
      for (const name of ['overview','measure','plan']) el(name).setAttribute('aria-pressed',String(mode===name));
      el('data-btn').setAttribute('aria-pressed',String(mode==='data'));
      clearFilters();
      map.closePopup();
      el('scroll').scrollTop = 0;
      draw();
    }
    const demo = parse([
      {Тип:'Склад',Склад:'Ташкент',Широта:41.24,Долгота:69.14,Радиус:95},
      {Тип:'Склад',Склад:'Самарканд',Широта:39.69,Долгота:66.9,Радиус:135},
      ...[['Ташкент','Ташкент',41.29,69.27],['Ташкент','Чирчик',41.46,69.57],
        ['Самарканд','Самарканд',39.64,66.97],['Самарканд','Навои',40.11,65.4]]
        .map(([Склад,Город,Широта,Долгота],i)=>({Склад,Город,Широта,Долгота,Точка:'Пример '+(i+1),Сигареты:15+i,Стики:10+i}))
    ]);
    let original;
    el('demo').onclick = el('try').onclick = () => {
      original = dataset;
      prepare(demo,'Пример');
      fit();
    };
    el('stop').onclick = () => {
      prepare(original, original===blank ? '' : original===snapshot.expansion ? 'Общие данные' : 'Личный файл');
      original = null;
      fit();
    };
    el('help').onclick = () => el('guide').showModal();
    el('data-btn').onclick = () => showMode('data');
    for (const name of ['overview','measure','plan']) el(name).onclick = () => {
      // Пользователь может сравнивать варианты в выбранном районе без скачка масштаба.
      if (mode!==name) showMode(name);
    };
    el('fit').onclick = fit;
    el('restore').onclick = () => { reset(); showMode(mode); fit(); };
    el('kind').onchange = () => {
      clearFilters();
      draw();
      const bounds = areas.filter(a=>a.pos && !!a.district===!!el('kind').selectedIndex).map(a=>a.pos);
      if (bounds.length) map.fitBounds(bounds,{padding:[35,35],maxZoom:11});
    };
    el('search').oninput = filterList;
    function filterList() {
      let count = 0;
      const query = key(el('search').value);
      for (const btn of el('list').children) {
        btn.hidden = !btn.dataset.search.includes(query);
        if (!btn.hidden) count++;
      }
      el('count').textContent = count ? 'Выберите территорию в списке · '+count : 'Ничего не найдено. Измените поиск или фильтр.';
    }
    el('filter').onclick = () => { filter = filter===4 ? 0 : 4; draw(); };
    el('from').onchange = () => {
      el('radius').value = selected().radius;
      if (target===selected()) el('to').selectedIndex = 0;
      el('to').onchange();
      if (!target) map.setView(selected().pos,9);
    };
    el('to').onchange = () => {
      target = [...sites,...areas.filter(a=>a.pos)][el('to').selectedIndex-1];
      draw();
      if (target && selected()) map.fitBounds([selected().pos,target.pos],{padding:[40,40],maxZoom:12});
    };
    el('radius').onchange = () => {
      const input = el('radius');
      if (!input.checkValidity()) { input.value = selected().radius; return; }
      selected().radius = Number(input.value);
      refreshShipments();
      draw();
    };
    el('new-radius').onchange = () => {
      const input = el('new-radius');
      if (!input.checkValidity()) input.value = trial?.radius || 50;
      if (trial) trial.radius = Number(input.value);
      draw();
    };
    el('move').onclick = () => { planning = true; draw(); };
    el('cancel').onclick = () => showMode('overview');
    // При выборе позиции перехватываем щелчок до интерактивных слоёв Leaflet.
    let down;
    map.getContainer().addEventListener('pointerdown', e => { down = [e.clientX,e.clientY]; }, true);
    map.getContainer().addEventListener('click', e => {
      if (!planning || !down || e.target.closest('.leaflet-control, .leaflet-popup')) return;
      if (Math.hypot(e.clientX-down[0],e.clientY-down[1]) > 5) return;
      e.stopPropagation();
      const {lat,lng} = map.mouseEventToLatLng(e);
      trial = {name:'Новый склад',pos:[lat,lng],radius:Number(el('new-radius').value)};
      planning = false;
      draw();
    }, true);
    el('template').onclick = () => download([columns,...example],'Шаблон дистрибуции');
    el('export').onclick = () => download([['Территория','Население','Покрытие','Ближайший склад','Км по прямой','Точек','Стики','Сигареты','Источник населения','Жители 21+ (оценка)','Курильщики 21+ (оценка)','Доля 21+ в городе, %','Доля курящих по стране, % (модель)'],
      ...areas.filter(a=>!!a.district === !!el('kind').selectedIndex).map(a=>[a.label,a.pop,a.status,a.closest,a.km,a.codes.size,a.sticks,a.cig,a.note,a.estimate?.adults,a.estimate?.smokers,a.estimate ? +(100*a.share).toFixed(2) : null,a.estimate ? +(50*(smokeM+smokeF)).toFixed(2) : null])],'Покрытие');
    el('import').onclick = () => el('file').click();
    el('file').onchange = e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      el('error').hidden = true;
      parseSheet(file, async rows => {
        try {
          const data = parse(rows);
          const dialog = el('confirm');
          el('preview').textContent = file.name+' · Складов '+data.depots.length+' · Строк с точками '+fmt(data.points.length);
          el('warning').textContent = admin ? 'Этот файл заменит общие данные карты для всех пользователей.' :
            'Этот файл заменит ваш личный набор. Общие данные останутся без изменений.';
          dialog.returnValue = 'cancel';
          const answer = new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true}));
          dialog.showModal();
          if (await answer!=='save') return;
          el('import').disabled = true;
          if (admin) {
            const latest = await api(shared);
            if (latest._savedAt !== snapshot._savedAt) throw Error('Карта обновилась. Перезагрузите страницу');
            const result = await api(shared,{...snapshot,empty:false,_app:'hm-br',expansion:data});
            snapshot = {...snapshot,expansion:data,_savedAt:result.savedAt};
          } else {
            const {points:recs,...meta} = data;
            const layer = {id:layerId,name:'Дистрибуция',recs,...meta};
            const next = {...own,points:[...own.points.filter(p=>p.id!==layerId),layer]};
            await api(personal,next);
            own = next;
          }
          prepare(data,admin?'Общие данные':'Личный файл');
          fit();
        } catch (err) { el('error').hidden = false; el('error').textContent = 'Файл не загружен. '+err.message; el('error').scrollIntoView({block:'nearest'}); }
        finally { el('import').disabled = false; }
      });
    };
    try {
      snapshot = await api(shared);
      if (!admin) own = await api(personal);
      const layer = own?.points.find(p=>p.id===layerId);
      if (layer) prepare({...layer,points:layer.recs},'Личный файл');
      else if (snapshot.expansion) prepare(snapshot.expansion,'Общие данные');
      else prepare(blank,'Загрузите склады и точки');
    } catch (err) { el('msg').textContent = 'Не удалось открыть данные · '+err.message; }
  };
})();
