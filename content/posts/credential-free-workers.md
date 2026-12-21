+++
title = "Your AI Agent Worker Shouldn't Have Your API Keys"
description = "An architectural pattern for safely running untrusted agent code: credential-free workers, signed cross-process RPC, per-job AEAD-bound secret envelopes."
date = 2026-05-25
updated = 2026-12-21
# The address this post had before the site moved to Zola. It still works.
aliases = ["posts/credential-free-workers.html"]

[extra]
tag = "Architecture"
title_lines = ["Your AI Agent Worker", "Shouldn't Have Your API Keys"]
hero = "images/credential-free-workers.png"
hero_alt = "Credential-free agent worker architecture"
# The id feed readers already hold for this post. New posts do not set it.
guid = "https://blog.evanhelbig.com/posts/credential-free-workers.html"
+++

<p class="lede">An architectural pattern for safely running untrusted agent code: credential-free workers, signed cross-process RPC, per-job AEAD-bound secret envelopes.</p>

{% <callout title="REVISED DECEMBER 2026" variant="note"> %}
First published in May 2026. Since then the project was renamed from Talos to Argix, its runtime was published as [a repository of its own](https://github.com/ehelbig1/argix-runtime), and the "obvious next step" this post ended on — a key per worker, and data calls authorized against a live job instead of a valid signature alone — was built. I have revised the text so it describes the code as it is now, and I say so wherever the May design was different. Two things I wrote in May were wrong or too strong and are corrected in place: the replay cache's rotation interval, and the word "cryptographically" in the data-egress claim.
{% </callout> %}

Most AI agent runtimes will leak every credential they hold the moment they're compromised. This isn't a vulnerability in any specific implementation — it's a property of the architecture every popular runtime has converged on. And as agents increasingly come from vendor marketplaces, third-party catalogs, customer uploads, MCP-resolved tools, and LLM-generated code, that property is becoming the wrong default.

I've been sitting with this question for the last year while building [Argix](https://github.com/ehelbig1/argix-runtime) — called Talos when this post first went up — an agent execution runtime: *what if the worker process couldn't see the credential at all?*

It turns out the answer is a stack of four architectural decisions that compose into a single property: the worker is a sandboxed executor with no standing access to user credentials or user data. Standing credential access gets replaced by per-job, cryptographically-bound secret envelopes. The blast radius for your users' credentials collapses from "every credential the worker holds" to "the secrets in the in-flight jobs" — modulo the key material a worker still has to hold, which I'll account for honestly at the end.

This post walks through each of the four pieces, what bug class each one closes, and what each one costs.

## The current model and why it's breaking

In LangGraph, CrewAI, in-process Python agent SDKs, and most Temporal worker patterns I've seen, the worker process is treated as a trusted boundary. Credentials get loaded into the worker on startup (or fetched once per session) and held in plaintext memory for the lifetime of the run. The worker uses them when the agent decides it needs to make an API call. The agent code, the worker code, and the credential store are all in the same trust domain.

This was a reasonable model when "the agent" meant "code I wrote, running on my infrastructure, with my credentials." It stops being reasonable in several increasingly-common situations:

- **Vendor tool marketplaces and MCP server hosting.** Pulling in third-party tool integrations means running code you didn't write near your credentials — and the hosting layer itself becomes a target. In June 2025 researchers at GitGuardian found a path-traversal flaw in the build step of Smithery, then a host for MCP servers. It leaked a token for the hosting account behind more than 3,000 servers — enough to run code on any of them and read the API keys their clients sent. Smithery fixed it within days of the report, and [the write-up](https://blog.gitguardian.com/breaking-mcp-server-hosting/) says no evidence of exploitation was found.
- **Customer-uploaded modules.** Multi-tenant agent platforms let customers ship their own automation logic. Customer code runs in your worker, alongside your platform secrets.
- **LLM-generated code.** Increasingly, agent steps include "write a Rust/Python function that does X" and then executing it. The LLM doesn't have an opinion about which credentials it's allowed to see.
- **MCP-resolved tools.** When an MCP server returns a tool that calls an external API, the worker running that tool needs the API credentials.
- **Vulnerable dependencies.** Even fully first-party agent code pulls in dozens of crates. A CVE in any one of them is a compromise of the worker process.

A single compromise in any of these scenarios — prompt-injection escape, dependency CVE, sibling-tenant memory read, the agent code itself being malicious — leaks every credential the worker was holding for the duration of the breach. The blast radius is bounded by the credential set the worker had standing access to. In current architectures, that set is "everything the agent might possibly need" — which, for a multi-integration agent, is dozens of long-lived secrets.

That's the model I wanted to break.

## Piece 1: The controller owns every secret

The starting move is obvious in hindsight: the worker process gets zero standing access to user-plane secrets. No API key, no DB password, no OAuth token. The controller process owns every secret.

(This piece describes the controller I run. It is not in the public repository, which carries a small reference controller that keeps its record in memory.) In production the master KEK lives in HashiCorp Vault transit, accessed by short-lived, auto-renewing tokens — the controller asks Vault to wrap and unwrap data keys rather than holding the master key itself. One honest caveat worth stating plainly: during the migration window where stored rows are still being re-wrapped from an older env-provided master key onto Vault, that legacy key stays loaded in process memory for backward-compatible reads. A single config flag (`KEK_DISABLE_LEGACY=true`) drops it entirely once the re-wrap soak completes. The end state is a controller whose process memory never contains the master key; the transition state still holds it, by design, so reads of not-yet-migrated rows don't fail.

If you stop there, you have a worker that can't do anything useful. It needs *some* secret to make any external call. The standard mistake is to give it a long-lived "service account" with wide grants and call this "credential isolation." It isn't. You just renamed the problem and made the credentials less obvious.

The actual move is to never give the worker long-lived user credentials at all. Every user-secret access is per-job, cryptographically bound to the specific job, and reclaimed when the job ends.

That requires three more pieces.

## Piece 2: Per-job secret envelopes with AEAD context-binding

When the controller dispatches a job to a worker, it resolves the secrets this specific module is entitled to — keyed on the module, not the union of everything the agent might touch. The set is the paths the module's `allowed_secrets` grant names (a `vault://` reference in a node's config is resolved only if that grant admits it), plus, for tier-2 actors only, the LLM-provider keys the host's own `llm::*` functions use.

