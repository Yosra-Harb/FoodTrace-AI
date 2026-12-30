import React, { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import { isSafeAssetPathOrUrl } from '../utils/security';

interface ProductImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
}

export const ProductImage: React.FC<ProductImageProps> = ({ src, alt, className = '' }) => {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [src]);

  const safeSrc = src && isSafeAssetPathOrUrl(src) ? src : null;

  if (!safeSrc || hasError) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#ECFDF5] text-[#064E3B] border border-emerald-200/70 ${className}`}
        aria-label={alt}
      >
        <Package className="h-7 w-7 opacity-75" aria-hidden="true" />
        <span className="mt-1.5 px-2 text-center text-xs font-medium text-[#064E3B]/80 line-clamp-1">
          {alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={safeSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setHasError(true)}
      className={`object-cover ${className}`}
    />
  );
};
