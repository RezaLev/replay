import { useEffect, useState } from 'react';

/** Value that follows `value` after it stops changing for `ms` (keeps search inputs responsive while filtering lags behind). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
