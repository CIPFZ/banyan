import { cn } from "cn";

/** Two or three mutually exclusive choices, shown at once. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  name,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  name?: string;
}) {
  return (
    <div role="radiogroup" aria-label={name} className="inline-flex h-8 w-fit items-center rounded-lg bg-muted p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          data-slot="segment"
          onClick={() => onChange(option.value)}
          className={cn(
            "h-7 rounded-[calc(var(--radius)-2px)] px-3 text-[13px] font-medium transition-colors",
            value === option.value ? "bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.12)]" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
