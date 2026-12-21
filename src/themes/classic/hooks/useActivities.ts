import { useMemo } from 'react';
import type { Activity } from '../utils/utils';
import { locationForRun, titleForRun } from '../utils/utils';
import { getActivityDataWithPolylines } from '@core/hooks/useActivities';
import { COUNTRY_STANDARDIZATION } from '../static/city';

interface ProcessedActivities {
  activities: Activity[];
  years: string[];
  countries: string[];
  provinces: string[];
  cities: Record<string, number>;
  runPeriod: Record<string, number>;
  thisYear: string;
}

const countryStdCache = new Map<string, string>();
const standardizeCountryName = (country: string): string => {
  const cached = countryStdCache.get(country);
  if (cached !== undefined) return cached;
  let result = country;
  for (let i = 0; i < COUNTRY_STANDARDIZATION.length; i++) {
    const [pattern, standardName] = COUNTRY_STANDARDIZATION[i];
    if (country.includes(pattern)) {
      result = standardName;
      break;
    }
  }
  countryStdCache.set(country, result);
  return result;
};

const processActivities = (activityData: Activity[]): ProcessedActivities => {
  const cities: Record<string, number> = {};
  const runPeriod: Record<string, number> = {};
  const provinces = new Set<string>();
  const countries = new Set<string>();
  const years = new Set<string>();

  for (let i = 0; i < activityData.length; i++) {
    const run = activityData[i];
    const location = locationForRun(run);

    const periodName = titleForRun(run);
    if (periodName) {
      runPeriod[periodName] = (runPeriod[periodName] || 0) + 1;
    }

    const { city, province, country } = location;
    // drop only one char city
    if (city.length > 1) {
      cities[city] = (cities[city] || 0) + run.distance;
    }
    if (province) provinces.add(province);
    if (country) countries.add(standardizeCountryName(country));
    years.add(run.start_date_local.slice(0, 4));
  }

  const yearsArray = [...years].sort().reverse();
  const thisYear = yearsArray[0] || '';

  return {
    activities: activityData,
    years: yearsArray,
    countries: [...countries],
    provinces: [...provinces],
    cities,
    runPeriod,
    thisYear,
  };
};

let processedActivitiesCache: {
  activityData: Activity[];
  processedActivities: ProcessedActivities;
} | null = null;

const getProcessedActivities = (activityData: Activity[]) => {
  if (processedActivitiesCache?.activityData === activityData) {
    return processedActivitiesCache.processedActivities;
  }

  const processedActivities = processActivities(activityData);
  processedActivitiesCache = { activityData, processedActivities };
  return processedActivities;
};

const useActivities = () => {
  // Share the unified split-loaded & hydrated Activity[] cache with Dashboard
  const activityData = getActivityDataWithPolylines() as unknown as Activity[];
  return useMemo(() => getProcessedActivities(activityData), [activityData]);
};

export default useActivities;
