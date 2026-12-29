"use client";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export const SERIES = { chaining: "#7d8ba3", agentic: "#2dd4bf", third: "#60a5fa", fourth: "#f5b544" };
const axis = { stroke: "#56647d", fontSize: 11, tickLine: false };

export function Bars({ data, x, series, height = 220, yMax, unit = "" }: {
  data: Record<string, string | number | undefined>[]; x: string; series: { key: string; color: string; label?: string }[];
  height?: number; yMax?: number; unit?: string;
}) {
  return (
    <div style={{ height }}>
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 6, right: 6, left: 2, bottom: 0 }} barGap={2} barCategoryGap="22%">
          <CartesianGrid stroke="#1f2d47" vertical={false} />
          <XAxis dataKey={x} {...axis} axisLine={{ stroke: "#2c3d5c" }} interval={0} />
          <YAxis {...axis} axisLine={false} domain={yMax ? [0, yMax] : undefined} unit={unit} width={44} />
          <Tooltip cursor={{ fill: "rgba(148,163,184,0.06)" }}
            contentStyle={{ background: "#0f182b", border: "1px solid #2c3d5c", borderRadius: 6, fontSize: 12 }} labelStyle={{ color: "#e5ecf6" }} />
          <Legend itemSorter={null} iconType="square" iconSize={9} wrapperStyle={{ fontSize: 11.5, color: "#b4c0d4", paddingTop: 4 }} />
          {series.map((s) => <Bar key={s.key} dataKey={s.key} name={s.label ?? s.key} fill={s.color} radius={[2, 2, 0, 0]} isAnimationActive={false} maxBarSize={34} />)}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