How that set reaches the worker is the part of this post that has changed most since May, so here are both designs.

### The May design, now the development posture

The controller serializes the map and encrypts it with AES-256-GCM under a fresh random 96-bit nonce. The resulting `{ ciphertext, nonce }` envelope rides inside the `JobRequest`, whose signature binds `sha256(ciphertext)` alongside the job id and the execution id.

In May the AEAD key was the pre-shared `WORKER_SHARED_KEY` itself — the same 32 bytes that signed the RPCs in Piece 3. I called that a deliberate simplicity tradeoff at the time. It is gone: the key is now an HKDF-SHA256 subkey of the shared key with the job's context folded in, so each job's envelope has its own AES key, and the encryption key is no longer the signing key.

```rust
// argix-workflow-job-protocol/src/encrypted_secrets.rs
// The AES-GCM key is an HKDF subkey of the root, never the raw
// root (which is also the HMAC signing key).
let aead_key = zeroize::Zeroizing::new(envelope_seal_key(key, aad));
```

That context is also the AEAD's additional authenticated data, and the non-obvious bit is which id it is: the workflow execution id, not the job id. The worker opens the envelope with the same bytes:

```rust
// worker/src/job_execution.rs
match req
    .encrypted_secrets
    .decrypt_with_ring(&shared_key, req.workflow_execution_id.as_bytes())
```

An envelope lifted from one execution does not open in another: the key and the tag both come from the execution it was sealed for, and decryption fails closed, with no plaintext leak. Tampering generally is caught one layer up, by the job's signature over `sha256(ciphertext)`.

What the binding does *not* do is keep the envelope from another holder of the shared key. Every worker in this posture holds that key, so any of them can derive the subkey for any job it can read off the bus. In May I described the execution binding as "the part that still holds if the signing key is compromised." That was too generous: with one shared key, whoever has it can open the envelope. Which is the reason for the second design.

### The current design, for anything but one machine

Secrets do not travel with the job at all. The job names the paths and carries no values. The worker that picks the job up *claims* them: it makes a fresh X25519 key pair for that one execution, signs the claim with its own Ed25519 identity key, and sends it to the controller. The controller checks who signed, makes an ephemeral key of its own, and seals the values to the pair:

```text
// argix-workflow-job-protocol/src/envelope_seal.rs
shared:  ss  = X25519(esk_c, epk_w) == X25519(esk_w, epk_c)
         key = HKDF-SHA256(ikm=ss, salt=exec_id, info=b"talos/envelope-seal/v3-ecies")
         aad = exec_id || len(worker_id) || worker_id || epk_w
         ct  = AES-256-GCM(key, random-96-bit-nonce, plaintext=secrets_json, aad)
```

