const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, coverage } = require('../expansion');
const depot = {Тип:'Склад',Склад:'A',Широта:41,Долгота:69,'Радиус км':50};
const point = {Точка:'B',Город:'Ташкент',Склад:'a',lat:'41,2',lon:69,Стики:10,Сигареты:20};

test('single file: resolve warehouse, products and unserved district independently of row order', () => {
  const data = parse([point, depot, {Тип:'Район',Город:'Ташкент',Район:'Юг',lat:41,lon:69,Население:123}]);
  assert.deepEqual(data.points[0].pos,[41.2,69]);
  assert.equal(data.points[0].sticks,10);
  assert.equal(data.points[0].cig,20);
  assert.equal(data.areas[0].pop,123);
  assert.equal(data.depots.length,1);
  assert.deepEqual(parse([{...point,'Широта склада':41,'Долгота склада':69,Радиус:50}]).depots[0].pos,[41,69]);
});
test('reject orphan, malformed and inconsistent rows before replacing data', () => {
  assert.throws(()=>parse([point]),/склада/);
  assert.throws(()=>parse([point,depot,{...depot,Радиус:55,'Радиус км':55}]),/разные/);
  assert.throws(()=>parse([depot,{...point,lat:69}]),/широту/);
  assert.throws(()=>parse([depot,{...point,Стики:-5}]),/объёмы/);
});
test('coverage uses every radius, includes the edge and distinguishes the closest depot', () => {
  const a = {pos:10,radius:5}, b = {pos:20,radius:20};
  const measure = (x,y)=>Math.abs(x-y);
  assert.deepEqual(coverage(0,[a,b],measure),{nearest:a,min:10,count:1});
  assert.equal(coverage(5,[a,b],measure).count,2);
  assert.equal(coverage(-1,[a,b],measure).count,0);
});
