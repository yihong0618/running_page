import { useEffect, useState } from 'react';
import { useActivityPolylines } from '@core/hooks/useActivities';

type MapModule = typeof import('../components/RunMap');

export function useRunMap(scope: 'latest' | 'all') {
  const { ready, error: routeError } = useActivityPolylines(scope);
  const [mapModule, setMapModule] = useState<MapModule | null>(null);
  const [mapError, setMapError] = useState(false);

  // Fetch the engine alongside the routes, after the stats and table commit.
  useEffect(() => {
    import('../components/RunMap').then(setMapModule, () => setMapError(true));
  }, []);

  return { mapModule: ready ? mapModule : null, mapError, routeError };
}
