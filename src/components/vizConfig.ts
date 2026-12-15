// Non-component chart helpers, kept out of viz.tsx so React Fast Refresh can
// hot-reload the components there.

export interface TableSpec {
  columns: string[];
  rows: Array<Array<string | number>>;
  /** Column indexes to right-align (numbers). */
  numeric?: number[];
}

export const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function heatmapTable(cells: number[][]): TableSpec {
  return {
    columns: ["Day", ...Array.from({ length: 24 }, (_, h) => String(h))],
    rows: cells.map((row, d) => [DOW[d], ...row]),
    numeric: Array.from({ length: 24 }, (_, i) => i + 1),
  };
}

// Recharts axis/grid defaults, spread onto elements for a recessive hairline look.
export const AXIS_TICK = { fill: "var(--muted)", fontSize: 11 } as const;
export const AXIS_LINE = { stroke: "var(--baseline)" } as const;
export const GRID_STROKE = "var(--gridline)";
