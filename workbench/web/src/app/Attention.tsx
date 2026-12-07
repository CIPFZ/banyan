// What waits for the person in sessions they are not looking at: a session blocked on a tool
// permission or a question, or one that has replied and not been read. The count sits in the
// toolbar; the list opens from it. It never moves the focus or switches the session by itself.
import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusChip } from "@/components/StatusMark";
import type { NodeInfo } from "@/lib/api";
import { attentionText, statusOf } from "@/lib/status";
import { openSession } from "@/app/useView";
import { terminals } from "@/terminal/term";

export interface Waiting {
  node: NodeInfo;
  /** attention: blocked on the person. reply: finished a turn that was not read. */
  kind: "attention" | "reply";
  text: string;
}

export function waitingIn(nodes: NodeInfo[], activeId: string | null): Waiting[] {
  const items: Waiting[] = [];
  for (const node of nodes) {
    if (node.id === activeId) continue;
    if (node.attention) items.push({ node, kind: "attention", text: attentionText(node.attention) });
    else if (node.unseen && node.status === "running") items.push({ node, kind: "reply", text: "已回复，等你继续" });
  }
  return items.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "attention" ? -1 : 1));
}

export function Attention({ items }: { items: Waiting[] }) {
  const [open, setOpen] = useState(false);
  const blocked = items.filter((i) => i.kind === "attention").length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={items.length ? `待处理，${items.length} 项` : "待处理"}
          title="待处理"
          data-action="attention"
          data-count={items.length}
          className={items.length ? "relative text-foreground" : "relative text-muted-foreground"}
        >
          <Bell />
          {items.length ? (
            <span
              aria-hidden="true"
              data-blocked={blocked > 0 ? "true" : undefined}
              className="absolute -top-0.5 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white tabular-nums data-[blocked=true]:bg-attention data-[blocked]:bg-unread"
            >
              {items.length > 99 ? "99+" : items.length}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-80 gap-0 p-0"
        data-slot="attention-list"
        // Looking at the list and closing it is a glance: the keyboard goes back to the terminal
        // the person was in, not to the bell.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          terminals.focus();
        }}
      >
        <div className="border-b border-border px-3 py-2 text-[13px] font-semibold">
          待处理
          {items.length ? <span className="ml-1.5 font-normal text-muted-foreground">{items.length} 项</span> : null}
        </div>
        {items.length === 0 ? (
          <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">没有等你处理的会话。</p>
        ) : (
          <ul className="max-h-80 overflow-y-auto p-1.5">
            {items.map(({ node, kind, text }) => (
              <li key={node.id}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-foreground/5"
                  data-action="goto"
                  data-node={node.id}
                  onClick={() => {
                    setOpen(false);
                    openSession(node.id);
                  }}
                >
                  <span className="mt-0.5 shrink-0">
                    <StatusChip tone={statusOf(node).tone} label={kind === "attention" ? statusOf(node).label : "已回复"} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{node.name}</span>
                    <span className="block text-[12px] leading-[18px] text-muted-foreground">{text}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
