import { useId } from 'react';
import { cx } from '../lib/utils';

interface LogoProps {
  size?: number;
  className?: string;
}

export function LogoMark({ size = 38, className }: LogoProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradientId = `dm-bg-${id}`;
  const glossId = `dm-gloss-${id}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={cx('logo-mark', className)}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FF9366" />
          <stop offset="1" stopColor="#EC5731" />
        </linearGradient>
        <linearGradient id={glossId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="0.55" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${gradientId})`} />
      <rect width="512" height="512" rx="116" fill={`url(#${glossId})`} />
      <rect
        x="10"
        y="10"
        width="492"
        height="492"
        rx="108"
        fill="none"
        stroke="#FFFFFF"
        strokeOpacity="0.18"
        strokeWidth="4"
      />
      <g stroke="#FFF8EA" strokeWidth="20" strokeLinecap="round">
        <path d="M256 130V164" />
        <path d="M166 166L188 190" />
        <path d="M346 166L324 190" />
        <path d="M122 238H160" />
        <path d="M390 238H352" />
      </g>
      <path d="M154 314a102 102 0 0 1 204 0Z" fill="#FFF8EA" />
      <rect x="104" y="314" width="304" height="28" rx="14" fill="#FFF8EA" />
      <rect x="168" y="362" width="176" height="18" rx="9" fill="#FFF8EA" fillOpacity="0.58" />
    </svg>
  );
}
