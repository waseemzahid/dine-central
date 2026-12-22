/**
 * The DineLume logo. "lockup" is the mark and name, "full" adds "Run. Serve. Grow.", "mark" is
 * the D alone. On a dark surface (the espresso sidebar) use tone="dark": white letters there.
 */
const SIZE = {
  full: { w: 720, h: 180 },
  lockup: { w: 480, h: 119 },
  mark: { w: 160, h: 160 },
} as const;

export function Logo(props: {
  kind?: keyof typeof SIZE;
  tone?: 'light' | 'dark';
  className?: string;
}) {
  const kind = props.kind ?? 'lockup';
  const file = `${kind === 'full' ? 'logo' : kind}${props.tone === 'dark' ? '-dark' : ''}.png`;
  return (
    <img
      src={`${import.meta.env.BASE_URL}brand/${file}`}
      alt="DineLume"
      width={SIZE[kind].w}
      height={SIZE[kind].h}
      draggable={false}
      className={`block w-auto select-none ${props.className ?? ''}`}
    />
  );
}
