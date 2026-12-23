'use client';

import React, { useEffect, useRef } from 'react';

interface LoopClipProps {
  /** Path without extension: `<src>.mp4` plays over its first frame, `<src>.jpg`. */
  src: string;
  alt: string;
}

/** A short silent loop. Shows its still first frame to visitors who prefer reduced motion. */
export function LoopClip({ src, alt }: LoopClipProps) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Browsers may refuse to autoplay, for example in battery saver. The poster stays then.
    void ref.current?.play().catch(() => undefined);
  }, [src]);

  return (
    <video
      key={src}
      ref={ref}
      src={`${src}.mp4`}
      poster={`${src}.jpg`}
      aria-label={alt}
      muted
      loop
      playsInline
      preload="auto"
      className="h-full w-full object-cover"
    />
  );
}
