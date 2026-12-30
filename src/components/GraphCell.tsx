import type { GraphRow } from "../api";

export const LANE_W = 13;
export const GRAPH_ROW_H = 30;
const PAD = 5;
const R = 3.6;

export function laneColorVar(lane: number): string {
  const n = ((lane % 10) + 10) % 10;
  return `var(--lane-${n})`;
}

interface GraphCellProps {
  row: GraphRow;
  maxLane: number;
  selected?: boolean;
  height?: number;
  isHead?: boolean;
}

export function graphCellWidth(maxLane: number): number {
  return Math.ceil(PAD + maxLane * LANE_W + LANE_W / 2 + 8);
}

export function GraphCell({ row, maxLane, selected, height = GRAPH_ROW_H, isHead = false }: GraphCellProps) {
  const w = graphCellWidth(maxLane);
  const x = (lane: number) => PAD + lane * LANE_W + LANE_W / 2;
  const midY = height / 2;

  const before = Array.from(new Set(row.before));
  const parents = row.parentLanes;
  const hasIncoming = before.includes(row.lane);
  const ringStroke = selected ? "var(--text)" : "var(--bg-base)";

  return (
    <svg className="graph-svg" width={w} height={height} viewBox={`0 0 ${w} ${height}`} aria-hidden="true">
      {before.map((lane) => {
        if (lane === row.lane) {
          return (
            <line
              key={`t-${lane}`}
              x1={x(lane)}
              y1={0}
              x2={x(lane)}
              y2={midY}
              style={{ stroke: laneColorVar(lane) }}
              strokeWidth={1.8}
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
            y2={height}
            style={{ stroke: laneColorVar(lane) }}
            strokeWidth={1.8}
            opacity={0.95}
          />
        );
      })}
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
              y2={height}
              style={{ stroke: laneColorVar(target) }}
              strokeWidth={1.8}
            />
          );
        }
        const c1y = midY + height * 0.3;
        const c2y = height - height * 0.3;
        return (
          <path
            key={`e-${i}`}
            d={`M ${x0} ${midY} C ${x0} ${c1y}, ${x1} ${c2y}, ${x1} ${height}`}
            fill="none"
            style={{ stroke: laneColorVar(target) }}
            strokeWidth={1.8}
          />
        );
      })}
      {(isHead || !hasIncoming) && (
        <circle
          cx={x(row.lane)}
          cy={midY}
          r={isHead ? R + 3 : R + 2.2}
          fill="none"
          style={{ stroke: laneColorVar(row.lane) }}
          opacity={isHead ? 0.85 : 0.35}
          strokeWidth={1.2}
        />
      )}
      <circle
        cx={x(row.lane)}
        cy={midY}
        r={R}
        style={{ fill: laneColorVar(row.lane), stroke: ringStroke }}
        strokeWidth={1.3}
      />
    </svg>
  );
}
