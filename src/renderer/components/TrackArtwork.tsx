import { useState } from 'react';

export default function TrackArtwork({ src, fallback = '♪' }: { src?: string; fallback?: string }) {
  // Remount the image state when its source changes, including when returning to an earlier track.
  return <Artwork key={src} src={src} fallback={fallback} />;
}

function Artwork({ src, fallback }: { src?: string; fallback: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? <img src={src} alt="" className="w-full h-full object-cover" onError={() => setFailed(true)} />
    : <div aria-hidden="true" className="w-full h-full flex items-center justify-center text-primary">{fallback}</div>;
}
