import { type RefObject, useEffect, useRef } from "react";

/** Hosts may pass a new function on every render. It must not restart effects. */
export const useLatest = <T>(value: T): RefObject<T> => {
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  });
  return latest;
};