Ed25519 says *who* is asking; X25519 keeps the answer private. Both ends contribute an ephemeral key, so a later compromise of either long-term identity key does not open a sealed envelope captured earlier. The AAD binds the ciphertext to the execution, the worker and the worker's ephemeral key, so it cannot be replayed against a different claim. The secrets are handed out once, and from then on the job's data calls and its result are taken only from the worker that claimed them. A worker that never picked the job up has nothing to open and nothing it can ask for.

There's a defense-in-depth wrinkle worth calling out. For high-sensitivity actors (Argix calls them "tier-1" — actors handling regulated content like medical, financial, or internal company data), the controller-side dispatch path skips the LLM-provider key prefetch entirely. Tier-1 jobs never have an Anthropic or OpenAI key in their secrets at all, not even in encrypted form. A worker can only be handed what the controller resolved; if it never resolved external LLM keys, no amount of worker-side compromise can produce them. The worker-side enforcement surfaces (described below) are a separate layer — defense in depth, not defense in trust.

## Piece 3: Signed cross-process RPC

Sealed secrets are useless if an attacker can forge a `JobRequest` to ask the controller for more, or forge a `JobResult` to corrupt the audit log. So every cross-process message between worker and controller is signed, and every signature is checked alongside three more layers before any business logic runs: a freshness window, a constant-time compare, and a replay (nonce) cache.

*Who* signs has changed since May. Then, everything was HMAC-SHA256 under the one shared key. That is now the development posture. The posture meant for real deployments uses a key pair per process: the controller signs jobs with an Ed25519 key no worker holds, and each worker signs its data calls, its secret claims and its results with its own. The controller holds only the workers' public keys, so a worker that is taken over can sign as itself and as nobody else. The layers around the signature are the same in both postures.

From [`argix-rpc-protocol/src/rpc_auth.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-rpc-protocol/src/rpc_auth.rs):

```rust
pub const PAST_WINDOW_MS: i64 = 60_000;
pub const FUTURE_WINDOW_MS: i64 = 5_000;
```

**Asymmetric freshness window**: 60 seconds of past tolerance (`PAST_WINDOW_MS`, for legitimate latency, queueing, GC pauses), 5 seconds of future tolerance (`FUTURE_WINDOW_MS`, clock skew only — nobody should be sending requests dated in the future on purpose). A symmetric window doubles the effective replay window for free. The asymmetry costs nothing and tightens the surface. (A job gets a longer past window: five minutes.)

**Two-generation rotating nonce cache**: the cache is an `ArcSwap<DashMap>` pair — a current generation plus a previous generation — rotated every `PAST_WINDOW_MS`. Picking `ArcSwap` + sharded `DashMap` over a single `Mutex<HashMap>` matters more than it sounds: a global mutex held across the whole lookup-and-insert would serialize every RPC across every signed-subject subscriber under contention. With multiple subscribers handling thousands of RPCs/second each in some workloads, that mutex is the bottleneck. Here there's no global lock on the hot path: a read is an atomic `ArcSwap` pointer load, a write takes only a per-shard `DashMap` lock, and the one shared mutex is a tiny one guarding the rotation clock (just long enough to read an `Instant::elapsed()`), not the cache data itself.

**A correction.** In May this paragraph said the generations rotated every `PAST_WINDOW_MS / 2`, and so did the code. That was a bug. A nonce recorded just before a rotation was dropped about 30 seconds later, while the freshness check went on accepting its request for 60 — a band of roughly 30 seconds in which a captured request could be replayed. The fix was to keep each generation for the full window, so an entry now lives between 60 and 120 seconds: never less than the time its request stays fresh. Stated generally: a replay cache has to remember a nonce at least as long as the freshness check will accept the message.

The cache is per process. Where more than one process checks the same messages there is also a shared replay record in Redis, and the hardened profile refuses to start without one.

{% <callout title="PRO-TIP: ROTATION ORDER IS LOAD-BEARING"> %}
You must *not* swap `current` to a fresh empty map first and then move the old `current` into `previous` — between those two atomic stores there's a window where a key that was just in `current` is in neither map, which is enough to admit a replay. The correct order is to promote `current` into `previous` first (briefly both pointers reference the same map, which is fine — a reader checking "current OR previous" still finds the key), and only then install the fresh empty `current`. At every instant during rotation, every live nonce is visible from at least one pointer.
{% </callout> %}

**Constant-time MAC comparison** on the HMAC path: `subtle::ConstantTimeEq`, not `==`. The key can be mid-rotation, so the check runs against every key in the ring and never stops early:

```rust
// argix-rpc-protocol/src/rpc_auth.rs
for key in &ring.verify {
    // ...compute `expected` under this key...
    matched |= expected.as_slice().ct_eq(signature).unwrap_u8();
}
matched == 1
```

The bug here is subtle and worth understanding: a fast-path `==` on byte slices returns false on the first mismatching byte, leaking timing information about the prefix of the correct MAC. An attacker who can send forged signatures and measure round-trip time can recover the correct MAC byte-by-byte over many requests. Constant-time comparison takes the same wall time regardless of where the mismatch occurs. (An Ed25519 check has no secret on the verifying side to leak this way, which is one more argument for the per-worker path.)

### The sequence is the part people describe wrong

Here's the ordering, and it's worth getting exactly right because the security argument depends on it. First, each request type's own `verify()`:

```rust
// argix-rpc-protocol/src/memory_rpc.rs
// verify(): freshness, structural caps, then the signature.
// It deliberately does NOT touch the nonce cache.
pub fn verify(&self) -> Result<(), rpc_auth::VerifyFailure> {
    if !rpc_auth::verify_freshness(self.timestamp_ms) {
        return Err(VerifyFailure::Stale);
    }
    // ...structural caps...
    let body = sign_body_bytes(&self.op, self.timestamp_ms, self.dispatch.as_ref());
    rpc_auth::verify_rpc(
        SUBJECT_NAME, self.actor_id, &self.nonce, &body,
        &self.worker_id, &self.signature, self.crypto_scheme,
    )
}
```

Then, and only for a request that verified, the nonce cache. In May that second gate was a line in each subscriber: `if req.verify() && check_and_record_nonce(...)`. An ordering that every call site has to get right is an ordering somebody eventually gets wrong, so it now has one home, [`argix-rpc-gates/src/admission.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-rpc-gates/src/admission.rs): the raw size, the parse, `verify()`, the nonce's shape, the shared replay record, and last the local cache — the step that records the nonce. The function returns an `Admitted<T>`, and it is that type's only constructor, so code that takes one cannot be handed a request that skipped or reordered a step.

