import { ImageOff } from 'lucide-react';
import { useState } from 'react';
import { safeHttpUrl } from '../types.ts';

interface BannerThumbProps {
  imageUrl: string | null;
  alt: string;
  brandName: string;
  className?: string;
}

export function BannerThumb({ imageUrl, alt, brandName, className = '' }: BannerThumbProps) {
  const [failed, setFailed] = useState(false);
  const safeSrc = safeHttpUrl(imageUrl);

  if (!safeSrc || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-slate-100 text-slate-400 border border-slate-200 rounded-md px-2 text-center select-none ${className}`}
      >
        <ImageOff className="w-4 h-4 mb-1 shrink-0" />
        <span className="text-[11px] font-medium text-slate-500 truncate max-w-full">
          {brandName || 'Banner QC'}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`overflow-hidden bg-slate-100 border border-slate-200 rounded-md flex items-center justify-center ${className}`}
    >
      <img
        src={safeSrc}
        alt={alt || `Banner ${brandName}`}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain"
      />
    </div>
  );
}
