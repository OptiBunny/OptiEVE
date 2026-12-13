'use client';
import { useLayoutEffect, useRef } from 'react';

// The page controls follow up to 100 rows. After an explicit page turn,
// return to the new rows even when the activated button becomes disabled.
export default function useTablePagination<T>(rows: readonly T[], offset: number, selectOffset: (next: number) => void | false) {
  const table = useRef<HTMLDivElement>(null);
  const requested = useRef<number | null>(null);
  useLayoutEffect(() => {
    const target = requested.current;
    requested.current = null;
    if (target !== offset || !table.current) return;
    table.current.scrollLeft = 0;
    table.current.focus({ preventScroll: true });
    table.current.scrollIntoView({ block: 'start', inline: 'nearest' });
  });

  function move(target: number) {
    if (target < 0 || target >= rows.length) return;
    // An ignored stale click must leave a pending valid request intact.
    if (selectOffset(target) !== false) requested.current = target;
  }

  return {
    table,
    shown: rows.slice(offset, offset + 100),
    previous: { type: 'button' as const, disabled: offset === 0, onClick: () => move(offset - 100) },
    next: { type: 'button' as const, disabled: offset + 100 >= rows.length, onClick: () => move(offset + 100) },
  };
}