So it's freshness and signature first, then the nonce cache — not "check the nonce, then verify the signature." The nonce cache is never touched until the signature has been verified. That ordering is the whole point: an attacker flooding the endpoint with garbage signatures can't fill the cache with junk entries (which would either DoS legitimate traffic by filling the cache, or pre-poison it against a nonce the attacker expects a victim to use). Those forged requests are rejected at `verify()` and never reach the cache at all.

And the nonce check is not a lookup followed by a later insert — it's a single atomic operation:

```rust
use dashmap::mapref::entry::Entry;
let admitted = match current.entry(key) {
    Entry::Occupied(_) => false,        // nonce already seen → reject
    Entry::Vacant(v) => { v.insert(()); true }
};
```

Because the check and the insert happen under the same per-shard entry lock, two concurrent requests carrying the same nonce can't both observe "absent" and both succeed — exactly one wins, the other sees `Occupied` and is rejected. (An earlier `contains_key` + `insert` version of this had a TOCTOU gap; the `entry()` form closes it.)

### A valid signature is not enough

In May the story stopped there: a subscriber served any request with a valid signature, a fresh timestamp and an unused nonce. Since every worker held the one key, any worker could read or write any actor's memory. I listed that as the load-bearing exception at the end of this post. It no longer holds. After admission two more gates run, and both read the controller's own record, not anything the request claims ([`dispatch_binding.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-rpc-gates/src/dispatch_binding.rs), [`write_ceiling.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-rpc-gates/src/write_ceiling.rs)):

- **The call must name a job.** A data call carries, under its signature, the job it is made for. It is served only while the controller's record shows that job running, for the actor the call names, with the actor active — and, once the job's secrets have been claimed, only when the signer is the worker that claimed them.
- **The controller checks a write against the actor's ceiling itself.** A read-only actor's write is refused there, whatever the worker's own check did. A signature proves who sent a request, not that the sender ran a gate.

A worker with no job for an actor gets nothing of that actor's. A worker with a job gets that job's actor, for as long as the job runs.

### One signed message, exactly one cache write

There's a related subtlety I learned the hard way, and it lives one layer up — in the signed job protocol (`argix-workflow-job-protocol`), not the RPC-auth layer above. Its message types — `JobResult` is the one that bit me — share a process-local nonce cache (`JOB_NONCE_CACHE`), and here the cache insert is folded into `verify()`. So each type ships two methods:

```rust
// argix-workflow-job-protocol/src/lib.rs — JobResult
pub fn verify(&self, key: &[u8], max_age_secs: u64) -> Result<(), String>;            // inserts into JOB_NONCE_CACHE
pub fn verify_no_replay(&self, key: &[u8], max_age_secs: u64) -> Result<u64, String>; // no cache write
```

