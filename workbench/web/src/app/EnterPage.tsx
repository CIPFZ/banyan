// The way in: the entry passphrase the owner set. It is asked for once per browser; a session
// lasts until it is unused for a long time or the passphrase is set again.
import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { enter, useWorkbench } from "@/state/store";

export function EnterPage({ onEntered }: { onEntered: () => void }) {
  const { configured } = useWorkbench();
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await enter(passphrase);
      setPassphrase("");
      onEntered();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-window px-6 select-none" data-page="enter">
      <img src="/banyan-icon.png" alt="" className="size-14 rounded-[15px] shadow-[0_8px_24px_rgba(20,50,35,0.28)]" />
      <h1 className="mt-5 text-xl font-semibold tracking-tight">Banyan</h1>
      <form onSubmit={submit} noValidate className="mt-6 flex w-72 flex-col gap-2.5">
        <label htmlFor="passphrase" className="sr-only">
          进入口令
        </label>
        <Input
          id="passphrase"
          type="password"
          autoComplete="current-password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="进入口令"
          autoFocus
          className="h-9 bg-background text-center text-[15px] tracking-[0.2em]"
          aria-invalid={error ? true : undefined}
        />
        <Button type="submit" size="lg" className="w-full" disabled={busy || !passphrase} data-action="enter">
          {busy ? "正在进入…" : "进入"}
        </Button>
        {error ? (
          <p role="alert" className="flex items-start gap-1.5 text-[12px] text-destructive">
            <CircleAlert className="mt-px size-3.5 shrink-0" />
            {error}
          </p>
        ) : null}
      </form>
      <p className="mt-5 max-w-sm text-center text-xs leading-5 text-muted-foreground">
        {configured === false ? (
          <>
            还没有设置进入口令，现在谁也进不去。在运行 Banyan 的终端里执行下面这条命令，按提示输入，只需一次：
            <code className="mt-2 block rounded-md border border-window-border bg-background px-2 py-1.5 text-center font-mono text-[12px] text-foreground">
              sh workbench/scripts/banyan.sh passwd
            </code>
          </>
        ) : configured ? (
          <>口令在运行 Banyan 的终端里用 passwd 命令设置或修改。</>
        ) : (
          <>正在确认是否已设置口令…</>
        )}
      </p>
    </div>
  );
}
