import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Marker, useMap, type MapRef } from 'react-map-gl/maplibre';
import { LngLatBounds } from 'maplibre-gl';
import { IS_CHINESE } from '../../utils/const';
import { projectTour, type Tour } from './tourLayout';
import styles from './tour.module.css';

function overviewCamera(map: MapRef, stops: Tour['stops']) {
  const bounds = new LngLatBounds();
  for (const stop of stops) bounds.extend(stop.center);
  const compact = map.getContainer().clientWidth < 540;
  return map.cameraForBounds(bounds, {
    padding: compact
      ? { left: 40, right: 60, top: 78, bottom: 86 }
      : { left: 75, right: 90, top: 95, bottom: 106 },
    maxZoom: 10.5,
  });
}

function useTourFrame(
  tour: Tour,
  cities: { city: string; distance: string }[]
) {
  const { current: map } = useMap();
  const [frame, setFrame] = useState<{
    tour: Tour;
    points: ReturnType<typeof projectTour>;
    play: boolean;
  } | null>(null);

  useEffect(() => {
    if (!map) return;
    const { stops, selectedIndex } = tour;
    const view = selectedIndex === null ? null : stops[selectedIndex].view;
    const target = view
      ? {
          center: [view.longitude!, view.latitude!] as [number, number],
          zoom: view.zoom!,
        }
      : overviewCamera(map, stops);
    if (target?.zoom == null) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let play = tour.play && !motion.matches;
    let raf = 0;
    const project = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setFrame({ tour, points: projectTour(map, tour, cities), play });
      });
    };
    const interrupt = () => {
      play = false;
      project();
    };
    const ready = () => {
      map.off('moveend', ready);
      if (view) return;
      // Wait for react-map-gl to apply the controlled camera's final move.
      raf = requestAnimationFrame(() => {
        raf = 0;
        setFrame({ tour, points: projectTour(map, tour, cities), play });
        map.on('move', project);
        map.on('dragstart', interrupt);
        map.on('zoomstart', interrupt);
        map.on('resize', interrupt);
        motion.addEventListener('change', interrupt);
      });
    };

    map.stop();
    map.on('moveend', ready);
    const zoomDiff = Math.abs(map.getZoom() - target.zoom);
    const camera = { ...target, bearing: 0, pitch: 0 };
    const sameCamera =
      target.center &&
      zoomDiff < 0.001 &&
      map.project(target.center).dist(map.project(map.getCenter())) < 1;
    if (motion.matches || sameCamera) map.jumpTo(camera);
    else if (zoomDiff > 2) map.flyTo({ ...camera, duration: 960 });
    else map.easeTo({ ...camera, duration: 580 });
    return () => {
      cancelAnimationFrame(raf);
      map.off('moveend', ready);
      map.off('move', project);
      map.off('dragstart', interrupt);
      map.off('zoomstart', interrupt);
      map.off('resize', interrupt);
      motion.removeEventListener('change', interrupt);
      map.stop();
    };
  }, [map, tour, cities]);
  return frame?.tour === tour ? frame : null;
}

interface Props {
  tour: Tour;
  onSelect: (_index: number) => void;
  onOverview: () => void;
}

// Nested dashes taper the moving highlight along the curve, including
// short hops where a fixed-length tail would cover both numbered stops.
const tailLengths = [0.145, 0.108, 0.076, 0.049, 0.027];

