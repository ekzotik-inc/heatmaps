// Иллюстрация входа. Вымышленные кварталы и точки, без запросов к API.
(() => {
  const panel = document.getElementById('login-atlas');
  const canvas = document.getElementById('atlas-drawing');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const buttons = [...panel.querySelectorAll('button')];
  const captions = [
    ['География продаж', 'Чем ярче участок на карте, тем выше объём продаж.'],
    ['Торговые точки', 'Каждая отметка на карте показывает одну торговую точку.'],
    ['Зоны покрытия', 'Круги показывают радиус доставки от каждого склада.'],
  ];
  const css = getComputedStyle(panel);
  const color = name => css.getPropertyValue('--'+name).trim();
  const ink = color('ink'), sea = color('acc-d'), cyan = color('acc'), ice = color('acc-l');
  const green = color('rec'), amber = color('warn');
  const hubs = [[360,468,205],[708,564,235],[816,324,140]];
  const centers = [...hubs,[128,672,114],[1090,497,160],[535,243,90],[852,814,145],[142,300,72]];
  let seed = 1428;
  function random() {
    seed = seed * 16807 % 2147483647;
    return seed/2147483647;
  }
  function line(path,stroke,width,opacity) {
    ctx.strokeStyle = stroke;
    ctx.globalAlpha = opacity;
    ctx.lineWidth = width;
    ctx.stroke(path);
  }
  function circle(x,y,r) {
    const p = new Path2D();
    p.arc(x,y,r,0,2*Math.PI);
    return p;
  }
  function glow(x,y,r,c,alpha) {
    const fill = ctx.createRadialGradient(x,y,0,x,y,r);
    fill.addColorStop(0,c);
    fill.addColorStop(1,'transparent');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    ctx.fillRect(x-r,y-r,2*r,2*r);
  }
  // Кэшируем сетку улиц, меняется только слой поверх неё.
  function streets() {
    ctx.fillStyle = ink;
    ctx.fillRect(0,0,1200,1200);
    glow(630,425,710,sea,.52);
    for(let j=-1;j<5;j++) for(let i=-1;i<5;i++) {
      ctx.save();
      ctx.translate(295*i+85,260*j+60);
      ctx.rotate(-.44);
      ctx.beginPath();
      ctx.rect(-180,-170,356,333);
      ctx.clip();
      ctx.rotate((random()-.5)*1.3);
      for(let x=-250;x<250;x+=20+random()*16) {
        const p = new Path2D();
        p.moveTo(x,-255);
        p.lineTo(x,255);
        for(let y=-255;y<255;y+=11+random()*25) {
          p.moveTo(x,y);
          p.lineTo(x+31,y);
        }
        line(p,ice,1,.13);
      }
      ctx.restore();
    }
    const routes = [
      'M-20 76L252 319L360 468L505 578L708 564L883 517L1250 588',
      'M120 990L279 696L360 468L436 263L535 243L680 184L840 -20',
      'M40 -10L180 290L270 355L446 361L698 311L816 324L1230 143',
      'M504 -10L535 243L555 366L606 498L708 564L852 814L865 1150',
      'M-5 587L125 568L242 508L360 468L495 464L606 498L770 434L1080 108',
      'M-15 930L128 672L340 631L500 747L717 704L840 694L1190 818',
      'M-5 261Q280 215 477 115T1240 165',
      'M920 0L816 324L898 398L1090 497L1220 780',
      'M338 1110L505 578L555 366L816 324L1070 285L1230 404',
      'M-10 739L128 672L360 468L478 409L698 311L990 20',
      'M650 1250L708 564L770 434L816 324L944 538L1112 725',
      'M1230 400L970 462L708 564L562 670L549 899L630 1020',
    ];
    const roads = routes.map(d=>new Path2D(d));
    for(const r of [146,244,405]) {
      const p = new Path2D();
      p.ellipse(610,455,r*1.22,r*.81,-.32,0,2*Math.PI);
      roads.push(p);
    }
    for(const p of roads) {
      line(p,ink,7,.72);
      line(p,ice,2,.34);
    }
    const river = new Path2D('M-50 395C130 562 126 390 275 551S409 804 617 673S882 800 1004 525S1074 192 1230 265');
    line(river,cyan,41,.3);
    line(river,ink,37,1);
    line(river,sea,30,.45);
    for (const p of roads.slice(0,6)) line(p,ice,2,.28);
    return ctx.getImageData(0,0,1200,1200);
  }
  let base;
  function render(mode) {
    if (!base) base = streets();
    ctx.putImageData(base,0,0);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    seed = 257;
    for(const [x,y,r] of centers) {
      if (mode===0) {
        glow(x,y,r*1.28,cyan,.45);
        glow(x,y,r*.77,green,.57);
        glow(x,y,r*.42,amber,.85);
        glow(x,y,r*.23,amber,.86);
      }
      for(let n=0;n<62;n++) {
        const angle = random()*2*Math.PI, dist = r*Math.pow(random(),.75);
        const a = x+Math.cos(angle)*dist, b = y+Math.sin(angle)*dist*.76;
        if (mode===0 && n%4===0) glow(a,b,r*.34,cyan,.105);
        ctx.fillStyle = n%5 ? cyan : ice;
        ctx.globalAlpha = mode===1 ? .98 : .52;
        ctx.fill(circle(a,b,mode===1 ? 3.5 : 1.65));
      }
    }
    for(const [x,y,r] of hubs) {
      if(mode===2) {
        ctx.fillStyle = sea;
        ctx.globalAlpha = .33;
        ctx.fill(circle(x,y,r));
        line(circle(x,y,r),cyan,2.5,.95);
      }
      line(circle(x,y,28),ice,1.5,.55);
    }
    ctx.restore();
    panel.dataset.layer = mode;
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===mode)));
    document.getElementById('atlas-title').textContent = captions[mode][0];
    document.getElementById('atlas-copy').textContent = captions[mode][1];
  }
  buttons.forEach((button,i)=>button.onclick = () => render(i));
  panel.hidden = false;
  render(0);
})();
