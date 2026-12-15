import { short } from "./ui";

// A stable, mirrored five-column mark helps distinguish providers across views.
export function WalletLabel({ address }: { address: string }) {
  const seed = Array.from(address.toLowerCase()).reduce((hash, c) => Math.imul(hash ^ c.charCodeAt(0), 16777619), 2166136261);
  const color = `hsl(${(seed >>> 16) % 360} 48% 42%)`;
  return (
    <span className="mono inline-flex items-center gap-2 text-[13px]" title={address}>
      <svg className="hidden size-5 rounded-[4px] sm:block" viewBox="0 0 7 7" aria-hidden="true" fill={color}>
        <rect width="7" height="7" opacity=".12" />
        {Array.from({ length: 25 }, (_, i) => {
          const x = i % 5;
          const y = Math.floor(i / 5);
          const bit = y * 3 + Math.min(x, 4 - x);
          return (seed >> bit) & 1 ? <rect key={i} x={x + 1} y={y + 1} width="1" height="1" /> : null;
        })}
      </svg>
      {short(address)}
    </span>
  );
}
