import { useEffect, useRef, useState } from "react";

/** A successful code stays put. After a lost image, wait for a fresh
 * permission check from the Hub before trying the same code again. */
export function ShareCode({ src, alt, answer, waiting, size }: {
  src: string; alt: string; answer: object; waiting: string; size?: number;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => setFailed(false), [answer]);
  useEffect(() => {
    const current = image.current;
    if (!current || current.complete) return;
    const timeout = window.setTimeout(() => {
      if (current !== image.current || current.complete) return;
      // Browsers coalesce identical image requests. A fresh img with the
      // same URL can otherwise be stuck on the first request indefinitely.
      setFailed(true);
      setRetry(n => n + 1);
    }, 8000);
    return () => window.clearTimeout(timeout);
  }, [src, failed]);

  if (failed) return <span className="qr-vantar" role="img" aria-label={alt + " · " + waiting}>{waiting}</span>;
  const url = retry ? src + (src.includes("?") ? "&" : "?") + "retry=" + retry : src;
  return <img key={url} ref={image} src={url} alt={alt} width={size} height={size} onError={() => setFailed(true)} />;
}
