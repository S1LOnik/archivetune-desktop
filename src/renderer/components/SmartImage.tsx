import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Music } from 'lucide-react';

const loadedArtworkCache = new Set<string>();
const failedArtworkCache = new Set<string>();

function rewriteSizedArtworkUrl(src: string, sizeHint?: number): string {
  if (!src || !sizeHint || sizeHint <= 0) return src;
  if (!/^https?:\/\//i.test(src)) return src;
  const target = Math.max(64, Math.min(1200, Math.round(sizeHint)));
  // Google/YTM thumbnails commonly use =w120-h120 or =s120 sizing suffixes.
  if (src.includes('googleusercontent.com') || src.includes('ggpht.com')) {
    if (/=w\d+-h\d+/.test(src)) return src.replace(/=w\d+-h\d+/, `=w${target}-h${target}`);
    if (/=s\d+/.test(src)) return src.replace(/=s\d+/, `=s${target}`);
  }
  return src;
}

export interface SmartImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> {
  src?: string | null;
  alt?: string;
  sizeHint?: number;
  eager?: boolean;
  iconSize?: number;
  fallback?: React.ReactNode;
  wrapperClassName?: string;
}

export function SmartImage({
  src,
  alt = '',
  sizeHint,
  eager = false,
  iconSize = 16,
  fallback,
  className = '',
  wrapperClassName = '',
  onLoad,
  onError,
  ...rest
}: SmartImageProps) {
  const resolvedSrc = useMemo(() => (src ? rewriteSizedArtworkUrl(src, sizeHint) : ''), [src, sizeHint]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [shouldLoad, setShouldLoad] = useState<boolean>(() => Boolean(eager || (resolvedSrc && loadedArtworkCache.has(resolvedSrc))));
  const [displaySrc, setDisplaySrc] = useState<string>(() => (resolvedSrc && loadedArtworkCache.has(resolvedSrc) ? resolvedSrc : ''));
  const [loaded, setLoaded] = useState<boolean>(() => Boolean(resolvedSrc && loadedArtworkCache.has(resolvedSrc)));
  const [failed, setFailed] = useState<boolean>(() => Boolean(resolvedSrc && failedArtworkCache.has(resolvedSrc)));

  useEffect(() => {
    if (!resolvedSrc) {
      setDisplaySrc('');
      setLoaded(false);
      setFailed(false);
      return;
    }
    if (failedArtworkCache.has(resolvedSrc)) {
      setDisplaySrc('');
      setLoaded(false);
      setFailed(true);
      return;
    }
    setFailed(false);
    if (loadedArtworkCache.has(resolvedSrc)) {
      setShouldLoad(true);
      setDisplaySrc(resolvedSrc);
      setLoaded(true);
      return;
    }
    setLoaded(false);
    if (eager) {
      setShouldLoad(true);
      return;
    }
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }
    setShouldLoad(false);
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [resolvedSrc, eager]);

  useEffect(() => {
    if (!resolvedSrc || !shouldLoad || failedArtworkCache.has(resolvedSrc)) return;
    if (loadedArtworkCache.has(resolvedSrc)) {
      setDisplaySrc(resolvedSrc);
      setLoaded(true);
      return;
    }

    // For remote URLs, use AbortController-backed fetch so scrolled-away images cancel immediately.
    if (/^https?:\/\//i.test(resolvedSrc)) {
      const controller = new AbortController();
      let objectUrl = '';
      let active = true;
      fetch(resolvedSrc, { signal: controller.signal, mode: 'no-cors' })
        .then((res) => {
          if (!active) return;
          // Opaque (no-cors) responses can't be read as blobs cleanly; hand URL directly to <img>.
          if (res.type === 'opaque') {
            setDisplaySrc(resolvedSrc);
            return;
          }
          if (!res.ok) throw new Error('Artwork HTTP ' + res.status);
          return res.blob().then((blob) => {
            if (!active) return;
            objectUrl = URL.createObjectURL(blob);
            setDisplaySrc(objectUrl);
          });
        })
        .catch(() => {
          if (!active || controller.signal.aborted) return;
          // Fallback to native <img> load if fetch was blocked by CORS/network quirk.
          setDisplaySrc(resolvedSrc);
        });
      return () => {
        active = false;
        controller.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }

    setDisplaySrc(resolvedSrc);
    return undefined;
  }, [resolvedSrc, shouldLoad]);

  const showFallback = !resolvedSrc || failed;

  if (showFallback) {
    if (fallback !== undefined) return <>{fallback}</>;
    return (
      <div
        ref={containerRef}
        className={`flex items-center justify-center bg-[var(--at-surface-hover)] text-[var(--at-muted)] ${wrapperClassName || className}`}
      >
        <Music size={iconSize} />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`relative overflow-hidden bg-[var(--at-surface-hover)] ${wrapperClassName || className}`}
    >
      {!loaded && (
        <div className="absolute inset-0 flex items-center justify-center text-[var(--at-muted)]/60">
          <Music size={iconSize} />
        </div>
      )}
      {displaySrc && (
        <img
          src={displaySrc}
          alt={alt}
          decoding="async"
          loading={eager ? 'eager' : 'lazy'}
          className={`w-full h-full object-cover transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'} ${className}`}
          onLoad={(e) => {
            loadedArtworkCache.add(resolvedSrc);
            setLoaded(true);
            onLoad?.(e);
          }}
          onError={(e) => {
            failedArtworkCache.add(resolvedSrc);
            setFailed(true);
            setLoaded(false);
            onError?.(e);
          }}
          {...rest}
        />
      )}
    </div>
  );
}
