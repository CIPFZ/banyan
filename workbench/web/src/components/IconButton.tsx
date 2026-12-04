import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

type Props = ComponentProps<typeof Button> & { label: string; on?: boolean };

/** A toolbar button with an icon and a name for assistive technology and the tooltip. */
export function IconButton({ label, on, className, ...props }: Props) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-pressed={on === undefined ? undefined : on}
      data-on={on ? "true" : undefined}
      className={cn("text-muted-foreground hover:text-foreground", on && "bg-foreground/10 text-foreground hover:bg-foreground/15 hover:text-foreground", className)}
      {...props}
    />
  );
}
