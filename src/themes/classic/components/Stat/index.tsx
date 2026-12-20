import type { KeyboardEvent } from 'react';
import { intComma } from '../../utils/utils';

interface IStatProperties {
  value: string | number;
  description: string;
  className?: string;
  citySize?: number;
  onClick?: () => void;
}

const Stat = ({
  value,
  description,
  className = 'pb-2 w-full',
  citySize,
  onClick,
}: IStatProperties) => {
  const sizeClass = citySize === 3 ? 'text-3xl' : 'text-5xl';

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!onClick) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onClick();
    }
  };

  return (
    <div
      className={`${className} ${
        onClick
          ? 'stat-clickable -mx-2 rounded-lg px-2 transition-colors hover:bg-[var(--color-run-row-hover-background)]'
          : ''
      }`}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? handleKeyDown : undefined}
    >
      <span className={`${sizeClass} font-bold italic`}>
        {intComma(value.toString())}
      </span>
      <span className="text-lg font-semibold italic">{description}</span>
    </div>
  );
};

export default Stat;
