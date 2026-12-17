import { useState } from "react";

// State that survives leaving a screen and coming back (filters, theme). Storage can be unavailable
// (private browsing), in which case it behaves like plain useState.
export function useStoredState<T extends string>(
  key: string,
  initial: T,
  { persistent = false } = {},
): [T, (value: T) => void] {
  const storage = () => persistent ? localStorage : sessionStorage;
  const [value, setValue] = useState<T>(() => {
    try {
      return (storage().getItem(key) as T | null) ?? initial;
    } catch {
      return initial;
    }
  });
  const update = (next: T) => {
    setValue(next);
    try {
      storage().setItem(key, next);
    } catch {
      // In-memory state still applies for this page.
    }
  };
  return [value, update];
}
