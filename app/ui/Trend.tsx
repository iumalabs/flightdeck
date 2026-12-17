import { useState } from "react";
import { plural } from "../lib/format.ts";

export interface TrendPoint {
  date: string; // YYYY-MM-DD, UTC
  count: number;
}

function formatDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

// Daily event counts as bars. Single series, so the title carries its name and there is no legend.
// `detailed` adds the hover readout, the date range and a table for screen readers; without it the
// bars are a sparkline next to a number that already says the same thing.
export function Trend(
  { points, height = 32, detailed = false }: {
    points: TrendPoint[];
    height?: number;
    detailed?: boolean;
  },
) {
  const [hovered, setHovered] = useState<TrendPoint | null>(null);
  const max = Math.max(1, ...points.map((point) => point.count));
  const total = points.reduce((sum, point) => sum + point.count, 0);

  const bars = (
    <div className="fd-trend" style={{ height }} aria-hidden="true">
      {points.map((point) => (
        <div
          key={point.date}
          className="fd-trend-slot"
          onMouseEnter={() => setHovered(point)}
          onMouseLeave={() => setHovered(null)}
          title={detailed ? undefined : `${formatDay(point.date)}: ${plural(point.count, "event")}`}
        >
          <div
            className="fd-trend-bar"
            data-zero={point.count === 0}
            style={{ height: point.count === 0 ? 2 : Math.max(4, (point.count / max) * height) }}
          />
        </div>
      ))}
    </div>
  );

  if (!detailed || points.length === 0) return bars;

  return (
    <div>
      <div className="fd-muted" style={{ marginBottom: 10 }} aria-hidden="true">
        {hovered
          ? `${formatDay(hovered.date)}: ${plural(hovered.count, "event")}`
          : `${plural(total, "event")} in ${points.length} days, peak ${
            plural(max, "event")
          } a day`}
      </div>
      {bars}
      <div
        className="fd-muted"
        style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}
        aria-hidden="true"
      >
        <span>{formatDay(points[0].date)}</span>
        <span>{formatDay(points[points.length - 1].date)}</span>
      </div>
      <table className="fd-sr">
        <caption>Events per day</caption>
        <tbody>
          {points.map((point) => (
            <tr key={point.date}>
              <th scope="row">{formatDay(point.date)}</th>
              <td>{point.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
