// Clock packs (H75). The organiser and the screen must see the very same layers.
export type HandMotion = {
  hour?: string;
  minute?: string;
  minute_bounce?: boolean;
  second?: string;
  sweep_seconds?: number;
};

/** Where a clock pack's hands point, in degrees from twelve (clock.json motion). */
export function handAngles(seconds: number, motion: HandMotion = {}, bounce = 0): { hour: number; minute: number; second: number } {
  const day = ((seconds % 86400) + 86400) % 86400;
  const hour = Math.floor(day / 3600) % 12;
  const minute = Math.floor((day % 3600) / 60);
  const second = day % 60;
  const hourAngle = motion.hour === "minute" ? (hour + minute / 60) * 30 : (hour + minute / 60 + second / 3600) * 30;
  const minuteAngle = motion.minute === "jump" ? minute * 6 + bounce : (minute + second / 60) * 6;
  const sweep = Math.min(second / (motion.sweep_seconds ?? 60), 1) * 360;
  const secondAngle = motion.second === "sweep" ? sweep : motion.second === "tick" ? Math.floor(second) * 6 : second * 6;
  return { hour: hourAngle, minute: minuteAngle, second: secondAngle };
}

export const handRotation = (angle: number) => `rotate(${angle} 100 100)`;

type LayerProps = {
  layers: Record<string, string>;
  dark?: Record<string, string>;
  theme: "morkt" | "ljust";
  angles: ReturnType<typeof handAngles>;
};

/** Children of an SVG with viewBox="0 0 200 200". Keep artwork in image elements. */
export function ClockLayers({ layers, dark, theme, angles }: LayerProps) {
  const image = (name: string, angle?: number) => {
    const href = (theme === "morkt" && dark?.[name]) || layers[name];
    if (!href) return null;
    const turn = angle === undefined ? undefined : handRotation(angle);
    return <image key={name} href={href} x="0" y="0" width="200" height="200" data-hand={turn ? name : undefined} transform={turn} />;
  };
  return (
    <>
      {image("dial")}
      {image("hour", angles.hour)}
      {image("minute", angles.minute)}
      {image("second", angles.second)}
      {image("top")}
    </>
  );
}
