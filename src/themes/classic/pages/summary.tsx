import { getActivityDataWithPolylines } from '@core/hooks/useActivities';
import ActivityList from '../components/ActivityList';

const SummaryPage = () => {
  // The summary cards memoize route previews on their first render.
  getActivityDataWithPolylines();
  return <ActivityList />;
};

export default SummaryPage;
