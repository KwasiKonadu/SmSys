"use client";

import { Check, Copy, ExternalLink, Globe } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

/** A school's sign-in address in full, to read, copy or open. */
export function SchoolUrl({ slug }: { slug: string }) {
  // Only the browser knows which host it reached us on.
  const origin = useSyncExternalStore(() => () => {}, () => window.location.origin, () => "");
  const [copied, setCopied] = useState(false);
  const path = `/${slug}/login`;
  const button = "flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-white hover:text-navy-800";

  return (
    <div className="inline-flex max-w-full items-center gap-1 rounded-lg border border-navy-200 bg-navy-50 py-0.5 pl-2.5 pr-1">
      <Globe aria-hidden className="h-4 w-4 shrink-0 text-navy-800" />
      <a href={path} className="link truncate px-1 font-mono text-xs">
        {origin.replace(/^https?:\/\//, "")}
        {path}
      </a>
      <button
        type="button"
        className={button}
        aria-label="Copy address"
        title="Copy address"
        onClick={async () => {
          await navigator.clipboard?.writeText(origin + path);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
      </button>
      <a href={path} target="_blank" rel="noopener" className={button} aria-label="Open sign-in page in a new tab" title="Open in a new tab">
        <ExternalLink aria-hidden className="h-3.5 w-3.5" />
      </a>
      <span role="status" className="sr-only">
        {copied ? "Address copied" : ""}
      </span>
    </div>
  );
}
