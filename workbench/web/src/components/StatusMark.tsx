import { cn } from "cn";
import type { Tone } from "@/lib/status";

/** The mark of a session's status. Its shape differs too: a turning ring is work in progress, a
 *  hollow ring waits, a filled dot is news, a ringed amber dot is waiting for the person. */
export function StatusMark({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden="true" className={cn("status-mark", tone, className)} />;
}

export function StatusLabel({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return <span className={cn("status-label", tone, className)}>{label}</span>;
}

export function StatusChip({ tone, label, className, title }: { tone: Tone; label: string; className?: string; title?: string }) {
  return (
    <span className={cn("status-chip", tone, className)} title={title}>
      <StatusMark tone={tone} />
      {label}
    </span>
  );
}
