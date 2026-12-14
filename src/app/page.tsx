import Link from "next/link";
import { COSINE_THRESHOLD, MODEL_ID, MODEL_REVISION, UNIT_PRICE_WEI, formatEth } from "@/lib/config";

export default function Home() {
  return (
    <div className="space-y-8">
      <div className="max-w-3xl space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight">Embed text on classmates&apos; idle browsers, then search it locally.</h1>
        <p className="text-black/70">
          A requester uploads public passages and funds a job in test ETH. Providers opt in and run the same small model
          ({MODEL_ID}) on their CPU or GPU. Each accepted text costs {formatEth(UNIT_PRICE_WEI)} test ETH. Once the index is
          ready, search runs in your browser with no per-query fee, and you can export the vectors as JSON.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Link href="/requester" className="rounded-lg border border-black/10 bg-white p-5 shadow-sm hover:border-accent">
          <div className="text-lg font-semibold">I have text to embed →</div>
          <p className="mt-1 text-sm text-black/65">Paste passages or upload a CSV, choose providers, fund the escrow and watch the batches arrive.</p>
        </Link>
        <Link href="/provider" className="rounded-lg border border-black/10 bg-white p-5 shadow-sm hover:border-accent">
          <div className="text-lg font-semibold">I want to share my browser →</div>
          <p className="mt-1 text-sm text-black/65">Qualify your CPU or GPU with a known test batch, then process batches and withdraw your credits.</p>
        </Link>
      </div>
      <div className="max-w-3xl rounded-lg border border-warn/30 bg-warn/5 p-4 text-sm text-black/75">
        <strong>Use public text only.</strong> The coordinator server and the providers assigned to your job can read every
        passage. Text and vectors stay off-chain, are left out of logs, and server copies are deleted 24 hours after the job
        closes. A provider may still keep a copy.
      </div>
      <div className="text-xs text-black/50">
        Model revision <span className="mono">{MODEL_REVISION.slice(0, 12)}</span> · float32 · mean pooling · L2-normalized ·
        spot-check threshold cosine ≥ {COSINE_THRESHOLD}
      </div>
    </div>
  );
}
