# idleware — browser DePIN for semantic search

A requester uploads public passages, funds an escrow in Sepolia test ETH, and classmates' browsers turn the
passages into embeddings with `Xenova/all-MiniLM-L6-v2`. The finished index is searched locally in the
requester's browser (no per-query fee) or exported as JSON.

One Next.js app, one persistent Node.js server with SQLite, one Solidity escrow. The only install users need is MetaMask.

```
requester browser ──HTTPS──▶ coordinator (Next.js + SQLite) ◀──HTTPS── provider browsers (Transformers.js in a Web Worker)
        │                                                                     │
        └──────── MetaMask (viem) ──▶ EmbeddingEscrow on Sepolia ◀────────────┘  (withdraw)
```

## What is where

| Path | Purpose |
| --- | --- |
| `contracts/contracts/EmbeddingEscrow.sol` | `fundJob`, `settle`, `refundExpired`, `withdraw` (+ events) |
| `contracts/test/EmbeddingEscrow.ts` | Invalid settlement, repeated withdrawal, reentry, failed transfer, expiry |
| `src/lib/server/scheduler.ts` | Leases (16 rows, 60 s TTL, 15 s renewal), result checks, spot-check verdicts, requeue/quarantine |
| `src/lib/server/jobs.ts` | Drafts, quotes, funding-event binding, settlement receipts, output, 24 h purge |
| `src/lib/server/auth.ts` | EIP-4361 login bound to site, chain, single-use nonce and expiry; HTTP-only session cookie |
| `src/lib/server/providers.ts` | Qualification against CPU reference vectors, readiness, class pool |
| `src/lib/client/embedder.worker.ts` | Transformers.js worker: WebGPU or WASM, float32, mean pooling, L2-normalized |
| `src/lib/client/provider.ts` | Provider loop: qualify → lease → embed → submit, renew, pause/stop |
| `src/app/requester`, `src/app/jobs`, `src/app/provider` | New job, job history and browser sharing |
| `src/app/calibrate` | CPU-vs-GPU check on 50 known passages + local search on ten (demo step 1) |
| `src/app/eval` | Local baseline runs and the median table for the paper (demo step 4) |
| `public/data/` | 60 sample course descriptions and the five evaluation queries |

## API

All endpoints live under `/api` and use the wallet session cookie.

| Request | Behaviour |
| --- | --- |
| `POST /api/auth/nonce`, `POST /api/auth/verify` | Login challenge and EIP-4361 verification |
| `POST /api/escrow/setup` | Optional local MetaMask setup. Requires a signed-in session and explicit server opt-in. |
| `POST /api/jobs` | Validate rows (server tokenizer, ≤ 256 tokens incl. special tokens) and settings; return draft ID, manifest hash, exact quote. Rejects a quote above `spendingLimitWei`. |
| `POST /api/jobs/{id}/fund` | Verify the confirmed `JobFunded` event: chain, contract, owner, providers, rows, price, manifest, deposit, duration. A funding event can be used once. |
| `POST /api/lease` | Up to 16 pending rows + random token for an eligible, qualified device. One active batch per provider; idle → `retryAfterMs: 2000`. |
| `POST /api/lease/renew` | Extend the 60 s lease (worker renews every 15 s). |
| `POST /api/result` | Only the active owner + token. Checks IDs (no missing/repeated), 384 finite values, norm in 0.99–1.01; freezes the batch for review. Late results get `410`. |
| `POST /api/review` | Requester's spot-check verdict; credits every row atomically (unique job+row key) or quarantines and retries once on the other provider. |
| `GET /api/jobs/{id}` | Progress, retries, late rejections, accepted counts, settlement state, "waiting for GPU". |
| `GET /api/jobs/{id}/output` | Accepted vectors in input order; missing rows marked explicitly. |
| `POST /api/jobs/{id}/receipt`, `/settle`, `/refund` | Freeze + build receipt; record `JobSettled` / `JobRefunded`. |

## Run it locally (Hardhat chain)

```bash
npm install
npm --prefix contracts install
npm --prefix contracts run node                 # terminal 1: local chain on :8545
npm --prefix contracts run deploy:local         # prints the escrow address

cat > .env.local <<EOF
NEXT_PUBLIC_CHAIN_ID=31337
NEXT_PUBLIC_ESCROW_ADDRESS=0x5FbDB2315678afecb367f032d93F642f64180aa3
RPC_URL=http://127.0.0.1:8545
EOF
npm run build && npm start                      # terminal 2: http://localhost:3000
```

