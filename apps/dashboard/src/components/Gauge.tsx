import type { Reading } from "../types";
const cfg: Record<string, [number, number, number, string, string, string[]]> =
  {
    oil_temperature: [
      100,
      300,
      10,
      "OIL TEMP",
      "°F",
      ["#e44a40", "#d6a938", "#51af72", "#d6a938", "#e44a40"],
    ],
    oil_pressure: [
      0,
      80,
      8,
      "OIL PRESS",
      "PSI",
      ["#e44a40", "#d6a938", "#51af72", "#d6a938", "#e44a40"],
    ],
    coolant_temperature: [
      100,
      260,
      8,
      "COOLANT",
      "°F",
      ["#51af72", "#d6a938", "#e44a40"],
    ],
    transmission_temperature: [
      100,
      280,
      9,
      "TRANS TEMP",
      "°F",
      ["#51af72", "#d6a938", "#e44a40"],
    ],
    engine_rpm: [0, 4500, 9, "RPM", "RPM", ["#51af72", "#d6a938", "#e44a40"]],
    chassis_voltage: [
      10,
      16,
      6,
      "VOLTAGE",
      "V",
      ["#e44a40", "#d6a938", "#51af72", "#d6a938", "#e44a40"],
    ],
  };
const p = (r: number, a: number) => ({
  x: 100 + r * Math.cos(((a - 90) * Math.PI) / 180),
  y: 100 + r * Math.sin(((a - 90) * Math.PI) / 180),
});
export function Gauge({ reading }: { reading?: Reading }) {
  if (!reading)
    return <article className="gauge loading">Waiting for data…</article>;
  const [min, max, ticks, label, unit, colors] =
    cfg[reading.sensorId] ?? cfg.engine_rpm;
  const a = (v: number) => -130 + ((v - min) / (max - min)) * 260,
    v = Math.max(min, Math.min(max, reading.value)),
    n = p(56, a(v));
  return (
    <article className={`gauge instrument severity-${reading.severity}`}>
      <svg viewBox="0 0 200 200">
        <circle cx="100" cy="100" r="96" className="bezel" />
        <circle cx="100" cy="100" r="87" className="face" />
        {colors.map((color, i) => {
          const s = min + ((max - min) * i) / colors.length,
            e = min + ((max - min) * (i + 1)) / colors.length,
            x = p(75, a(s)),
            y = p(75, a(e));
          return (
            <path
              key={i}
              d={`M ${x.x} ${x.y} A 75 75 0 0 1 ${y.x} ${y.y}`}
              stroke={color}
              className="band"
            />
          );
        })}
        {Array.from({ length: ticks * 5 + 1 }, (_, i) => {
          const z = -130 + (i / (ticks * 5)) * 260,
            x = p(i % 5 ? 66 : 62, z),
            y = p(i % 5 ? 69 : 71, z);
          return (
            <line
              key={i}
              x1={x.x}
              y1={x.y}
              x2={y.x}
              y2={y.y}
              className={i % 5 ? "tick" : "tick major"}
            />
          );
        })}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const x = p(52, -130 + (i / ticks) * 260),
            z = min + ((max - min) * i) / ticks;
          return (
            <text
              key={i}
              x={x.x}
              y={x.y + 3}
              className="number"
              textAnchor="middle"
            >
              {reading.sensorId === "engine_rpm" ? z / 1000 : z.toFixed(0)}
            </text>
          );
        })}
        <line x1="100" y1="100" x2={n.x} y2={n.y} className="needle" />
        <circle cx="100" cy="100" r="6" className="hub" />
        <text x="100" y="94" className="value" textAnchor="middle">
          {reading.value.toFixed(
            reading.sensorId === "chassis_voltage" ? 1 : 0,
          )}
        </text>
        <text x="100" y="111" className="label" textAnchor="middle">
          {label}
        </text>
        <text x="100" y="124" className="unit" textAnchor="middle">
          {unit}
        </text>
      </svg>
    </article>
  );
}
