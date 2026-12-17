import { useEffect } from "react";
import { useStoredState } from "./use-stored-state.ts";

export type ThemeChoice = "system" | "light" | "dark";

// Applies only while the app shell is mounted: the marketing site is designed dark-only.
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useStoredState<ThemeChoice>("flightdeck.theme", "system", {
    persistent: true,
  });

  useEffect(() => {
    const prefersLight = globalThis.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const light = choice === "light" || (choice === "system" && prefersLight.matches);
      document.documentElement.dataset.theme = light ? "light" : "dark";
    };
    apply();
    prefersLight.addEventListener("change", apply);
    return () => {
      prefersLight.removeEventListener("change", apply);
      delete document.documentElement.dataset.theme;
    };
  }, [choice]);

  return [choice, setChoice];
}
