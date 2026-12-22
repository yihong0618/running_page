import assert from 'node:assert/strict';
import { test } from 'node:test';
import polyline from '@mapbox/polyline';
import { createServer } from 'vite';

// Classic reads the viewport width on module load.
globalThis.window = { innerWidth: 393 };
const server = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
});
try {
  const { groupRunsByCityAnchor } = await server.ssrLoadModule(
    '/src/themes/classic/utils/geoUtils.ts'
  );
  const run = (id, year, longitude, subtype = 'outdoor') => ({
    run_id: id,
    type: 'Run',
    subtype,
    start_date_local: year + '-01-01 00:00:00',
    location_country: '上海市, 中国',
    distance: 5000,
    summary_polyline:
      longitude === null
        ? null
        : polyline.encode([
            [31.21, longitude - 0.005],
            [31.23, longitude + 0.005],
          ]),
  });
  const old = [
    run(1, '2024', 121.31),
    run(2, '2024', 121.33),
    run(3, '2024', 121.35),
  ];
  const recent = [run(4, '2025', 121.55), run(5, '2025', 121.57)];
  const missing = run(6, '2026', null);
  const distant = run(7, '2025', 120);
  const indoor = run(8, '2025', 121.34, 'indoor');
  const all = [...old, ...recent, missing, distant, indoor];
  const close = (actual, expected) =>
    assert.ok(
      Math.abs(actual - expected) < 1e-8,
      `expected ${expected}, got ${actual}`
    );
  await test('selected years use their own median GPS center', () => {
    const [earlier] = groupRunsByCityAnchor(old, all);
    const [later] = groupRunsByCityAnchor(recent, all);
    close(earlier.center[0], 121.33);
    close(later.center[0], 121.56);
    assert.equal(earlier.city, later.city);
    assert.equal(later.trackRuns.length, 2);
    assert.equal(later.runs.length, 2);
  });
  await test('Total uses all eligible years; missing GPS uses the historical anchor', () => {
    const [total] = groupRunsByCityAnchor(all, all);
    const [absent] = groupRunsByCityAnchor([missing], all);
    close(total.center[0], 121.35);
    close(absent.center[0], 121.35);
    assert.equal(absent.trackRuns.length, 0);
    assert.equal(absent.runs.length, 1);
  });
  await test('a distant rejected track and indoor route cannot move the selected anchor', () => {
    const [group] = groupRunsByCityAnchor([...recent, distant, indoor], all);
    close(group.center[0], 121.56);
    assert.equal(group.runs.length, 4);
    assert.ok(!group.trackRuns.includes(distant));
  });
} finally {
  await server.close();
}
