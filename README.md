<div align="center">

<img src="src/app/icon.svg" alt="Idleware logo" width="72" height="72">

# Idleware

**Pay other people's browsers to do AI work, with the payment held in a smart contract.**

![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-20232a?logo=react)
![TypeScript 7](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white)
![Solidity 0.8.24](https://img.shields.io/badge/Solidity-0.8.24-363636?logo=solidity)
![Network: Sepolia](https://img.shields.io/badge/Network-Sepolia-ed5514?logo=ethereum&logoColor=white)

[How it works](#how-it-works) · [Quick start](#quick-start) · [Using the app](#using-the-app) · [Deploy](#deploy-to-sepolia) · [Architecture](#architecture) · [Limits](#limits)

</div>

---

Idleware is a browser marketplace for semantic search. A requester uploads public passages and locks a payment in
Sepolia test ETH. Providers' browsers turn those passages into embeddings with
[`Xenova/all-MiniLM-L6-v2`](https://huggingface.co/Xenova/all-MiniLM-L6-v2), and the server spot-checks every batch.
The requester then searches the finished index by meaning or exports it as JSON.

- **Nothing to install except MetaMask.** Providers compute in a browser tab, on their CPU or GPU.
- **Payment is locked up front.** An escrow contract holds the deposit before any work starts.
- **Work is spot-checked.** The server recomputes one random passage from every batch.
- **Search is free and local.** Queries run in the requester's browser, with no fee per search.

> [!NOTE]
> Idleware runs on a test network and is a first release. Read [Limits](#limits) to see what it does not protect against.

## How it works

```mermaid
flowchart LR
    R["Requester's browser"]
    C["Coordinator<br/>Next.js + SQLite"]
    P["Provider's browser<br/>Transformers.js worker"]
    E["EmbeddingEscrow<br/>Sepolia"]

    R -- "passages" --> C
    C -- "batch of 16" --> P
    P -- "embeddings" --> C
    R -- "fund, settle" --> E
    C -. "verify events" .-> E
    E -- "withdraw" --> P
```

1. **Share.** A provider signs in, passes a short qualification test and waits for work.
2. **Fund.** The requester uploads passages, picks one or two providers and locks the full price in the escrow.
3. **Compute.** The coordinator leases batches of up to 16 passages to the chosen providers.
4. **Check.** The coordinator recomputes one random passage per batch. A batch that fails goes to the other provider once.
5. **Settle.** The requester approves the accepted counts. Providers are credited, and any remainder returns to the requester.
6. **Withdraw.** Each wallet withdraws its own credit from the escrow.

### Job settings

| Setting | Value |
| --- | --- |
| Price | 0.000001 test ETH per accepted passage |
| Job size | 1 to 1,000 passages, up to 256 tokens each |
| Providers | 1 or 2 per job |
| Deadline | 10, 20 or 30 minutes |
| Compute | CPU (WebAssembly), GPU (WebGPU) or either |
| Output | 384 numbers per passage |

## Quick start

Run everything on your own machine with a local Hardhat blockchain. No real or Sepolia ETH is needed.

**You need** Node.js 22.12 or newer, npm and [MetaMask](https://metamask.io/download/). The commands use a POSIX shell.

**1. Install the dependencies**

```bash
npm ci
npm --prefix contracts ci
```

**2. Start a local blockchain** and leave it running

```bash
npm --prefix contracts run node
```

**3. Deploy the escrow and configure the app** in a second terminal

```bash
npm --prefix contracts run deploy:local

cat > .env.local <<EOF
NEXT_PUBLIC_CHAIN_ID=31337
NEXT_PUBLIC_ESCROW_ADDRESS=$(node -p "require('./contracts/deployments/31337.json').address")
RPC_URL=http://127.0.0.1:8545
EOF
```

**4. Build and start the app**

```bash
npm run build && npm start
```

Open <http://localhost:3000> and import one of the Hardhat test accounts into MetaMask.

> [!TIP]
> The first run downloads the tokenizer and model from Hugging Face into `.cache/hf`. The model revision is pinned.

## Using the app

### As a provider

1. Open **Provider**, then choose CPU or GPU.
2. Click **Start sharing** and wait for **Ready**.
3. Keep the tab open and visible. Browsers may suspend inactive tabs.
4. Click **Stop** when you are done, and withdraw your credit from the sidebar.

Sharing continues as you move between Idleware pages. It ends when you stop, sign out, change accounts, reload or
close the tab.

### As a requester

1. Open **New job**, then upload a CSV, paste text or choose **Use sample**.
2. Connect MetaMask and select your providers.
3. Check the deposit and payment terms in **Review job**, then fund it.
4. Close the page if you like, because the server checks the work. **My jobs** brings you back to it.
5. Search or export the results, and settle **before the deadline**.

If your wallet closes before the app sees the confirmation, reopen the job or use **Check status** to recover it.

### Testing on one computer

- **One wallet:** start sharing, then create a job in the same tab and select your own wallet.
- **Two wallets:** open `http://127.0.0.1:3000` for one and `http://localhost:3000` for the other. Each address keeps its
  own sign-in.

## Deploy to Sepolia

Choose one of two ways to deploy the escrow.

<details>
<summary><b>Option A: deploy from MetaMask</b></summary>

<br>

Leave `NEXT_PUBLIC_ESCROW_ADDRESS` empty and install both sets of dependencies, then run:

```bash
npm --prefix contracts run compile
npm run build
IDLEWARE_ESCROW_SETUP=1 npm start
```

Open <http://localhost:3000/setup>, connect MetaMask and approve the deployment. You need Sepolia test ETH for gas.
You can also verify an existing deployment transaction from the same wallet.

- The server checks the sender, creation code and deployed bytecode before it saves the address in SQLite.
- If confirmation takes too long, retry with the same transaction hash.
- Setup locks after the first successful deployment. Keep the database when you restart.

> **Warning:** Enable setup only on a server bound to your own machine. Restart without `IDLEWARE_ESCROW_SETUP` before
> you share the app.

</details>

<details>
<summary><b>Option B: deploy with Hardhat</b></summary>

<br>

Use a dedicated test account. Provide `DEPLOYER_PRIVATE_KEY`, and optionally `SEPOLIA_RPC_URL`, through your secret
manager.

```bash
npm --prefix contracts run deploy:sepolia
```

Set `NEXT_PUBLIC_CHAIN_ID=11155111`, `NEXT_PUBLIC_ESCROW_ADDRESS` and, if needed, `RPC_URL`. Then rebuild the app.

</details>

### Share it with other people

Other devices need **HTTPS**, because WebGPU, `crypto.randomUUID` and secure cookies do not work on
`http://<your-ip>:3000`. Use a TLS reverse proxy or a tunnel:

```bash
cloudflared tunnel --url http://localhost:3000
```

Set `PUBLIC_HOST` if the proxy rewrites the `Host` header, and use `CLASS_POOL` to limit who can provide. The app needs
one persistent Node.js server, so it does not suit serverless hosting.

## Configuration

Copy what you need from [`.env.example`](.env.example) into `.env.local`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CHAIN_ID` | `11155111` | `11155111` for Sepolia or `31337` for local Hardhat |
| `NEXT_PUBLIC_ESCROW_ADDRESS` | empty | Escrow address. Leave empty to use MetaMask setup. |
| `RPC_URL` | chain default | RPC the server uses to verify transactions |
| `MIN_CONFIRMATIONS` | `1` | Confirmations required before funding is accepted |
| `CLASS_POOL` | empty | Comma-separated provider wallets. Empty allows any qualified wallet. |
| `DATABASE_PATH` | `./var/idleware.db` | SQLite file |
| `PUBLIC_HOST` | request host | Host that login messages are bound to |
| `HF_CACHE_DIR` | `./.cache/hf` | Model cache on the server |

> [!IMPORTANT]
> `NEXT_PUBLIC_*` values are compiled into the browser bundle. Keep secrets out of them, and rebuild after a change.

## Architecture

One Next.js app, one persistent Node.js server with SQLite and one Solidity contract.

### Project structure

```text
contracts/          Escrow contract, deployment scripts and tests
public/data/        60 sample course descriptions and 5 evaluation queries
src/app/            Pages, with API routes in src/app/api/
src/components/     Shared interface and session state
src/lib/client/     Browser code: wallet, embeddings, provider loop and search
src/lib/server/     Server code: jobs, scheduling, checks and settlement
tests/              Server tests
```

<details>
<summary><b>Key files</b></summary>

<br>

| File | Responsibility |
| --- | --- |
| [`EmbeddingEscrow.sol`](contracts/contracts/EmbeddingEscrow.sol) | `fundJob`, `settle`, `refundExpired` and `withdraw` |
| [`scheduler.ts`](src/lib/server/scheduler.ts) | Leases, result checks, verdicts, retries and quarantine |
| [`spot-check.ts`](src/lib/server/spot-check.ts) | Recomputes one random passage per batch on the server's CPU |
| [`jobs.ts`](src/lib/server/jobs.ts) | Drafts, quotes, funding, receipts and refunds |
| [`job-queries.ts`](src/lib/server/job-queries.ts) | Job history, progress and ordered output |
| [`providers.ts`](src/lib/server/providers.ts) | Qualification, readiness and the class pool |
| [`auth.ts`](src/lib/server/auth.ts) | EIP-4361 login bound to site, chain, single-use nonce and expiry |
| [`evaluation.ts`](src/lib/server/evaluation.ts) | Saved benchmark scores |
| [`retention.ts`](src/lib/server/retention.ts) | Cleanup of old passages, drafts and login data |
| [`embedder.worker.ts`](src/lib/client/embedder.worker.ts) | Transformers.js in a Web Worker, on WebGPU or WebAssembly |
| [`provider.ts`](src/lib/client/provider.ts) | Provider loop: qualify, lease, embed, submit and renew |

</details>

### API

Apart from the sign-in routes, requests use the wallet session cookie.

<details>
<summary><b>Sign-in and setup</b></summary>

<br>

| Endpoint | Purpose |
| --- | --- |
| `POST /api/auth/nonce` | Create a login challenge |
| `POST /api/auth/verify` | Verify the signed EIP-4361 message and start a session |
| `GET /api/auth/me` | Return the current wallet and escrow address |
| `POST /api/auth/logout` | End the session |
| `POST /api/escrow/setup` | Save a verified MetaMask deployment, when setup is enabled |

</details>

<details>
<summary><b>Jobs</b></summary>

<br>

| Endpoint | Purpose |
| --- | --- |
| `GET /api/jobs` | List your jobs |
| `POST /api/jobs` | Validate passages and settings, then return a draft with an exact quote |
| `GET /api/jobs/{id}` | Progress, retries, accepted counts, spot-check log and settlement state |
| `POST /api/jobs/{id}/fund` | Verify the `JobFunded` event against the draft. Each event works once. |
| `GET /api/jobs/{id}/output` | Accepted embeddings in input order, with missing rows marked |
| `POST /api/jobs/{id}/receipt` | Finish pending checks, freeze the job and build the receipt |
| `POST /api/jobs/{id}/settle` | Record the `JobSettled` event |
| `POST /api/jobs/{id}/refund` | Record the `JobRefunded` event |

</details>

<details>
<summary><b>Providers and work</b></summary>

<br>

| Endpoint | Purpose |
| --- | --- |
| `GET /api/providers` | List providers that are ready |
| `GET /api/providers/me` | Your provider status and contributions |
| `POST /api/providers/qualify` | Compare test embeddings with the server's reference |
| `POST /api/providers/heartbeat` | Report ready, paused or offline |
| `POST /api/lease` | Get up to 16 passages. One active batch per provider. |
| `POST /api/lease/renew` | Extend the 60-second lease. The worker renews every 15 seconds. |
| `POST /api/result` | Submit a batch for its spot check. Late results get `410`. |

`POST /api/result` accepts a batch only from the active lease owner. It requires every row ID exactly once, 384 finite
values per passage and a vector norm between 0.99 and 1.01. A passing batch credits each row once.

</details>

<details>
<summary><b>Evaluation</b></summary>

<br>

| Endpoint | Purpose |
| --- | --- |
| `GET /api/eval` | List your saved runs |
| `POST /api/eval` | Save a run |
| `DELETE /api/eval?id={id}` | Delete a run |

</details>

## Privacy and data

> [!CAUTION]
> Use public passages and non-sensitive row IDs. Providers receive the text in their batches and can keep copies.

| Who | What they receive |
| --- | --- |
| **Coordinator** | Wallet login, passages, accepted embeddings and provider performance |
| **Selected providers** | Text and row IDs in their assigned batches |
| **Sepolia** | Wallet addresses, amounts, job IDs, deadlines, counts and hashes. No text or embeddings. |
| **Hugging Face and jsDelivr** | Requests for model and runtime files |
| **RPC provider** | Blockchain requests from MetaMask and the coordinator |

**Retention.** The coordinator clears passage text, titles and embeddings 24 hours after settlement or the deadline,
whichever comes first. It removes unfunded drafts after 24 hours. Cleanup runs at startup and every five minutes.

**What stays.** Job metadata, row IDs, receipts, provider records and saved evaluations can persist. Cleanup does not
reach backups, exports or copies held by providers.

## Testing

| Command | Covers |
| --- | --- |
| `npm test` | Leasing, recovery, validation, spot checks, settlement, cleanup and login |
| `npm run contracts:test` | Escrow: invalid settlement, repeated withdrawal, reentry, failed transfers and expiry |
| `npm run typecheck` | TypeScript types |

<details>
<summary><b>Demo and evaluation walkthrough</b></summary>

<br>

1. **Calibrate.** Open `/calibrate` in each browser. It compares CPU and GPU results on 50 known passages. The similarity
   threshold is fixed at 0.99 in [`config.ts`](src/lib/config.ts).
2. **Run two providers.** Start sharing on two laptops, then fund a job of about 500 passages with both selected.
3. **Show recovery.** Close one provider's tab mid-batch. After 60 seconds its rows return to the queue and the other
   provider finishes them.
4. **Show a late result.** Turn off a provider's Wi-Fi mid-batch for over a minute. When it reconnects, its result is
   rejected with `410`.
5. **Settle.** Search the index, settle the job, withdraw the credit and keep the Etherscan links.
6. **Evaluate.** Open `/eval` and run the local baseline with five warm runs per backend. For remote runs, label the job
   `remote-gpu` or `mixed`. Then use **Run queries** and **Record run** five times each, under
   **Output → Verification and evaluation**.

The evaluation table reports median completion time, median cold start, retries and how many of the five queries find a
relevant course in the top five.

</details>

## Limits

These are known trade-offs in the first release.

| Limit | What it means |
| --- | --- |
| **Sampled checks** | One check per 16-passage batch catches a single bad passage 6.25% of the time. Use **Run full comparison** when every row matters. |
| **No hardware proof** | A check cannot prove which device did the work. |
| **Trusted coordinator** | Everyone relies on the server to run the checks honestly. |
| **Trusted requester** | The contract checks the arithmetic, but accepts the counts the requester submits. |
| **Expired jobs** | A requester who never settles can recover the deposit and leave providers unpaid. |
| **Early export** | Accepted embeddings can be exported before settlement. |
| **Early settlement** | Settling stops the job. Rows still pending or computing are not paid. |

Not built yet: a general-purpose proxy, developer API keys and WebSockets.