Import a Hardhat test account into MetaMask to try it. On first use the server downloads the tokenizer and model
from Hugging Face into `.cache/hf` (pinned revision `751bff37…`).

## Deploy to Sepolia

### Local MetaMask setup

Leave `NEXT_PUBLIC_ESCROW_ADDRESS` empty. With both npm dependency sets installed, run

```bash
npm --prefix contracts run compile
npm run build
IDLEWARE_ESCROW_SETUP=1 npm start -- --hostname 127.0.0.1
```

Open [Set up escrow](http://localhost:3000/setup) and connect MetaMask. Approve the deployment using Sepolia test ETH
for gas, or verify an existing deployment transaction from that wallet. The server checks the sender, creation code
and deployed bytecode before saving the address in SQLite. If confirmation takes too long, retry verification with
the same transaction hash. Keep the database when restarting. Setup locks after the first successful deployment.

Enable setup only on a loopback-bound server. Restart without the setup flag before sharing the app.

### Hardhat deployment using a dedicated test account

```bash
cd contracts
DEPLOYER_PRIVATE_KEY=0x… SEPOLIA_RPC_URL=https://… npm run deploy:sepolia
```

Then set `NEXT_PUBLIC_CHAIN_ID=11155111`, `NEXT_PUBLIC_ESCROW_ADDRESS`, `RPC_URL` (see `.env.example`) and rebuild:
`NEXT_PUBLIC_*` values are compiled into the browser bundle.

**Serve it over HTTPS.** WebGPU, `crypto.randomUUID` and secure cookies need a secure context, so a classmate's
laptop cannot use `http://<your-ip>:3000`. Put the persistent server behind a TLS reverse proxy or a tunnel (for example
`cloudflared tunnel --url http://localhost:3000`). Set `PUBLIC_HOST` if the proxy rewrites the `Host` header, because
login messages are bound to it. Set `CLASS_POOL` to the comma-separated provider wallets of your class.

## Dashboard

The app opens on **New job**. Prepare a CSV or paste text locally, then connect MetaMask to choose providers.
**Review job** shows the deposit and payment terms before you fund. Reopen drafts and results from **My jobs**.
Keep the job page open for spot checks. Withdraw escrow credit from the sidebar, available from the menu on mobile.

## Demo script

1. **Calibrate** (`/calibrate`) on every target browser: 50 known passages on CPU and GPU, cosine min/p5/mean, local
   search over ten descriptions. The threshold is frozen at 0.99 in `src/lib/config.ts`.
2. **Two laptops**: both open `/provider` and click *Start sharing*. The requester loads 500 passages, picks both
   wallets and funds. Close one provider tab mid-batch: after 60 s its rows return to the queue and the other laptop
   finishes them (job page: *Retries*). To show a late result being rejected, turn the provider's Wi-Fi off mid-batch
   for over a minute; when it reconnects its retry gets `410` ("late result rejected" in its batch log, *late results
   rejected* on the job page). Then search the finished index.
3. **Contracts**: `npm run contracts:test` covers invalid settlement, repeated withdrawal and expiry. Deploy to Sepolia and
   keep the Etherscan links for funding, settlement and withdrawal (the job page and the credit panel link them).
4. **Evaluation** (`/eval`): run the local baseline (5 warm runs per backend). For remote runs, label the job
   (`remote-gpu`, `mixed`) and press *Run queries* → *Record run* on the finished job’s **Output → Verification and evaluation** section, five times each.
   The table reports median completion time, median cold start, retries and how many of the five queries find a
   relevant course in the top five.

## Tests

```bash
npm test                    # coordinator: leasing, recovery, late results, validation, review, quarantine, receipts, purge, login
npm run contracts:test      # escrow: 15 cases
npm run typecheck
```

## Limits (by design for the first release)

- The spot check samples one row per batch: it catches a single corrupt row in a 16-row batch 6.25% of the time and
  cannot prove which hardware ran it. Use trusted classmates; use *Run full comparison* on the evaluation dataset.
- The contract enforces arithmetic only. It trusts the requester's counts, and a requester who never settles can let
  the job expire, recover the deposit and leave providers unpaid. Both views disclose this before work starts.
- Settling freezes the job: rows not yet accepted are not paid.
- The coordinator and assigned providers can read inputs. Text and vectors never go on-chain or into logs, and server
  copies are deleted 24 hours after a job closes; providers may keep copies.
- Not built yet: a general-purpose proxy, developer API keys, WebSockets.
