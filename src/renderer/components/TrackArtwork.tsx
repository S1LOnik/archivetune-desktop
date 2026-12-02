import { useState } from 'react';

interface ArtworkProps {
  src?: string;
  fallback?: string;
  className?: string;
  lazy?: boolean;
}

export default function TrackArtwork(props: ArtworkProps) {
  // Remount the image state when its source changes, including when returning to an earlier track.
  return <Artwork key={props.src} {...props} />;
}

function Artwork({ src, fallback = '♪', className = '', lazy = false }: ArtworkProps) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? <img src={src} alt="" loading={lazy ? 'lazy' : 'eager'} decoding="async" className={`w-full h-full object-cover ${className}`} onError={() => setFailed(true)} />
    : <div aria-hidden="true" className="w-full h-full flex items-center justify-center text-primary">{fallback}</div>;
}
