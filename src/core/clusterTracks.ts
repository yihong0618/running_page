import { decodePolylineEndpoints, type PolylineEndpoints } from './polyline';
import { parseDateToSeconds } from './activityIndex';

export interface ClusterableTrack {
  summary_polyline?: string | null;
  start_date_local: string;
  distance: number;
}

export interface TrackClusterResult {
  index: number;
  count: number;
}

interface IndexedTrack {
  originalIndex: number;
  timestamp: number;
  distanceBucket: number;
  endpoints: PolylineEndpoints;
  cellLat: number;
  cellLng: number;
}

const MATCH_THRESHOLD_DEG = 0.005;
// Slightly larger than MATCH_THRESHOLD_DEG so floating-point boundary rounding
// never pushes matching start points more than one grid cell apart.
const GRID_CELL_DEG = 0.00501;

// Pack integer (cellLat, cellLng) into a unique safe number key.
const CELL_STRIDE = 131072;
const CELL_OFFSET = 65536;

function gridCellKey(cellLat: number, cellLng: number): number {
  return (cellLat + CELL_OFFSET) * CELL_STRIDE + (cellLng + CELL_OFFSET);
}

function routesMatch(a: PolylineEndpoints, b: PolylineEndpoints): boolean {
  return (
    Math.abs(a.startLat - b.startLat) < MATCH_THRESHOLD_DEG &&
    Math.abs(a.startLng - b.startLng) < MATCH_THRESHOLD_DEG &&
    Math.abs(a.endLat - b.endLat) < MATCH_THRESHOLD_DEG &&
    Math.abs(a.endLng - b.endLng) < MATCH_THRESHOLD_DEG
  );
}

/**
 * Groups repeated routes using a spatial hash per 2 km distance bucket.
 * Newest tracks become cluster representatives first, absorbing older tracks
 * whose start and end points fall within MATCH_THRESHOLD_DEG.
 */
export function clusterTracks<T extends ClusterableTrack>(
  tracks: readonly T[]
): TrackClusterResult[] {
  if (tracks.length === 0) return [];

  const indexed: IndexedTrack[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (!track.summary_polyline) continue;
    const endpoints = decodePolylineEndpoints(track.summary_polyline);
    if (!endpoints) continue;

    indexed.push({
      originalIndex: i,
      timestamp: parseDateToSeconds(track.start_date_local),
      distanceBucket: Math.round(track.distance / 2000),
      endpoints,
      cellLat: Math.floor(endpoints.startLat / GRID_CELL_DEG),
      cellLng: Math.floor(endpoints.startLng / GRID_CELL_DEG),
    });
  }

  // Sort newest-first so the most recent activity represents each route group
  indexed.sort((a, b) => b.timestamp - a.timestamp);

  // Index tracks by distance bucket -> spatial grid cell
  const buckets = new Map<number, Map<number, number[]>>();
  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i];
    let grid = buckets.get(item.distanceBucket);
    if (!grid) {
      grid = new Map();
      buckets.set(item.distanceBucket, grid);
    }
    const key = gridCellKey(item.cellLat, item.cellLng);
    let cell = grid.get(key);
    if (!cell) {
      cell = [];
      grid.set(key, cell);
    }
    cell.push(i);
  }

  const visited = new Uint8Array(indexed.length);
  const clusters: TrackClusterResult[] = [];

  for (let i = 0; i < indexed.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;

    const rep = indexed[i];
    const grid = buckets.get(rep.distanceBucket);
    let count = 1;

    if (grid) {
      for (let dLat = -1; dLat <= 1; dLat++) {
        for (let dLng = -1; dLng <= 1; dLng++) {
          const neighbors = grid.get(
            gridCellKey(rep.cellLat + dLat, rep.cellLng + dLng)
          );
          if (!neighbors) continue;
          for (const j of neighbors) {
            if (j <= i || visited[j]) continue;
            if (routesMatch(rep.endpoints, indexed[j].endpoints)) {
              visited[j] = 1;
              count++;
            }
          }
        }
      }
    }

    clusters.push({ index: rep.originalIndex, count });
  }

  return clusters;
}
