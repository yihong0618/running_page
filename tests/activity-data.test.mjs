import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

// Run with node --test tests/activity-data.test.mjs. Use the project's own
// TS loader and aliases, without a listening server or any external requests.
const vite = await createServer({
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { buildSplitActivities } = await vite.ssrLoadModule(
  '/plugins/viteBuildPlugins.ts'
);
const {
  decodeBinaryMetaBuffer,
  loadActivityPolylines,
  loadActivityData,
  retryActivityPolylines,
} = await vite.ssrLoadModule('/src/core/hooks/useActivities.ts');
const { routeCenter } = await vite.ssrLoadModule('/src/core/polyline.ts');
const { routeForActivity } = await vite.ssrLoadModule(
  '/src/core/routeFallback.ts'
);

const rows = [
  [9200000000, '2026-01-01 00:02:03', '', 1],
  [34, '2024-02-29 23:59:59', '????AA', 65535],
  [7300000000, '2025-12-30 05:06:07', 'AACCEE', 23],
  [7300000001, '2026-01-02 09:00:00', 'QQSSTT', 2],
  [323, '2025-12-29 05:06:07', '????', 0],
].map(([run_id, start_date_local, summary_polyline, streak]) => ({
  run_id,
  start_date_local,
  summary_polyline,
  streak,
  name: '晨跑',
  type: 'Run',
  subtype: 'generic',
  distance: 5000.1,
  moving_time: '1 day, 1:02:03',
  location_country: null,
  average_heartrate: 145.2,
  elevation_gain: -1.2,
  average_speed: 2.325,
}));
const payloads = buildSplitActivities(rows);
const decode = (data) =>
  decodeBinaryMetaBuffer(data['activities-meta.bin'].buffer);

test('metadata round-trips unordered IDs, day boundaries, and streak resets', () => {
  assert.deepEqual(decode(buildSplitActivities([])), []);
  const activities = decode(payloads);
  assert.equal(activities.length, rows.length);
  rows.forEach((row, i) => {
    for (const key of Object.keys(row)) {
      if (key !== 'summary_polyline')
        assert.equal(activities[i][key], row[key], key);
    }
    assert.equal(activities[i].summary_polyline, null);
  });
});

test('latest routes retain city centers, corrected two-point tracks and the previous GPS fallback', () => {
  const recent = JSON.parse(payloads['activities-polylines.json']);
  assert.deepEqual(recent[1], routeCenter(rows[1].summary_polyline));
  assert.equal(recent[4], rows[4].summary_polyline);
  const activities = decode(payloads);
  recent.forEach((item, i) => {
    if (typeof item === 'string') activities[i].summary_polyline = item || null;
  });
  assert.equal(routeForActivity(activities[0], activities), activities[2]);
  assert.deepEqual(JSON.parse(payloads['activities-history.json']), ['????AA']);
});

test('retrying history only reloads that file and hydrates the same activity objects', async (t) => {
  const history = 'activities-history.json';
  const requests = [];
  const previous = globalThis.document;
  globalThis.document = {
    querySelector: () => ({
      href: 'activities-meta.bin',
      dataset: { routes: 'activities-polylines.json', history },
    }),
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  t.mock.method(globalThis, 'fetch', async (name) => {
    if (name === history && !requests.includes(history)) {
      requests.push(name);
      return new globalThis.Response('[]');
    }
    requests.push(name);
    return new globalThis.Response(payloads[name]);
  });
  const initial = await loadActivityData();
  await assert.rejects(loadActivityPolylines(), /history does not match/);
  retryActivityPolylines();
  const full = await loadActivityPolylines();
  assert.equal(full, initial);
  assert.deepEqual(
    full.map((row) => row.summary_polyline),
    rows.map((row) => row.summary_polyline || null)
  );
  assert.deepEqual(requests, [
    'activities-meta.bin',
    'activities-polylines.json',
    history,
    history,
  ]);
});
