import React from 'react';
import {
  formatPace,
  titleForRun,
  formatRunTime,
  Activity,
} from '../../utils/utils';
import { SHOW_ELEVATION_GAIN } from '../../utils/const';
import { M_TO_DIST, M_TO_ELEV } from '../../utils/utils';
import styles from './style.module.css';

interface IRunRowProperties {
  elementIndex: number;
  run: Activity;
  isSelected: boolean;
  onSelect: (_elementIndex: number, _runId: number) => void;
}

const RunRow = React.memo(function RunRow({
  elementIndex,
  run,
  isSelected,
  onSelect,
}: IRunRowProperties) {
  const distance = (run.distance / M_TO_DIST).toFixed(2);
  const paceParts = run.average_speed ? formatPace(run.average_speed) : null;
  const heartRate = run.average_heartrate;
  const runTime = formatRunTime(run.moving_time);
  const handleClick = () => onSelect(elementIndex, run.run_id);

  return (
    <tr
      className={`${styles.runRow} ${isSelected ? styles.selected : ''}`}
      onClick={handleClick}
      tabIndex={0}
      aria-selected={isSelected}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handleClick();
        }
      }}
    >
      <td>{titleForRun(run)}</td>
      <td>{distance}</td>
      {SHOW_ELEVATION_GAIN && (
        <td>{((run.elevation_gain ?? 0) * M_TO_ELEV).toFixed(1)}</td>
      )}
      <td>{paceParts ?? '—'}</td>
      <td>{heartRate ? heartRate.toFixed(0) : '—'}</td>
      <td>{runTime}</td>
      <td className={styles.runDate}>{run.start_date_local}</td>
    </tr>
  );
});

export default RunRow;
