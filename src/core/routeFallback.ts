import { isValidPolyline } from './polyline';

type MappedActivity = {
  start_date_local: string;
  summary_polyline?: string | null;
};

export const hasRoute = (activity: MappedActivity): boolean => {
  return isValidPolyline(activity.summary_polyline);
};

/** Choose a route for display without copying it into the selected activity. */
export function routeForActivity<T extends MappedActivity>(
  selected: T,
  activities: readonly T[]
): T | null {
  if (hasRoute(selected)) return selected;
  let latest: T | null = null;
  let latestLocal = '';
  const selectedLocal = selected.start_date_local;
  for (let i = 0; i < activities.length; i++) {
    const activity = activities[i];
    const local = activity.start_date_local;
    if (local < selectedLocal && local > latestLocal && hasRoute(activity)) {
      latest = activity;
      latestLocal = local;
    }
  }
  return latest;
}