(Each has an Ed25519 twin for the per-worker path, `verify_dispatch` and `verify_no_replay_dispatch`, with the same split.)

The reason: if you have a primary consumer for a signed result (the controller's `JobResult` handler) and a passive observer (an audit subscriber, a metrics emitter, a Prometheus exporter), and both call `verify()`, the second one always fails. The second consumer finds the nonce already in the cache — inserted by the first consumer's verification — and rejects the message as a replay. This was a real, self-inflicted regression I hit during development (the comments in the code still call it the r300 incident): every job result started failing the moment a second consumer subscribed.

The fix is the split. Passive observers — anything whose only side effect is an idempotent DB write, an audit append, a metrics tick — use `verify_no_replay()` and skip the cache entirely. The single primary consumer keeps `verify()`. The invariant is "exactly one cache write per signed message," and you get it by branching the publish (the worker single-publishes each result to one subject — reply inbox or global audit topic, never both) and by using the right verify method on each side. Add both methods together the moment you introduce a new signed message type — the prophylactic cost is trivial, the regression is total. The choice has since become a type as well: a `Verifier` enum makes a caller say which role it has, so the decision is no longer carried by a method name someone can copy into the wrong place.

Note the two layers get there differently. The memory/graph/database/state RPC types in `rpc_auth.rs` keep verification and nonce-recording as separate calls (the admission function calls `verify()`, then `check_and_record_nonce()`), so there's naturally one cache-mutation point. The job-result types fold the insert into `verify()`, so they need `verify_no_replay()` to give observers a cache-free path. Same guarantee — exactly one cache write per message — reached from opposite directions.

## Piece 4: The worker sees opaque handles, not secrets

The final piece is what the worker hands to the guest module once it holds the job's secrets. `get-secret` never returns the secret to any module, tier-1 or tier-2: it returns an opaque `u64` handle into a host-side slot, and the plaintext never crosses the WASM boundary. When the guest needs to use the secret, it asks the host to perform the operation on its behalf — `hmac-sign(handle, data)`, `fetch-with-bearer(handle, request)`, `fetch-with-header(handle, name, request)` — and the host injects the plaintext only inside its own address space, for the duration of that one call. (The single exception, `expose-secret`, is the audited tier-2 escape hatch described below — and it's denied by default.)

Slots carry a TTL (300s by default). When it expires, the slot fails closed: the secrets-interface operations (`hmac-sign`, `expose-secret`) return `expired`, and the HTTP convenience wrappers (`fetch-with-bearer`, `fetch-with-header`) surface a generic network error since their result type has no `expired` variant. This is a rotation boundary: if an operator rotates a secret, slots holding the old plaintext can't outlive the rotation window. The TTL also bounds the "lifetime of decrypted material in host RAM" for very-long-running modules. Modules that want to minimize that window further can call `release-slot(handle)` explicitly the moment they're done with it.

**Explicit tier-2 escape hatch with audit.** The interface includes one function, `expose-secret(handle, reason)`, that *does* return the plaintext to the guest. It exists for legitimate cases that don't map to tier-1 host primitives. Every call to it: (a) is logged at WARN level with the `reason` string and the execution context, (b) is rate-limited — at most 10 calls per execution (returns `ratelimited` after) and a global 100 calls per user per day across all executions, and (c) marks the execution trace as containing tier-2 exposure. It's an opt-in, audited, bounded break-glass — not a default path. The permission to call it is a flag that travels under the job's signature, so a worker cannot switch it on for itself. The reference controller never sets it, and in the controller I run it is off on every dispatch path today; turning it on for a specific module would be a deliberate operator action with an audit trail attached.

This closes a class of bugs responsible for a non-trivial fraction of real-world secret leaks: the module accidentally (or maliciously) logs the secret, returns it as part of an error message, exfiltrates it via a panic string, or stores it in module-local state that later gets serialized into the job's output payload. DLP redaction catches some of these as a backstop, but you don't want to be *relying* on regex pattern-matching to catch a leaked Anthropic key — you want the key to have never been in guest memory in the first place.

There's an additional invariant the worker enforces: the per-module `allowed_secrets` allowlist AND a host-reserved deny-list both gate every `get-secret` call. The deny-list blocks the canonical LLM-provider key paths — `anthropic/api_key`, `openai/api_key`, `gemini/api_key` — whatever the grant says. These keys are reserved for the `llm::*` host functions and must not be resolvable from guest code under any allowlist. (These three exact paths are the ones the host uses itself. A provider key an operator stores under some other path is not caught by this exact-match gate; what bounds it is the rule about destinations, below.)

