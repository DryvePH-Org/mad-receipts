"use client";

import { useState, useTransition } from "react";
import { Bot, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BOTS, type BotName } from "@/lib/grokbot/client";
import { BOT_NAME } from "@/lib/grokbot/labels";
import { rereadUndatedOrsAction, testGrokbotAction } from "./grokbot-actions";

/** Admin: proves each scanner is connected (the message goes there and comes back). */
export function GrokbotPanel({ missing }: { missing: string[] }) {
  const [busy, start] = useTransition();
  const [running, setRunning] = useState<BotName | null>(null);
  const [result, setResult] = useState<{ bot: BotName; ok: boolean; message: string } | null>(null);
  const [reread, setReread] = useState<{ ok: boolean; message: string } | null>(null);
  const rereadOrs = () => { if (!confirm("Read again the OR photos of the cars in stock that have no OR date? Paste the scanner routine 5.6 into the bot first.")) return; setReread(null); start(async () => setReread(await rereadUndatedOrsAction())); };
  const test = (bot: BotName) => { setResult(null); setRunning(bot); start(async () => { const r = await testGrokbotAction(bot); setResult({ bot, ...r }); setRunning(null); }); };
  return (
    <div className="space-y-2 rounded-xl p-3 text-sm ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-center gap-3">
        <Bot className="size-4 text-muted-foreground" aria-hidden />
        <span className="font-medium">Scanner bots</span>
        {missing.length ? <span className="text-amber-800 dark:text-amber-300">Not set up yet: {missing.join(", ")}</span> : <span className="text-muted-foreground">Each one reads one stage of the car documents. One without its own address uses the first scanner&apos;s.</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {BOTS.map((bot) => (
          <Button key={bot} type="button" size="sm" variant="outline" disabled={busy || missing.length > 0} onClick={() => test(bot)}>{running === bot ? <Loader2 className="animate-spin" /> : null} Test: {BOT_NAME[bot]}</Button>
        ))}
      </div>
      {busy && <p className="text-muted-foreground">Waiting for the bot… this can take a minute.</p>}
      {result && <p role="status" className={result.ok ? "text-emerald-800 dark:text-emerald-300" : "text-destructive"}>{result.message}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t pt-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || missing.length > 0} onClick={rereadOrs}>Read the undated ORs again</Button>
        <span className="text-muted-foreground">Cars in stock only: their OR photos with no date read go back to the scanner once, so the OR date is read or worked out from the plate.</span>
      </div>
      {reread && <p role="status" className={reread.ok ? "text-emerald-800 dark:text-emerald-300" : "text-destructive"}>{reread.message}</p>}
    </div>
  );
}
