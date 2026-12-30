import type { GraphRow } from "../api";

export const LANE_W = 14;
export const GRAPH_ROW_H = 44;
const PAD = 6;
const R = 4.2;

export const LANE_COLORS = [
  "#6aa8ff",
  "#f2994a",
  "#7bd88f",
  "#e46e8a",
  "#b18cff",
  "#4dd0e1",
  "#f2c94c",
  "#ff8a65",
  "#9fa8da",
  "#80cbc4",
];

export function laneColor(lane: number): string {
  return LANE_COLORS[((lane % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length];
}

interface GraphCellProps {
  row: GraphRow;
  maxLane: number;
  selected?: boolean;
}

export function graphCellWidth(maxLane: number): number {
  return PAD * 2 + Math.max(1, maxLane) * LANE_W;
}

export function GraphCell({ row, maxLane, selected }: GraphCellProps) {
  const w = graphCellWidth(maxLane);
  const x = (lane: number) => PAD + lane * LANE_W + LANE_W / 2;
  const midY = GRAPH_ROW_H / 2;

  const before = Array.from(new Set(row.before));
  const parents = row.parentLanes;
  const hasIncoming = before.includes(row.lane);

  return (
    <svg className="graph-svg" width={w} height={GRAPH_ROW_H} viewBox={`0 0 ${w} ${GRAPH_ROW_H}`} aria-hidden="true">
      {/* pass-through lanes */}
      {before.map((lane) => {
        if (lane === row.lane) {
          return (
            <line
              key={`t-${lane}`}
              x1={x(lane)}
              y1={0}
              x2={x(lane)}
              y2={midY}
              stroke={laneColor(lane)}
              strokeWidth={2}
              opacity={0.95}
            />
          );
        }
        return (
          <line
            key={`p-${lane}`}
            x1={x(lane)}
            y1={0}
            x2={x(lane)}
            y2={GRAPH_ROW_H}
            stroke={laneColor(lane)}
            strokeWidth={2}
            opacity={0.95}
          />
        );
      })}
      {/* edges from this commit to its parents */}
      {parents.map((target, i) => {
        const x0 = x(row.lane);
        const x1 = x(target);
        if (target === row.lane) {
          return (
            <line
              key={`e-${i}`}
              x1={x0}
              y1={midY}
              x2={x0}
              y2={GRAPH_ROW_H}
              stroke={laneColor(target)}
              strokeWidth={2}
            />
          );
        }
        const c1y = midY + GRAPH_ROW_H * 0.28;
        const c2y = GRAPH_ROW_H - GRAPH_ROW_H * 0.28;
        return (
          <path
            key={`e-${i}`}
            d={`M ${x0} ${midY} C ${x0} ${c1y}, ${x1} ${c2y}, ${x1} ${GRAPH_ROW_H}`}
            fill="none"
            stroke={laneColor(target)}
            strokeWidth={2}
          />
        );
      })}
      {/* node */}
      <circle
        cx={x(row.lane)}
        cy={midY}
        r={R}
        fill={laneColor(row.lane)}
        stroke={selected ? "#ffffff" : "#1e1f22"}
        strokeWidth={selected ? 1.8 : 1.4}
      />
      {!hasIncoming && (
        <circle cx={x(row.lane)} cy={midY} r={R + 2.5} fill="none" stroke={laneColor(row.lane)} opacity={0.35} />
      )}
    </svg>
  );
}
