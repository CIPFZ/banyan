// Switch session by name: one chord, a few letters, Enter. It lists every session of the
// workbench, so it also crosses requirements and projects.
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { StatusMark } from "@/components/StatusMark";
import { featureOf, repoOf, type NodeInfo, type State } from "@/lib/api";
import { statusOf } from "@/lib/status";
import { useStateValue } from "@/state/store";
import { backToTerminal } from "@/app/focus";
import { openSession } from "@/app/useView";

interface Group {
  key: string;
  heading: string;
  nodes: NodeInfo[];
}

function groupsOf(state: State | null): Group[] {
  if (!state) return [];
  const out: Group[] = [];
  for (const project of state.projects) {
    for (const requirement of state.requirements.filter((r) => r.projectId === project.id)) {
      const nodes = state.nodes.filter((n) => n.requirementId === requirement.id);
      // The sessions of a requirement that was put aside stay reachable; the heading says which.
      if (nodes.length) out.push({ key: requirement.id, heading: `${project.name} › ${requirement.title}${requirement.archivedAt ? "（已归档）" : ""}`, nodes });
    }
  }
  return out;
}

function secondLine(state: State | null, node: NodeInfo): string {
  const feature = featureOf(state, node);
  const repo = repoOf(state, node.repoId);
  if (!repo && !feature) return "项目级会话";
  return [repo?.name, feature?.branch].filter(Boolean).join(" · ");
}

export function Switcher({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const state = useStateValue();
  const groups = groupsOf(state);
  return (
    <CommandDialog title="切换会话" description="按名称、仓库或分支找到会话" open={open} onOpenChange={onOpenChange} onCloseAutoFocus={backToTerminal} className="sm:max-w-lg">
      <Command>
        <CommandInput placeholder="搜索会话…" />
        <CommandList className="max-h-80">
        <CommandEmpty>没有匹配的会话。</CommandEmpty>
        {groups.length === 0 ? <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">工作台里还没有会话。</p> : null}
        {groups.map((group) => (
          <CommandGroup key={group.key} heading={group.heading}>
            {group.nodes.map((node) => {
              const status = statusOf(node);
              return (
                <CommandItem
                  key={node.id}
                  value={`${node.name} ${secondLine(state, node)} ${group.heading} ${node.id}`}
                  data-node={node.id}
                  data-action="switch-to"
                  onSelect={() => {
                    onOpenChange(false);
                    openSession(node.id);
                  }}
                >
                  <StatusMark tone={status.tone} />
                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{status.label}</span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
