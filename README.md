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

## Privacy and data flow

Use public passages and non-sensitive row IDs and labels. A public GitHub repository and a running coordinator
have different audiences.

| Destination | What it receives |
| --- | --- |
| GitHub | Files you commit and push. Review `git diff --cached` before publishing. Keep keys, RPC credentials and wallet backups outside the repository. |
| Coordinator | Wallet login, drafts, provider performance and contributions. It checks input length and stores accepted vectors. |
| Selected providers | The text and row IDs in their assigned batches. Providers can keep copies. |
| Sepolia | Public wallet addresses, transaction amounts, job IDs, deadlines, counts and hashes. The escrow receives no passage text or vectors. |
| Model hosts and RPC | The browser and coordinator download model files from Hugging Face. The browser may fetch ONNX runtime files from jsDelivr. MetaMask and the coordinator use RPC for chain requests. |

Free-form search runs in the browser. Saved evaluations include the label, timing, counts, preset scores and
any linked job ID. The app omits matched row IDs from new evaluation records.

The coordinator clears passage text, titles and vectors 24 hours after settlement or the deadline, whichever comes
first. It removes unfunded drafts after 24 hours. Cleanup runs at startup and every five minutes while the server
is running. Job metadata, row IDs, receipts, provider records and saved evaluations can persist. Cleanup does
not cover backups, exports or copies held by providers.

## Project structure

| Path | Purpose |
| --- | --- |
| `contracts/contracts/EmbeddingEscrow.sol` | `fundJob`, `settle`, `refundExpired`, `withdraw` (+ events) |
| `contracts/test/EmbeddingEscrow.ts` | Invalid settlement, repeated withdrawal, reentry, failed transfer, expiry |
| `src/lib/server/scheduler.ts` | Leases (16 rows, 60 s TTL, 15 s renewal), result checks, verdicts, requeue/quarantine |
| `src/lib/server/spot-check.ts` | Recomputes one random row per submitted batch on the coordinator's CPU |
| `src/lib/server/jobs.ts` | Drafts, quotes, funding, settlement receipts and refunds |
| `src/lib/server/job-queries.ts` | Wallet-scoped history, progress and ordered output |
| `src/lib/server/evaluation.ts` | Saved benchmark scores and ownership checks |
| `src/lib/server/retention.ts` | Expired login data, draft and passage cleanup |
| `src/lib/server/auth.ts` | EIP-4361 login bound to site, chain, single-use nonce and expiry; HTTP-only session cookie |
| `src/lib/server/providers.ts` | Qualification against CPU reference vectors, readiness, class pool |
| `src/lib/client/embedder.worker.ts` | Transformers.js worker: WebGPU or WASM, float32, mean pooling, L2-normalized |
| `src/lib/client/provider.ts` | Provider loop: qualify → lease → embed → submit, renew, pause/stop |
| `src/app/requester`, `src/app/jobs`, `src/app/provider` | New job, job history and browser sharing |
| `src/app/calibrate` | CPU-vs-GPU check on 50 known passages + local search on ten (demo step 1) |
| `src/app/eval` | Local baseline runs and the median table for the paper (demo step 4) |
| `public/data/` | 60 sample course descriptions and the five evaluation queries |

Routes in `src/app/api/` handle HTTP and login checks. Shared UI lives in `src/components/`. The requester
keeps provider selection, the spot-check log and output in separate components beside their pages. The root layout keeps the provider worker alive across page changes. The provider page loads the account summary only while visible.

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
| `POST /api/result` | Only the active owner + token. Checks IDs (no missing/repeated), 384 finite values, norm in 0.99–1.01; freezes the batch and queues the coordinator's spot check, which credits every row atomically (unique job+row key) or quarantines the batch and retries it once on the other provider. Late results get `410`. |
| `GET /api/jobs/{id}` | Progress, retries, late rejections, accepted counts, spot-check log, settlement state, "waiting for GPU". |
| `GET /api/jobs/{id}/output` | Accepted vectors in input order; missing rows marked explicitly. |
| `POST /api/jobs/{id}/receipt`, `/settle`, `/refund` | Check batches already submitted, freeze + build receipt; record `JobSettled` / `JobRefunded`. |

## Run it locally (Hardhat chain)

The app's npm scripts disable Next.js telemetry. Both `npm run dev` and `npm start` bind to `127.0.0.1`.
Use `.env.example` as a reference. Only put public values in `NEXT_PUBLIC_*`. The commands below use a POSIX shell.

```bash
npm ci
npm --prefix contracts ci
npm --prefix contracts run node                 # terminal 1: local chain on :8545
npm --prefix contracts run deploy:local         # use the printed address below

cat > .env.local <<EOF
NEXT_PUBLIC_CHAIN_ID=31337
NEXT_PUBLIC_ESCROW_ADDRESS=$(node -p "require('./contracts/deployments/31337.json').address")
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
IDLEWARE_ESCROW_SETUP=1 npm start
```

Open [Set up escrow](http://localhost:3000/setup) and connect MetaMask. Approve the deployment using Sepolia test ETH
for gas, or verify an existing deployment transaction from that wallet. The server checks the sender, creation code
and deployed bytecode before saving the address in SQLite. If confirmation takes too long, retry verification with
the same transaction hash. Keep the database when restarting. Setup locks after the first successful deployment.

Enable setup only on a loopback-bound server. Restart without the setup flag before sharing the app.

### Hardhat deployment using a dedicated test account

```bash
cd contracts
# Inject DEPLOYER_PRIVATE_KEY and optionally SEPOLIA_RPC_URL via your secret manager.
npm run deploy:sepolia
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
The server checks submitted batches, so you can close the job page while work runs. Come back before the deadline
to settle. Regular progress requests stop when work finishes. If the wallet closes
before the coordinator receives the confirmation, reopen the job or use **Check status** to recover its on-chain
receipt. Withdraw escrow credit from the sidebar, available from the menu on mobile.

To test with one wallet, open **Provider**, select CPU or GPU, click **Start sharing** and wait for **Ready**.
In the same tab, go to **New job**, choose **Use sample** and select your wallet. Sharing continues across
Idleware pages until you stop, sign out, change accounts, reload or close the tab. Browsers may suspend inactive
tabs. Use **Provider → Stop** when done.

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

- The coordinator's spot check samples one row per batch: it catches a single corrupt row in a 16-row batch 6.25% of the time and
  cannot prove which hardware ran it. Use trusted classmates; use *Run full comparison* on the evaluation dataset.
- Requesters and providers trust the coordinator to run the spot checks honestly. Accepted vectors can be exported
  before settlement.
- The contract enforces arithmetic only. It trusts the requester's counts, and a requester who never settles can let
  the job expire, recover the deposit and leave providers unpaid. Both views disclose this before work starts.
- Settling checks batches already submitted, then freezes the job: rows still pending or computing are not paid.
- Not built yet: a general-purpose proxy, developer API keys, WebSockets.
