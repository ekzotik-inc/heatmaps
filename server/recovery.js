'use strict';

// Only add missing items. Keep current layers, edits, visibility and filters,
// even when the source snapshot predates a rename or a redraw.
const list = a => Array.isArray(a) ? a : [];
const nameKey = s => String(s || '').trim().toLowerCase();
const sameName = (a, b) => nameKey(a.name) && nameKey(a.name) === nameKey(b.name);

function planRecovery(current, source) {
  const items = [], additions = new Map();
  function offer(type, id, layer, count, apply, extra = {}) {
    const key = type + ':' + id;
    if (!id || additions.has(key)) return;
    items.push({ key, type, name: layer.name || id, count, ...extra });
    additions.set(key, apply);
  }
  const bounds = list(current.boundLayers);
  for (const old of list(source.boundLayers)) {
    if (!old?.id || old.own) continue;
    const live = bounds.find(l => l.id === old.id);
    if (!live && bounds.some(l => sameName(l, old))) continue;
    const existing = list(live?.zones);
    const zones = list(old.zones).filter(z => z?.id && list(z.mp).length &&
      !existing.some(now => now.id === z.id || sameName(now, z)));
    if (!zones.length) continue;
    offer('bounds', old.id, live || old, zones.length, next => {
      if (live) {
        next.boundLayers = next.boundLayers.map(l => l.id !== live.id ? l :
          { ...l, zones: existing.concat(zones) });
      } else {
        next.boundLayers.push({ ...old, zones, visible: true });
      }
    }, { zones: zones.map(z => z.name || z.id), hidden: live?.visible === false });
  }
  for (const id of list(source.heatKeys)) {
    const layer = source.layers?.[id];
    if (typeof id !== 'string' || !id.startsWith('custom_') || !layer || layer.own || layer.shared ||
        !Array.isArray(layer.recs) || Object.hasOwn(current.layers || {}, id) ||
        list(current.heatKeys).some(k => k === id || sameName(current.layers?.[k] || {}, layer))) continue;
    offer('heat', id, layer, layer.recs.length, next => {
      next.heatKeys.push(id);
      next.layers[id] = layer;
    });
  }
  for (const layer of list(source.customPtLayers)) {
    if (!layer?.id || layer.own || layer.shared || !Array.isArray(layer.recs) ||
        list(current.customPtLayers).some(l => l.id === layer.id || sameName(l, layer))) continue;
    offer('points', layer.id, layer, layer.recs.length, next => next.customPtLayers.push(layer));
  }
  return {
    items,
    apply(keys) {
      if (!Array.isArray(keys) || !keys.length || !keys.every(k => additions.has(k))) return null;
      const next = { ...current, boundLayers: list(current.boundLayers).slice(),
        layers: { ...current.layers }, heatKeys: list(current.heatKeys).slice(),
        customPtLayers: list(current.customPtLayers).slice() };
      for (const k of new Set(keys)) additions.get(k)(next);
      return next;
    },
  };
}

module.exports = { planRecovery };
