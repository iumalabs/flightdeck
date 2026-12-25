const UNITS = [["h", 3_600_000], ["min", 60_000], ["s", 1000], ["ms", 1]] as const;

export interface TimeAxis {
  /** Distance between ticks, in percent of the axis. */
  stepPercent: number;
  ticks: { percent: number; label: string }[];
}

// Round steps (1, 2 or 5 times a power of ten) in the largest unit that fits, giving two to six
// ticks. All labels share one unit, so they can be compared at a glance.
export function timeAxis(durationMs: number): TimeAxis {
  if (!(durationMs > 0)) return { stepPercent: 100, ticks: [{ percent: 0, label: "0 ms" }] };
  const [unit, size] = UNITS.find(([, ms]) => durationMs >= ms) ?? UNITS[UNITS.length - 1];
  const length = durationMs / size;
  const rough = length / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * ([1, 2, 5].find((factor) => factor * power >= rough * 0.999) ?? 10);
  const count = Math.floor(length / step + 0.001);
  return {
    stepPercent: (step / length) * 100,
    ticks: Array.from({ length: count + 1 }, (_, i) => ({
      percent: Math.min(100, (i * step / length) * 100),
      label: `${Number((i * step).toPrecision(6))} ${unit}`,
    })),
  };
}
