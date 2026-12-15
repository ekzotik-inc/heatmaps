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
      <header><div><small>Узбекистан · Дистрибуция</small><h1>Экспансия</h1></div>
        ${multiple ? '<button id="ex-maps">Карты</button>' : ''}<button id="ex-exit">Выйти</button></header>
      <div id="ex-scroll">
        <p id="ex-msg" role="status">Загружаем данные…</p>
        <div id="ex-content" hidden>
          <div id="ex-kpi"></div>
          <div class="ex-row"><button id="ex-import" class="ex-primary" ${upload?'':'hidden'}>Загрузить файл</button>
          <input id="ex-file" hidden type="file" accept=".csv,.xlsx"><button id="ex-template">Шаблон</button><button id="ex-export">Отчёт</button></div>
          <details><summary>Как заполнить файл</summary>
            <p>Один лист Excel или CSV. Для каждого склада укажите координаты и радиус в км. В строках точек повторите название склада, укажите город и объёмы за один период. Код точки нужен для учёта повторных поставок.</p>
            <p>Для новых городов и районов добавьте строки с центром и населением, даже если отгрузок нет. Для района укажите также город. Без центра статус будет неизвестен.</p>
          </details>
          <section><h2>Склады и расстояния</h2>
            <select id="ex-from" aria-label="Склад для замера"></select>
            <div class="ex-row"><label>Радиус, км <input id="ex-radius" type="number" min="0.1" max="2000" step="any"></label>
            <button id="ex-reset">Сбросить</button><button id="ex-fit">Вся карта</button></div>
            <select id="ex-to" aria-label="До города, района или склада"></select>
            <p id="ex-distance"></p>
            <button id="ex-plan">Примерить новый склад</button><p id="ex-gain"></p>
          </section>
          <section><h2>Покрытие по центрам</h2>
            <div class="ex-row"><select id="ex-kind" aria-label="Вид территории"><option>Города</option><option>Районы</option></select>
            <select id="ex-filter" aria-label="Покрытие"><option>Все</option><option>В радиусе</option><option>Вне радиуса</option><option>Без отгрузок в радиусе</option><option>Нет центра</option></select></div>
            <p>Зелёный — в радиусе, красный — вне. Квадраты — склады, бирюзовые точки — отгрузки. Все расстояния по прямой.</p>
            <div id="ex-list"></div>
          </section>
        </div>
      </div>`;
    const el = name => document.getElementById('ex-'+name);
    el('exit').onclick = () => document.getElementById('logout-btn').click();
    if (multiple) el('maps').onclick = () => { sessionStorage.removeItem('hm_map'); location.reload(); };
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
    let dataset, own, snapshot, sites, target, planning, trial, areas;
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
      el('to').innerHTML = option('Измерить расстояние до…') + sites.map(d=>option('Склад · '+d.name)).join('') +
        areas.filter(a=>a.pos).map(a=>option(a.label)).join('');
      draw();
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
      reset();
    }
    function draw() {
      group.clearLayers();
      const from = selected(), all = trial ? [...sites,trial] : sites;
      const districts = el('kind').selectedIndex === 1;
      const zones = areas.filter(a=>!!a.district === districts);
      let covered = 0, gain = 0, unknown = 0;
      const list = [];
      for (const site of all) {
        const color = site === trial ? teal : ink;
        L.circle(site.pos,{radius:site.radius*1000,color,weight:1.5,fillOpacity:0.06,
          dashArray:site===trial?'6 5':null,interactive:false}).addTo(group);
        L.marker(site.pos,{icon:L.divIcon({className:'ex-site',iconSize:[16,16]}),title:site.name})
          .bindTooltip(esc(site.name)+' · '+km(site.radius)).addTo(group);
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
        if (trial && c?.count && !coverage(a.pos,sites,distance).count) gain++;
        const status = !a.pos ? 'Нет центра' : !c.nearest ? 'Нет складов' : c.count ? 'В радиусе' : 'Вне радиуса';
        const color = !c?.nearest ? css('mut') : c.count ? green : red;
        const match = [true,c?.count,c?.nearest && !c.count,c?.count && !a.cig && !a.sticks,!a.pos][el('filter').selectedIndex];
        a.status = status;
        a.closest = c?.nearest?.name;
        a.km = c?.nearest ? c.min : null;
        if (!match) return;
        const detail = '<b>'+esc(a.label)+'</b><br>'+status+' · Население '+fmt(a.pop)+
          '<br>Точек '+a.codes.size+' · Стики '+fmt(a.sticks)+' · Сигареты '+fmt(a.cig)+
          (c?.nearest?'<br>Ближайший склад '+esc(a.closest)+' · '+km(c.min)+'<br>Обслуживают складов '+c.count:'')+
          (a.note?'<br><small>'+esc(a.note)+'</small>':'');
        if (a.pos) {
          if (a.geo) L.geoJSON(a.geo,{style:{weight:1,color,fillOpacity:0.16}}).bindPopup(detail).addTo(group);
          L.circleMarker(a.pos,{radius:7,color,weight:2,fillColor:css('card'),fillOpacity:0.9})
            .bindTooltip(esc(a.label)+' · '+status).bindPopup(detail).addTo(group);
        }
        const btn = document.createElement('button');
        btn.className = 'ex-area';
        btn.innerHTML = '<b><i style="background:'+color+'"></i>'+esc(a.label)+'</b><span>'+status+'</span><small>Жителей '+fmt(a.pop)+' · Точек '+a.codes.size+
          (a.km!=null?' · '+esc(a.closest)+' '+km(a.km):'')+'</small>';
        btn.disabled = !a.pos;
        btn.onclick = () => {
          target = a;
          el('to').selectedIndex = 1 + sites.length + areas.filter(x=>x.pos).indexOf(a);
          draw();
          map.setView(a.pos,districts?12:10);
          L.popup().setLatLng(a.pos).setContent(detail).openOn(map);
        };
        list.push(btn);
      });
      el('list').replaceChildren(...(list.length ? list : ['Нет территорий по фильтру']));
      el('kpi').innerHTML = ['В радиусе','Вне радиуса','Нет данных'].map((t,i)=>
        '<div><b>'+[covered,zones.length-covered-unknown,unknown][i]+'</b>'+t+'</div>').join('');
      el('distance').textContent = '';
      if (from && target) {
        const d = distance(from.pos,target.pos);
        L.polyline([from.pos,target.pos],{color:ink,dashArray:'4 6',weight:2}).addTo(group);
        el('distance').textContent = km(d)+' по прямой · '+(d<=from.radius?'в радиусе':'за пределами на '+km(d-from.radius));
      }
      el('gain').textContent = planning ? 'Нажмите на карту, чтобы поставить склад.' :
        trial ? 'Сценарий · дополнительно в радиусе: '+gain+' из '+zones.length+'. Измените радиус или нажмите на карту для переноса.' : 'Изменения радиуса действуют до сброса.';
      el('plan').textContent = planning || trial ? 'Убрать сценарий' : 'Примерить новый склад';
    }
    el('fit').onclick = fit;
    el('reset').onclick = reset;
    el('kind').onchange = el('filter').onchange = draw;
    el('from').onchange = () => { trial = null; planning = false; el('radius').value = selected().radius; draw(); };
    el('to').onchange = () => {
      target = [...sites,...areas.filter(a=>a.pos)][el('to').selectedIndex-1];
      draw();
      if (target && selected()) map.fitBounds([selected().pos,target.pos],{padding:[40,40],maxZoom:12});
    };
    el('radius').onchange = () => {
      const input = el('radius'), site = trial || selected();
      if (!input.value || !input.checkValidity()) { input.value = site?.radius || 50; return; }
      if (site && !planning) site.radius = Number(input.value);
      draw();
    };
    el('plan').onclick = () => {
      planning = !planning && !trial;
      trial = null;
      if (!planning) el('radius').value = selected()?.radius || 50;
      draw();
    };
    // При выборе позиции перехватываем щелчок до интерактивных слоёв Leaflet.
    let down;
    map.getContainer().addEventListener('pointerdown', e => { down = [e.clientX,e.clientY]; }, true);
    map.getContainer().addEventListener('click', e => {
      if ((!planning && !trial) || !down || e.target.closest('.leaflet-control, .leaflet-popup')) return;
      if (Math.hypot(e.clientX-down[0],e.clientY-down[1]) > 5) return;
      e.stopPropagation();
      const {lat,lng} = map.mouseEventToLatLng(e);
      trial = {name:'Новый склад',pos:[lat,lng],radius:Number(el('radius').value)};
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
      parseSheet(file, async rows => {
        try {
          const data = parse(rows);
          const scope = admin ? 'общие данные этой карты для всех' : 'ваши личные данные этой карты';
          if (!window.confirm('Заменить '+scope+'? Складов: '+data.depots.length+', строк точек: '+data.points.length+'.')) return;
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
        } catch (err) { el('msg').textContent = 'Ошибка загрузки · '+err.message; }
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
