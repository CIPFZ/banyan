import { cn } from "cn";

/** Two or three mutually exclusive choices, shown at once. An option can be kept in its place
 *  until there is something to show in it (`disabled`, with the reason as its title). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  name,
  fill,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; disabled?: boolean; title?: string }[];
  name?: string;
  /** The choices share the width of the container. */
  fill?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={name} className={cn("inline-flex h-8 items-center rounded-lg bg-muted p-0.5", fill ? "flex w-full" : "w-fit")}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={option.disabled}
          title={option.title}
          data-slot="segment"
          onClick={() => onChange(option.value)}
          className={cn(
            "h-7 rounded-[calc(var(--radius)-2px)] px-3 text-[13px] font-medium transition-colors",
            fill ? "flex-1" : undefined,
            value === option.value ? "bg-background text-foreground" : "text-muted-foreground hover:text-foreground",
            option.disabled ? "cursor-default opacity-45 hover:text-muted-foreground" : undefined,
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
