export function ProgressRing({ progress, color }: { progress: number; color: string }) {
  const stroke = 2;
  const radius = `calc(50% - ${stroke / 2}px)`;
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full -rotate-90">
      <circle
        cx="50%"
        cy="50%"
        r={radius}
        fill="none"
        stroke="currentColor"
        opacity={0.25}
        strokeWidth={stroke}
      />
      <circle
        cx="50%"
        cy="50%"
        r={radius}
        fill="none"
        pathLength={1}
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={1}
        strokeDashoffset={1 - Math.min(1, Math.max(0, progress))}
        style={{ transition: 'stroke-dashoffset 400ms cubic-bezier(0.23,1,0.32,1)' }}
      />
    </svg>
  );
}
