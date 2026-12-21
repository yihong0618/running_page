import { useEffect, useRef } from 'react';
import useActivities from '../../hooks/useActivities';
import styles from './style.module.css';

const RunMapButtons = ({
  changeYear,
  thisYear,
}: {
  changeYear: (_year: string) => void;
  thisYear: string;
}) => {
  const { years } = useActivities();
  const barRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    const active = bar?.querySelector('button[aria-pressed="true"]');
    if (!bar || !active) return;
    const { left, right } = active.getBoundingClientRect();
    const bounds = bar.getBoundingClientRect();
    if (left < bounds.left || right > bounds.right) {
      bar.scrollLeft += (left + right - bounds.left - bounds.right) / 2;
    }
  }, [thisYear]);
  const yearsButtons = years.slice();
  yearsButtons.push('Total');

  return (
    <ul ref={barRef} className={styles.buttons}>
      {yearsButtons.map((year) => (
        <li key={`${year}button`} className="inline-block">
          <button
            type="button"
            aria-pressed={year === thisYear}
            className={
              styles.button + ` ${year === thisYear ? styles.selected : ''}`
            }
            onClick={() => {
              changeYear(year);
            }}
          >
            {year}
          </button>
        </li>
      ))}
    </ul>
  );
};

export default RunMapButtons;
