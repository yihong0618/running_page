import React from 'react';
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

const RoutePreview: React.FC<RoutePreviewProps> = ({
  activities,
  className,
}) => {
  // Filter activities that have polyline data
  const activitiesWithRoutes = activities.filter(
    (activity) => activity.summary_polyline
  );

  if (activitiesWithRoutes.length === 0) {
    return (
      <div className={`${styles.routePreview} ${className || ''}`}>
        <div className={styles.noRoute}>{NO_ROUTE_DATA}</div>
      </div>
    );
  }

  // Get all route coordinates
  const allCoordinates: Array<{
    path: [number, number][];
    color: string;
    indoor: boolean;
  }> = activitiesWithRoutes.map((activity, index) => {
    const path = pathForRun(activity);
    const indoor = isIndoorActivity(activity, path);
    // Use different colors for multiple routes
    const colors = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6'];
    const color = indoor ? INDOOR_COLOR : colors[index % colors.length];
    return { path, color, indoor };
  });

  // Calculate bounding box for all routes
  const allPoints = allCoordinates.flatMap((route) => route.path);
  if (allPoints.length === 0) {
    return (
      <div className={`${styles.routePreview} ${className || ''}`}>
        <div className={styles.noRoute}>{INVALID_ROUTE_DATA}</div>
      </div>
    );
  }

  const lats = allPoints.map((point) => point[1]);
  const lngs = allPoints.map((point) => point[0]);

  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);

  // Add padding to bounds
  const padding = 0.001;
  const bounds = {
    minLat: minLat - padding,
    maxLat: maxLat + padding,
    minLng: minLng - padding,
    maxLng: maxLng + padding,
  };

  const boundsWidth = bounds.maxLng - bounds.minLng;
  const boundsHeight = bounds.maxLat - bounds.minLat;

  // SVG dimensions
  const svgWidth = 250;
  const svgHeight = 150;
  const svgPadding = 10;
  const drawWidth = svgWidth - 2 * svgPadding;
  const drawHeight = svgHeight - 2 * svgPadding;

  // Convert coordinate to SVG coordinate
  const coordToSvg = (lng: number, lat: number): [number, number] => {
    const x = svgPadding + ((lng - bounds.minLng) / boundsWidth) * drawWidth;
    const y = svgPadding + ((bounds.maxLat - lat) / boundsHeight) * drawHeight;
    return [x, y];
  };

  return (
    <div className={`${styles.routePreview} ${className || ''}`}>
      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className={styles.routeSvg}
        role="img"
        aria-label="Route preview"
      >
        {/* Background */}
        <rect
          width={svgWidth}
          height={svgHeight}
          fill="var(--color-activity-card)"
        />

        {/* Routes */}
        {allCoordinates.map((route) => {
          if (route.path.length < 2) return null;
          const routeKey = `${route.color}-${route.indoor}-${route.path.length}-${route.path[0].join(',')}-${route.path[route.path.length - 1].join(',')}`;

          const pathString = route.path
            .map((coord, index) => {
              const [x, y] = coordToSvg(coord[0], coord[1]);
              return `${index === 0 ? 'M' : 'L'} ${x} ${y}`;
            })
            .join(' ');

          return (
            <g key={routeKey}>
              {/* Route line */}
              <path
                d={pathString}
                fill="none"
                stroke={route.color}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={route.indoor ? 0.6 : 0.8}
                strokeDasharray={route.indoor ? '4,3' : undefined}
              />

              {/* Start point */}
              {route.path.length > 0 && (
                <circle
                  cx={coordToSvg(route.path[0][0], route.path[0][1])[0]}
                  cy={coordToSvg(route.path[0][0], route.path[0][1])[1]}
                  r="3"
                  fill="#2ecc71"
                  stroke="white"
                  strokeWidth="1"
                />
              )}

              {/* End point */}
              {route.path.length > 1 && (
                <circle
                  cx={
                    coordToSvg(
                      route.path[route.path.length - 1][0],
                      route.path[route.path.length - 1][1]
                    )[0]
                  }
                  cy={
                    coordToSvg(
                      route.path[route.path.length - 1][0],
                      route.path[route.path.length - 1][1]
                    )[1]
                  }
                  r="3"
                  fill="#e74c3c"
                  stroke="white"
                  strokeWidth="1"
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export default RoutePreview;
