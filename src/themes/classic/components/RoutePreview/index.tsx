import React, { useMemo } from 'react';
import { isIndoorActivity, pathForRun } from '../../utils/geoUtils';
import type { Activity } from '../../utils/utils';
import {
  NO_ROUTE_DATA,
  INVALID_ROUTE_DATA,
  INDOOR_COLOR,
} from '../../utils/const';
import styles from './style.module.css';

interface RoutePreviewProps {
  activities: Activity[];
  className?: string;
}

const ROUTE_COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6'];
const SVG_WIDTH = 250;
const SVG_HEIGHT = 150;
const SVG_PADDING = 10;
const DRAW_WIDTH = SVG_WIDTH - 2 * SVG_PADDING;
const DRAW_HEIGHT = SVG_HEIGHT - 2 * SVG_PADDING;

const RoutePreview: React.FC<RoutePreviewProps> = React.memo(
  function RoutePreview({ activities, className }) {
    const computed = useMemo(() => {
      const withRoutes: Activity[] = [];
      for (let i = 0; i < activities.length; i++) {
        if (activities[i].summary_polyline) withRoutes.push(activities[i]);
      }
      if (withRoutes.length === 0) return { state: 'none' as const };

      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;
      let totalPts = 0;

      const routes = withRoutes.map((activity, index) => {
        const path = pathForRun(activity);
        const indoor = isIndoorActivity(activity, path);
        const color = indoor
          ? INDOOR_COLOR
          : ROUTE_COLORS[index % ROUTE_COLORS.length];
        for (let j = 0; j < path.length; j++) {
          const lng = path[j][0];
          const lat = path[j][1];
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
          totalPts++;
        }
        return { path, color, indoor };
      });

      if (totalPts === 0) return { state: 'invalid' as const };

      const pad = 0.001;
      const bMinLng = minLng - pad;
      const bMaxLat = maxLat + pad;
      const invW = DRAW_WIDTH / (maxLng - minLng + 2 * pad);
      const invH = DRAW_HEIGHT / (maxLat - minLat + 2 * pad);

      const rendered = routes
        .filter((r) => r.path.length >= 2)
        .map((route, idx) => {
          const p = route.path;
          const parts = new Array<string>(p.length);
          let startX = 0;
          let startY = 0;
          let endX = 0;
          let endY = 0;
          for (let j = 0; j < p.length; j++) {
            const x = SVG_PADDING + (p[j][0] - bMinLng) * invW;
            const y = SVG_PADDING + (bMaxLat - p[j][1]) * invH;
            if (j === 0) {
              startX = x;
              startY = y;
              parts[j] = `M ${x.toFixed(1)} ${y.toFixed(1)}`;
            } else {
              if (j === p.length - 1) {
                endX = x;
                endY = y;
              }
              parts[j] = `L ${x.toFixed(1)} ${y.toFixed(1)}`;
            }
          }
          return {
            key: `${idx}-${route.color}-${p.length}`,
            d: parts.join(' '),
            color: route.color,
            indoor: route.indoor,
            startX,
            startY,
            endX,
            endY,
          };
        });

      return { state: 'ok' as const, rendered };
    }, [activities]);

    if (computed.state === 'none') {
      return (
        <div className={`${styles.routePreview} ${className || ''}`}>
          <div className={styles.noRoute}>{NO_ROUTE_DATA}</div>
        </div>
      );
    }

    if (computed.state === 'invalid') {
      return (
        <div className={`${styles.routePreview} ${className || ''}`}>
          <div className={styles.noRoute}>{INVALID_ROUTE_DATA}</div>
        </div>
      );
    }

    return (
      <div className={`${styles.routePreview} ${className || ''}`}>
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className={styles.routeSvg}
          role="img"
          aria-label="Route preview"
        >
          <rect
            width={SVG_WIDTH}
            height={SVG_HEIGHT}
            fill="var(--color-activity-card)"
          />
          {computed.rendered.map((route) => (
            <g key={route.key}>
              <path
                d={route.d}
                fill="none"
                stroke={route.color}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={route.indoor ? 0.6 : 0.8}
                strokeDasharray={route.indoor ? '4,3' : undefined}
              />
              <circle
                cx={route.startX}
                cy={route.startY}
                r="3"
                fill="#2ecc71"
                stroke="white"
                strokeWidth="1"
              />
              <circle
                cx={route.endX}
                cy={route.endY}
                r="3"
                fill="#e74c3c"
                stroke="white"
                strokeWidth="1"
              />
            </g>
          ))}
        </svg>
      </div>
    );
  }
);

export default RoutePreview;
