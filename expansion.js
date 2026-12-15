/* global module */
/* Карта дистрибуции. В файле координаты центров задаются независимо
   от отгрузок, иначе территории без точек исчезали бы из анализа. */
(function () {
  'use strict';
  const key = s => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const num = s => key(s) ? Number(key(s).replace(',', '.')) : NaN;
  const zoneKey = (city, district) => JSON.stringify([key(city), key(district)]);
  const fmt = n => n == null ? '—' : n.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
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
  if (typeof module !== 'undefined') { module.exports = {parse, coverage}; return; }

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

  window.startExpansion = async ({map,centers,stats,hav,id,admin,upload,multiple,request,key:writeKey}) => {
    const distance = (a,b) => hav(...a,...b) / 1000;
    const app = document.getElementById('app');
    app.classList.add('exp-mode');
    const panel = document.createElement('aside');
    panel.id = 'expansion';
    app.prepend(panel);
    panel.innerHTML = `
      <header><div><small>Узбекистан</small><h1>Карта дистрибуции</h1></div>
        ${multiple ? '<button id="ex-maps">Карты</button>' : ''}<button id="ex-exit">Выйти</button></header>
      <div id="ex-scroll">
        <p id="ex-msg" role="status">Загружаем данные…</p>
        <div id="ex-content" hidden>
          <div id="ex-welcome">
            <div class="ex-icon">${uiIcon('pin',26)}</div>
            <h2>Куда можно доставлять со складов?</h2>
            <p>Посмотрите, какие города и районы входят в радиус доставки и где пригодится новый склад.</p>
            <button class="ex-primary" id="ex-demo">${uiIcon('eye',18)} Попробовать на примере</button>
            <small>Два вымышленных склада. Ничего не сохранится.</small>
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
              <p>Выберите две точки. Карта измерит расстояние по прямой, без учёта дорог.</p>
              <label>Откуда<select id="ex-from"></select></label>
              <label>Куда<select id="ex-to"></select></label>
              <p id="ex-distance" role="status"></p>
              <label>Радиус доставки этого склада, км<input id="ex-radius" type="number" min="0.1" max="2000" step="any" required></label>
              <p>Измените радиус, чтобы сравнить варианты покрытия. Файл останется прежним.</p>

            </section>
            <section id="ex-scenario" hidden>
              <h2>Где открыть склад?</h2>
              <p>Укажите радиус и нажмите на карту. Вы увидите, какие территории добавятся к сети.</p>
              <label>Радиус нового склада, км<input id="ex-new-radius" type="number" min="0.1" max="2000" step="any" value="50" required></label>
              <div id="ex-gain" role="status"></div>
              <div class="ex-row"><button id="ex-move">Перенести склад</button><button id="ex-cancel">Убрать склад</button></div>
              <p>Это расчёт для сравнения. При выходе из режима пробный склад исчезнет.</p>
            </section>
            <div id="ex-coverage">
              <div class="ex-row"><select id="ex-kind" aria-label="Вид территории"><option>Города</option><option>Районы</option></select>
                <button id="ex-export">${uiIcon('download')} Отчёт Excel</button></div>
              <p id="ex-explain"></p>
              <div id="ex-kpi" aria-label="Фильтр по покрытию"></div>
              <div id="ex-filters">
                <input type="search" id="ex-search" placeholder="Найти город или район" aria-label="Найти город или район">
                <button id="ex-filter">В радиусе без отгрузок</button>
                <p id="ex-count"></p>
                <div id="ex-list"></div>
              </div>
            </div>
          </div>
          <section id="ex-data">
            <h2 id="ex-data-title">Начать со своих данных</h2>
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
      box.innerHTML = '<button id="ex-fit">Вся карта</button><span id="ex-hint" hidden></span>';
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
    const fit = () => map.fitBounds([[37.18,55.99],[45.59,73.15]],{padding:[15,15]});
    fit();
    L.control.zoom({position:'topright'}).addTo(map);
    const group = L.layerGroup().addTo(map);
    const css = name => getComputedStyle(panel).getPropertyValue('--'+name).trim();
    const green = css('rec-ink'), red = css('danger'), teal = css('acc-d'), ink = css('ink');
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
        add({city:'Ташкент',district:d.ru,geo,pos:[pos.lat,pos.lng],pop:d.pop,note:'Нацкомстат · центр рамки границ'});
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
      areas = [...zones.values()].sort((a,b)=>(b.pop||0)-(a.pop||0));
      el('msg').textContent = source + ' · Точек ' + fmt(codes.size) + ' · Складов ' + data.depots.length;
      el('content').hidden = false;
      el('error').hidden = true;
      el('kind').selectedIndex = 0;
      reset();
      showMode(sites.length ? 'overview' : 'data');
    }
    function draw() {
      group.clearLayers();
      const from = selected(), all = trial ? [...sites,trial] : sites;
      const districts = el('kind').selectedIndex === 1;
      const zones = areas.filter(a=>!!a.district === districts);
      let covered = 0, unknown = 0;
      const added = [];
      for (const [i,site] of sites.entries()) el('to').options[i+1].disabled = site===from;
      const list = [];
      for (const site of all) {
        const color = site === trial ? teal : ink;
        L.circle(site.pos,{radius:site.radius*1000,color,weight:1.5,fillOpacity:0.06,
          dashArray:site===trial?'6 5':null,interactive:false}).addTo(group);
        L.marker(site.pos,{icon:L.divIcon({className:site===trial?'ex-site ex-trial':'ex-site',iconSize:[18,18]}),title:site.name})
          .bindTooltip(esc(site.name)+' · '+km(site.radius))
          .on('click',()=>{
            if (site===trial || mode==='plan') return;
            if (mode!=='measure') showMode('measure');
            el('from').selectedIndex = sites.indexOf(site);
            el('from').onchange();
          }).addTo(group);
      }
      const byId = new Map(sites.map(d=>[key(d.name),d]));
      for (const p of dataset.points) {
        const site = byId.get(p.id);
        const d = distance(site.pos,p.pos);
        L.circleMarker(p.pos,{radius:4,color:d>site.radius?red:ink,weight:1,fillColor:teal,fillOpacity:1})
          .bindPopup('<b>'+esc(p.name)+'</b><br>'+esc(site.name)+' · '+km(d)+(d>site.radius?' · вне радиуса':'')+
            '<br>Стики '+fmt(p.sticks)+' · Сигареты '+fmt(p.cig)).addTo(group);
      }
      zones.forEach(a=>{
        const c = a.pos && coverage(a.pos,all,distance);
        if (!c?.nearest) unknown++;
        if (c?.count) covered++;
        if (trial && c?.count && !coverage(a.pos,sites,distance).count) added.push(a.label);
        const status = !a.pos ? 'Нет центра' : !c.nearest ? 'Нет складов' : c.count ? 'В радиусе' : 'Вне радиуса';
        const color = !c?.nearest ? css('mut') : c.count ? green : red;
        const match = [true,c?.count,c?.nearest && !c.count,!a.pos,c?.count && !a.cig && !a.sticks][filter];
        a.status = status;
        a.closest = c?.nearest?.name;
        a.km = c?.nearest ? c.min : null;
        if (!match) return;
        const detail = '<b>'+esc(a.label)+'</b><br>'+status+' · Население '+fmt(a.pop)+
          '<br>Точек '+a.codes.size+' · Стики '+fmt(a.sticks)+' · Сигареты '+fmt(a.cig)+
          (c?.nearest?'<br>Ближайший склад '+esc(a.closest)+' · '+km(c.min)+'<br>Обслуживают складов '+c.count:'')+
          (a.note?'<br><small>'+esc(a.note)+'</small>':'');
        const choose = () => {
          if (mode!=='measure') return;
          map.closePopup();
          el('to').selectedIndex = 1 + sites.length + areas.filter(x=>x.pos).indexOf(a);
          el('to').onchange();
        };
        if (a.pos) {
          if (a.geo) L.geoJSON(a.geo,{style:{weight:1,color,fillOpacity:0.16}}).bindPopup(detail).addTo(group);
          L.circleMarker(a.pos,{radius:sites.length?7:5,color,weight:2,fillColor:css('card'),fillOpacity:0.9})
            .bindTooltip(esc(a.label)+(sites.length?' · '+status:''),{permanent:!sites.length && !districts && ['Ташкент','Самарканд','Нукус'].includes(a.city),direction:'top'})
            .bindPopup(detail).on('click',choose).addTo(group);
        }
        const btn = document.createElement('button');
        btn.className = 'ex-area';
        btn.dataset.search = key(a.label);
        btn.innerHTML = '<b><i style="background:'+color+'"></i>'+esc(a.label)+'</b><span>'+status+'</span><small>Население '+fmt(a.pop)+' · Точек '+a.codes.size+
          (a.km!=null?' · '+esc(a.closest)+' в '+km(a.km):' · Добавьте координаты центра в файл')+'</small>';
        btn.disabled = !a.pos;
        btn.onclick = () => {
          for (const item of el('list').children) item.classList.toggle('ex-selected',item===btn);
          map.setView(a.pos,districts?12:10);
          L.popup().setLatLng(a.pos).setContent(detail).openOn(map);
        };
        list.push(btn);
      });
      el('list').replaceChildren(...list);
      filterList();
      const totals = [zones.length,covered,zones.length-covered-unknown,unknown];
      const metric = ['Все','В радиусе','Вне радиуса','Без центра'];
      el('kpi').replaceChildren();
      totals.forEach((n,i)=>{
        if (!n && i===3) return;
        const b = document.createElement('button');
        b.innerHTML = '<b>'+n+'</b>'+metric[i];
        b.setAttribute('aria-pressed',String(filter===i));
        b.onclick = () => { filter = i; draw(); };
        el('kpi').append(b);
      });
      el('filter').setAttribute('aria-pressed',String(filter===4));
      el('explain').textContent = (districts ? 'Район' : 'Город')+' в радиусе, если его центр попадает в круг хотя бы одного склада. '+(districts?'В справочнике районы Ташкента. Остальные можно добавить через файл.':'Нажмите на число, чтобы отобрать города.');
      el('distance').textContent = 'Выберите пункт назначения или нажмите на круг города на карте.';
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
      el('move').hidden = !trial || planning;
      el('gain').textContent = planning ? 'Выберите место на карте.' : '';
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
      el('kpi').hidden = mode!=='overview';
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
      el('data-title').textContent = sites.length ? 'Загрузка данных' : 'Начать со своих данных';
      el('scope').textContent = !upload ? 'Попросите администратора загрузить файл со складами.' :
        admin ? 'Файл Excel или CSV обновит общую карту для всех пользователей.' : 'Excel или CSV. Ваш файл будет виден только вам.';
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
      if (mode!==name) {
        showMode(name);
        if (name==='plan' || name==='overview') el('kind').onchange();
      }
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
      for (const btn of el('list').children) {
        btn.hidden = !btn.dataset.search.includes(key(el('search').value));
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
    el('export').onclick = () => download([['Территория','Население','Покрытие','Ближайший склад','Км по прямой','Точек','Стики','Сигареты'],
      ...areas.filter(a=>!!a.district === !!el('kind').selectedIndex).map(a=>[a.label,a.pop,a.status,a.closest,a.km,a.codes.size,a.sticks,a.cig])],'Покрытие');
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
