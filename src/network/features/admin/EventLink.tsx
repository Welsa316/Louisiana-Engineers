import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import "../../ui/events.css";

/** Copies an RSVP link, and says so for a moment. */
export function CopyLinkButton({ url, label, solid = false }: { url: string; label: string; solid?: boolean }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  return (
    <>
      <button type="button" className={`btn ${solid ? "btn-solid" : "btn-outline"} btn-sm`} onClick={copy}>
        {copied === "yes" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        {copied === "yes" ? "Copied" : "Copy link"}
        <span className="sr-only"> {label}</span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {copied === "yes" ? "Link copied." : copied === "no" ? "Could not copy. Select the link and copy it instead." : ""}
      </span>
    </>
  );
}