In May the example here was a module that declared `allowed_secrets: ["*"]`. That wildcard has since been removed: a `*` now grants nothing. A grant is a path, and covers the paths beneath it.

The allowlist matcher (`vault_path_permitted`) lives in one place — [`argix-workflow-job-protocol/src/vault_paths.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-workflow-job-protocol/src/vault_paths.rs) — and is used by both the controller (to validate a module when it is installed) and the worker (for runtime enforcement in `check_secret_allowlist`). So a module that violates the rule fails at install, and even if it somehow slipped past install, it fails again at runtime.

**A secret has a destination.** This is new since May, and it closes the gap a handle leaves open: a module that cannot read a key can still ask the host to send it somewhere. A `vault://` reference is now filled in only for a request whose host the module's `allowed_hosts` *names* — a `*` entry names nothing — and only in a header or a JSON body, never in a URL. A module's own `Host` header is refused too, because the allowlist is decided on the URL, and a `Host` header could name a different site to the server that answers. That last hole was found by the first outside review of the public code.

The cost: you can't do arbitrary operations on the secret in guest code. You can't, for example, compute an HMAC of a request body using a vault-stored signing key by reading the key into guest memory and running `hmac::sign(key, body)`. You have to ask the host to do it via `hmac-sign(handle, data)`. In practice the host primitives — `hmac-sign`, `fetch-with-bearer`, `fetch-with-header`, plus the `vault://` config-injection path — cover the cases that matter. The few cases that don't fit cleanly are usually a sign that the module is trying to do something it probably shouldn't, and the audited tier-2 escape hatch is the right way to handle the genuine exceptions.

## What this composes to

Concretely, for user credentials: a worker compromise (prompt-injection escape, sibling-tenant memory read, vulnerable dep, malicious module, AI-generated code with a bug) gives the attacker the user secrets in the jobs the worker is actively running at the moment of compromise — the API keys, OAuth tokens, and vault values that were decrypted into the live job(s). Not "all secrets for that user." Not "all secrets the worker has ever decrypted." Just the in-flight set: the secrets of the jobs it has picked up and not yet finished. When the worker restarts or the job completes, the decrypted plaintext is zeroized and gone — nothing user-credential-shaped remains standing, because no user credential was ever standing.

In May this section had a load-bearing exception. The worker held `WORKER_SHARED_KEY`; the same bytes signed its RPCs and opened every envelope; and the RPC subscribers authorized on a valid signature alone. So a fully compromised worker could read or write any actor's memory and open any envelope it could capture. I called per-worker keys plus per-actor RPC authorization "the obvious next step." They are built, and that changes the accounting.

In the per-worker posture a worker holds its broker login, its own Ed25519 signing key, and the key it seals its checkpoints and cached results with. Taken over, it can do everything about its own jobs: read their inputs and granted secrets, read and (within the ceiling) write their actors' memory while they run, and report whatever output, failure or fuel figure it likes. The controller checks who signed a result; it cannot check that the module ran. What it can no longer do is the May list. It cannot sign as another worker, cannot make a request for an actor it has no job for, cannot open secrets another worker claimed, and cannot send jobs of its own making, because a job needs the controller's key.

It is still not zero-trust, and the residue is specific:

- A job granted no secret is claimed by nobody, so while it runs any listed worker is served its actor's memory.
- A gate's "yes" is remembered for two seconds, so a data call can be served that long after its job ends.
- Only a job's secrets are encrypted on the bus. Inputs, results and the answers to data calls are readable by whoever can subscribe.
- The shared-key posture still exists, for development on one machine. There, everything I wrote in May is still true: any worker can sign as any other.

The public repository's [threat model](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/threat-model.md) and [limits](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/limits.md) pages carry the full list. Where this post and those pages disagree, believe them.

To be precise about what "credential-free" does and doesn't mean: it's the user-data plane that's free of standing secrets. The worker still legitimately holds deployment-level material: the signing key and broker login above, an AOT-cache signing key (`ARGIX_AOT_HMAC_KEY`), an audit-log signing key (`ARGIX_AUDIT_SIGNING_KEY`), metrics-endpoint auth tokens (`METRICS_AUTH_TOKENS`), and — only if an operator puts them in its environment — one mail API key and one object-storage identity, shared by every module that sends mail or stores objects. None of those are user credentials, and none of them are per-tenant. The claim the architecture makes is narrower and stronger than "the worker holds nothing": it's that no user-plane credential is ever standing in the worker — no API key, no OAuth token, no DB password, no per-user secret of any kind.

So the precise blast-radius statement is this: the architecture removes standing user credentials from the worker — the thing that used to be "dozens of long-lived third-party secrets" — and replaces them with secrets claimed per job, scoped to the in-flight set. It does not make the worker a zero-trust component. You can't have a signed channel between two processes without each end holding key material. What changed since May is the shape of that material. Then it was one symmetric key for the whole fleet: rotatable as a single key, but shared, so a forged request carried no identity but the fleet's. Now it is a private key per worker, so a compromise is attributable to one identity, ended by removing one public key, and worth only that worker's own jobs. The win is real, but it's "collapse the user-credential blast radius," not "nothing is recoverable."

This pattern also makes two adjacent properties cheap to add on top, which I think are the more interesting downstream consequences:

**Vendor module marketplaces become tractable.** When you can pull a WASM module from an OCI registry, verify its Sigstore signature against a pinned certificate identity, and run it in a sandbox where it can only see secrets the module's `allowed_secrets` declaration explicitly listed at install time, you can run a marketplace where module authors are mutually distrustful. The module can't see the user's other module secrets (different `allowed_secrets`). The module can't reach back to the controller via an unsigned channel (the signing keys aren't in the module's address space). The module's blast radius is bounded by its own declaration, not by what the worker happens to have lying around. That bound has an edge worth stating: a host a module is permitted to call is a way out. The runtime decides *where* a module may send things, not *what*, so a module granted one host can send that host its input and any secret granted for it. Grant exact hosts, and a secret only beside the one host it is for.

**Per-actor data-egress policy becomes enforceable.** Each actor carries a `max_llm_tier` value (tier-1 = local models only, tier-2 = external LLM providers allowed). The tier is bound into the job's signature, so an on-wire attacker can't downgrade a tier-1 actor's job to tier-2 by modifying the request in flight — the signature won't validate. For a tier-1 actor the worker refuses to resolve a provider key, refuses the providers' hosts on every outbound surface (single and batched fetch, GraphQL, webhooks, HTTP streaming) whatever `allowed_hosts` says, and refuses a local model server's cloud-served models.

In May I wrote that this makes "no external LLM provider sees this actor's data" *cryptographically* enforceable. That word claimed too much. What is cryptographic is that the ceiling can't be loosened in flight. The enforcement itself is a check in the host, with a stated edge: the provider list has four hosts, and a model behind any other host is stopped only by the module's `allowed_hosts`. It is still a far better position than a policy statement that gets violated when an engineer adds a "convenience" external-API integration: here the integration has to be granted, by host, on a module, and the grant is the thing you review.

## Prior art, and where the boundary sits

This isn't unprecedented, and it's worth being honest about that. Composio's "brokered credentials" model already keeps the secret away from the agent: a secure middle layer makes the API call on the agent's behalf, and — in their words — "the LLM never sees the token." That's the same core instinct.

The difference is *where the trust boundary sits* and *how much it covers*. Composio is an auth broker: it protects the token from the caller and brokers the request. As far as its public documentation shows, it does not put a per-tool grant — these hosts, these verbs, these named secrets — around the code that makes the call; that isn't the job it set out to do. The credential-free-worker model treats the executor itself as hostile, and credential isolation is only one of four composed controls: the code making the call is untrusted WASM, so it also runs in a capability-scoped sandbox, talks to the controller only over signed RPC, and is bound by a per-actor data-egress ceiling. Composio answers "the agent shouldn't hold the token." This answers "the agent shouldn't hold the token — and shouldn't be trusted with anything else, either." If your executor is your own code (or a vetted broker's), Composio's boundary is plenty. If your executor is code you didn't write, you want the deeper one.

One caution applies to both designs. Whatever holds the tokens is the target. Composio [disclosed in May 2026](https://composio.dev/blog/composio-may-2026-security-incident) that an attacker had reached its internal systems and compromised customer credentials. The controller in this design is that same concentration of secrets, which is why Piece 1 is about keeping the master key out of its memory, and why none of this is a reason to relax about the controller.

## What it costs

A few honest tradeoffs.

**Module ergonomics.** The opaque-handle pattern means guest module authors can't write `let api_key: String = env::var("ANTHROPIC_API_KEY").unwrap()`. They have to think about which host primitive they need (header? HMAC signing? basic auth?) and use the appropriate WIT-bound function. For the modules I've written from scratch, this has been a five-minute consideration. For library-style modules ported from existing ecosystems, it's a real re-architecting exercise — some existing crates assume direct credential access in ways that don't translate.

**Cross-process latency.** The signed-RPC pattern adds latency per call: a signature, a freshness check and a nonce-cache write. When I measured it in May, on the shared-key path, it sat in the low hundreds of microseconds per RPC under realistic load — fast enough to disappear next to an LLM round-trip, slow enough to matter for batch workloads with many small RPCs. Two things have changed since, and that figure has not been re-measured: signing no longer re-serializes a payload into a canonical form (the signature is over the exact bytes sent, which removed a cost and a way for an honest sender and receiver to disagree), and the per-worker path replaces the HMAC with an Ed25519 signature, which costs more to check. The secret claim also adds one round trip per job that has secrets. The mitigation is batching: push work into single signed envelopes where you can, so the per-RPC fixed cost is amortized across many operations. For the workloads I care about — agent steps that make a handful of external calls and a few memory reads — it sits comfortably in the noise next to the LLM round-trips themselves. (Measure your own; these numbers are from one deployment's hardware and traffic shape.)

**More keys to run.** A key pair per worker is more to operate than one shared secret: each worker has to be enrolled, its public key registered, and a taken-over one removed. The shared-key posture is still there because it is the easy one, and it is refused outside development for the same reason.

**Key material, not zero-trust.** As covered above: the worker still holds a signing key and a broker login (plus a handful of deployment-level keys), and it can do everything about its own jobs. This architecture is the right default — it removes the dozens-of-standing-user-credentials failure mode that every in-process runtime ships with — but it's a blast-radius reduction, not elimination. If your threat model demands that a single worker compromise reveal nothing at all, this doesn't give you that: the worker has to see the secrets of the job it is running.

## Where to look

The runtime is open source under MIT OR Apache-2.0 as [Argix Runtime](https://github.com/ehelbig1/argix-runtime): the worker, the WebAssembly host, the signed protocols, the gates, and a reference controller small enough to read. The controller I run it under — the Vault-backed secret store of Piece 1 and the workflow engine — is not in that repository. The links below are pinned to the 0.3.0 release, so they keep pointing at the code this post describes:

- [`docs/threat-model.md`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/threat-model.md) and [`docs/limits.md`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/limits.md) — what is defended and by which function, and what is not. Start here
- [`argix-rpc-protocol/src/rpc_auth.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-rpc-protocol/src/rpc_auth.rs) — signed RPC verification, two-generation nonce cache, asymmetric freshness window, constant-time MAC compare, the load-bearing rotation order, per-worker Ed25519 signing
- [`argix-rpc-gates/src/`](https://github.com/ehelbig1/argix-runtime/tree/v0.3.0/argix-rpc-gates/src) — the admission sequence, and the two gates that run after it: a data call must name a live job, and a write is held to the actor's ceiling
- [`argix-workflow-job-protocol/src/lib.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-workflow-job-protocol/src/lib.rs) — `JobRequest` / `JobResult` signing format and the `verify()` / `verify_no_replay()` split
- [`encrypted_secrets.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-workflow-job-protocol/src/encrypted_secrets.rs) and [`envelope_seal.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-workflow-job-protocol/src/envelope_seal.rs) — the per-job envelope of the development posture, and the claim-and-seal that replaced it
- [`argix-wasm-host/src/host/secrets.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-wasm-host/src/host/secrets.rs) and [`vault.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-wasm-host/src/host/vault.rs) — opaque-handle resolution, the audited `expose-secret`, the `check_secret_allowlist` allowlist + deny-list logic, and the rule about a secret's destination
- [`argix-capability-world/src/lib.rs`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/argix-capability-world/src/lib.rs) — the capability lattice (modules see only the host functions their declared world permits; the lattice is a partial order, not a flat tier system)
- [`wit/argix.wit`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/wit/argix.wit) — the interface a module is compiled against, including the `secrets` functions quoted in Piece 4

It's pre-1.0, and no outside audit has been made: the threat model was written by the person who wrote the code. Wire formats are still stabilizing, the API hasn't been deployed against an SLA yet, and there are corners I know are rough. If you're working on agent runtime security, AI sandboxing, AppSec for agentic systems, or just thinking about credential isolation in untrusted-code execution, I'd genuinely be glad to hear from you — open an issue on the repository, or reach out via the contact links on my profile.

The pattern, I think, generalizes. None of the four pieces are specific to Argix or to Rust or to WASM. The signed-RPC layer would work over gRPC or NATS or in-process channels equally well. The AEAD-bound encrypted envelopes are just AES-GCM with a deliberate AAD choice, and the claim is an ordinary ephemeral key exchange in front of one. The opaque-handle pattern works in any language with a capability-based foreign-function boundary. The pre-resolved `allowed_secrets` declaration is just a manifest field.

What's specific is the *composition* — and the willingness to push the operational complexity onto the controller side so that the worker can be the thing you don't have to trust.
