import type { CSSProperties } from 'react';

interface BrandLogoProps {
  size?: number;
  decorative?: boolean;
}

export function BrandLogo({ size = 38, decorative = true }: BrandLogoProps) {
  return (
    <picture
      className="brand-mark-wrap"
      style={{ '--logo-size': `${size}px` } as CSSProperties}
    >
      <source srcSet="/logo-128.webp" type="image/webp" />
      <img
        src="/logo-128.png"
        alt={decorative ? '' : 'al-blaster Logo'}
        width={size}
        height={size}
        decoding="async"
        aria-hidden={decorative || undefined}
        className="brand-logo-img"
      />
    </picture>
  );
}