const CityTour = ({ tour, onSelect, onOverview }: Props) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const [arrived, setArrived] = useState(-1);
  const dockRef = useRef<HTMLDivElement>(null);
  const { stops, selectedIndex } = tour;
  const cities = useMemo(
    () =>
      stops.map((stop) => {
        const km =
          stop.runs.reduce((sum, r) => sum + (r.distance || 0), 0) / 1000;
        const distance =
          km >= 100 ? Math.round(km).toLocaleString('en-US') : km.toFixed(1);
        return { city: stop.city, distance, count: stop.runs.length };
      }),
    [stops]
  );
  const frame = useTourFrame(tour, cities);
  const current = frame?.play ? arrived : selectedIndex;
  const selected = selectedIndex === null ? null : stops[selectedIndex];

  const highlight = (i: number) => {
    setArrived(i);
    const strip = dockRef.current;
    const item = strip?.children[i] as HTMLElement | undefined;
    if (
      strip &&
      item &&
      (item.offsetLeft < strip.scrollLeft ||
        item.offsetLeft + item.offsetWidth >
          strip.scrollLeft + strip.clientWidth)
    ) {
      strip.scrollTo({
        left: item.offsetLeft - (strip.clientWidth - item.offsetWidth) / 2,
        behavior: 'smooth',
      });
    }
  };

  const cityProps = (i: number) => {
    const { city, distance, count } = cities[i];
    const date = tour.isTotal
      ? ` · ${IS_CHINESE ? '首次' : 'First visit'} ${stops[i].firstVisit.slice(0, 10)}`
      : '';
    const description = `${i + 1} · ${city} · ${distance} km · ${count}${IS_CHINESE ? '次' : ' runs'}${date}`;
    return {
      'aria-label': description,
      onMouseEnter: () => setHovered(i),
      onMouseLeave: () => setHovered(null),
      onFocus: () => setHovered(i),
      onBlur: () => setHovered(null),
      onClick: () => {
        const strip = dockRef.current;
        const item = strip?.children[i] as HTMLElement | undefined;
        if (strip && item)
          strip.scrollLeft =
            item.offsetLeft - (strip.clientWidth - item.offsetWidth) / 2;
        setHovered(null);
        onSelect(i);
      },
    };
  };

  return (
    <div
      className={styles.tour}
      data-play={!!frame?.play}
      data-dense={stops.length > 10}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {selected && !selected.trackRuns.length && (
        <Marker longitude={selected.center[0]} latitude={selected.center[1]}>
          <span className={styles.cityOnly}>
            <strong>{selected.city}</strong>
            {IS_CHINESE
              ? '无本地轨迹，显示城市位置'
              : 'City location · No local GPS route'}
          </span>
        </Marker>
      )}
      {frame && (
        <>
          <svg
            className={styles.paths}
            width="100%"
            height="100%"
            aria-hidden="true"
          >
            {frame.points.map(
              ({ leg }, i) =>
                leg && (
                  <g
                    key={stops[i].runs[0].run_id}
                    style={
                      {
                        '--start': `${leg.departure}ms`,
                        '--duration': `${leg.duration}ms`,
                      } as CSSProperties
                    }
                  >
                    <path
                      className={styles.track}
                      pathLength="1"
                      d={leg.path}
                    />
                    <path className={styles.line} pathLength="1" d={leg.path} />
                    {frame.play && (
                      <g className={styles.comet}>
                        {tailLengths.map((length) => (
                          <path
                            key={length}
                            className={styles.tail}
                            style={
                              {
                                '--from': length,
                                '--to': length - 1,
                              } as CSSProperties
                            }
                            pathLength="1"
                            d={leg.path}
                          />
                        ))}
                        <path
                          className={styles.head}
                          pathLength="1"
                          d={leg.path}
                        />
                      </g>
                    )}
                  </g>
                )
            )}
          </svg>
          {frame.points.map(({ x, y, arrival, label }, i) => (
            <button
              key={stops[i].runs[0].run_id}
              type="button"
              {...cityProps(i)}
              className={styles.stop}
              style={
                {
                  left: x,
                  top: y,
                  '--arrival': `${arrival}ms`,
                } as CSSProperties
              }
              data-highlight={
                hovered === i || (hovered === null && current === i)
              }
              data-muted={hovered !== null && hovered !== i}
              onAnimationStart={(e) => {
                if (e.target === e.currentTarget) highlight(i);
              }}
            >
              {label?.leader && (
                <span
                  className={styles.leader}
                  style={{
                    width: Math.hypot(label.x, label.y),
                    transform: `rotate(${Math.atan2(label.y, label.x)}rad)`,
                  }}
                />
              )}
              <span className={styles.number}>{i + 1}</span>
              {(label || hovered === i || current === i) && (
                <span
                  className={styles.label}
                  style={
                    label
                      ? {
                          left: `calc(50% + ${label.x}px)`,
                          top: `calc(50% + ${label.y}px)`,
                        }
                      : { top: -16, pointerEvents: 'none' }
                  }
                >
                  {cities[i].city}
                  <span className={styles.distance}>
                    {cities[i].distance} km
                  </span>
                </span>
              )}
            </button>
          ))}
        </>
      )}
      {stops.length > 1 && (
        <div className={styles.dock}>
          {frame?.play && (
            <span
              className={styles.progress}
              style={{
                animationDuration: `${frame.points[frame.points.length - 1].arrival + 680}ms`,
              }}
              onAnimationEnd={() => {
                setArrived(-1);
                if (hovered === null)
                  dockRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
              }}
            />
          )}

          <button
            type="button"
            className={styles.all}
            aria-pressed={selectedIndex === null}
            onClick={() => {
              setHovered(null);
              onOverview();
            }}
          >
            {IS_CHINESE ? '全部' : 'All'} ({cities.length})
          </button>
          <div className={styles.strip} ref={dockRef}>
            {cities.map(({ city, distance }, i) => (
              <button
                type="button"
                key={stops[i].runs[0].run_id}
                {...cityProps(i)}
                aria-pressed={selectedIndex === i}
                data-highlight={hovered === i || current === i}
                className={styles.item}
              >
                <span className={styles.index}>{i + 1}</span>
                <span className={styles.details}>
                  {city} <span className={styles.km}>{distance} km</span>
                  {tour.isTotal && (
                    <time dateTime={stops[i].firstVisit.slice(0, 10)}>
                      {stops[i].firstVisit.slice(0, 10)}
                    </time>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
export default CityTour;
