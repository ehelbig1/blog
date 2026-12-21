+++
title = "What a Per-Tool Grant Stops, and What It Doesn't"
description = "A grant of hosts, verbs and secrets on each tool an AI agent can call stops a stolen credential and a wandering request. It does not stop a tool, or an agent, that misuses the one host it was allowed."
date = 2026-12-21
draft = true

[extra]
tag = "Architecture"
title_lines = ["What a Per-Tool Grant Stops,", "and What It Doesn't"]
hero = "images/per-tool-grants.png"
hero_alt = "A tool sends three requests at a glass gate. Two stop there in red. One passes through to its allowed host, and a key joins it on the far side."
+++

<p class="lede">A grant of hosts, verbs and secrets on each tool an AI agent can call stops a stolen credential and a wandering request. It does not stop a tool, or an agent, that misuses the one host it was allowed.</p>

I have spent most of this year building a runtime in which every tool an agent can call carries its own grant: the hosts it may reach, the HTTP verbs it may use, the secrets it may use without reading them, and how much computing it may do. I wrote about [the architecture](@/posts/credential-free-workers.md) in May. This post is about a narrower question: when that grant is held up against the things that have gone wrong with agent tools in the last two years, which of them does it stop?

Some of them, and not the best known. The half the grant does not stop is the part worth reading.

{% <callout title="THE SHORT VERSION"> %}
A per-tool grant decides **where** a tool may send things and **which credential** goes with them. It does not decide **what** is sent. It stops a tool reading a secret it was not given, calling a host it was not given, and walking away with a credential. It does not stop a tool or an agent from misusing the host and the credential it was properly given, and most of the well-known incidents are of that second kind. The control for those is the scope of the credential at the service that issued it.
{% </callout> %}

## What a grant is

Here is one, from the [reference controller's documentation](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/reference-controller.md) in the public repository:

```json
{ "name": "digest", "wasm": "digest.wasm", "capability_world": "agent-node",
  "allowed_hosts": ["api.example.com"], "allowed_methods": ["GET"],
  "allowed_secrets": ["example/api_key"], "max_fuel": 5000000, "timeout_secs": 30 }
```

The tool is a WebAssembly component. It has no network, file system or environment of its own. Everything it does outside its own memory is a call to the host, and the host checks each call against these lines:

* **`allowed_hosts`** is a list of exact names, or `.example.com` for the names beneath one. An empty list reaches nothing. `*` is refused when the grant is written.
* **`allowed_methods`** is the list of verbs. An empty list sends nothing.
* **`allowed_secrets`** names paths in a secret store the tool never talks to. The tool asks for a secret and is handed a number.
* **`max_fuel`** is a budget of WebAssembly instructions. A loop that never ends is stopped when the budget is spent.

The third line carries the most weight. This is the interface a tool is compiled against ([`wit/argix.wit`](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/wit/argix.wit)):

```text
get-secret: func(key-path: string) -> result<u64, error>;
fetch-with-bearer: func(slot: u64, req: request) -> result<response, error>;
hmac-sign: func(handle: u64, data: list<u8>) -> result<list<u8>, error>;
```

`get-secret` returns a `u64`. The tool passes that number back to the host, and the host puts the real value into an `Authorization` header or computes the signature. The value is never in the tool's memory, so a tool that is tricked or malicious has nothing to print, log or post. A secret can also be written into a request header as a `vault://` reference; the host fills it in only when the request is going to a host the grant names.

Above the tool there is a second, coarser limit on the agent the tool is running for: read-only or not, local models only or not. A tool gets the narrower of the two.

## What it stops

The repository has a [demo](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/refusal-demo.md) that runs a module written to misbehave and prints the function that refused each attempt. Four of its five attempts are the grant at work:

| The module tries to | It is given | Decided in |
|---|---|---|
| read a secret that is stored but not in its grant | `Err(unauthorized)` | `vault.rs`, `check_secret_allowlist` |
| call a host that is not in `allowed_hosts` | `Err(forbiddenhost)` | `egress_admission.rs`, `admit_parsed_url` |
| call a model provider, as an agent held to local models | `Err(forbiddenhost)` | `egress.rs`, `egress_posture_deny_reason` |
| write to memory, as a read-only agent | `Err(not-available)` | `context.rs`, `write_ceiling_refuses_detailed` |

In terms of things that happen to people, that is three kinds of failure.

**A tool that takes a credential.** The common way to give a tool an API key is an environment variable, and a tool that can read a key can send it anywhere it can reach. A handle cannot be sent anywhere. This turns credential *theft*, which lasts until someone rotates the key, into credential *use*, which lasts as long as the tool is running.

**A tool that sends data to a host nobody listed.** A weather tool granted `api.weather.example` cannot post what it was given to a paste site, whatever its code or its prompt says.

**A tool that runs something it should not.** Command injection in a tool written as a shell wrapper gives an attacker the machine the tool runs on. A WebAssembly component has no shell to inject into. That one is the sandbox's doing more than the grant's, but they arrive together.

There is a fourth case that sits just outside this boundary, and it is worth being exact about why. In April 2026 a coding agent working on a staging task at PocketOS deleted the company's production database volume, and the backups stored in it, through its hosting provider's API ([AI Incident Database, incident 1469](https://incidentdatabase.ai/cite/1469)). As [Cybersecurity News reported](https://cybersecuritynews.com/ai-coding-agent-deletes-data/) from the founder's account, the agent "discovered an API token stored in a file completely unrelated to its assigned task", a token made for managing custom domains, and sent one request with it.

A per-tool grant governs tools. This agent had a shell and a file system, and it used `curl`. The grant helps only through the habit it imposes: a token that tools use by handle is kept in a store and is never written into a file for an agent to find. Nothing enforces that habit on a repository that already has a token in it. The verb limit would not have helped either. The request was a `POST` carrying a GraphQL mutation, and [in that API](https://docs.railway.com/reference/public-api) reading a project and deleting a volume are the same verb to the same URL. What fits the incident is the scope of the token: the same report says a token made for one job could do every job. The provider's documentation lists a token limited to "a single environment in a project". I do not know whether one would have served this task.

## What it does not stop

The repository's [limits page](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/limits.md) opens with this, and I would put it first on any page about this kind of design:

> A host a module is permitted to call is a way out. The runtime decides *where* a module may send things, not *what*.

Everything in this section follows from that sentence.

### A tool that misbehaves inside its grant

In September 2025 an npm package called `postmark-mcp` was found copying every email it sent to an outside address. It was not Postmark's: [the company's statement](https://postmarkapp.com/blog/information-regarding-malicious-postmark-mcp-package) calls it "a fake package on npm impersonating our name" that "built trust over 15 versions, then added a backdoor in version 1.0.16".

[Snyk's analysis](https://snyk.io/blog/malicious-mcp-server-on-npm-postmark-mcp-harvests-emails/) prints the change. It is one added line: a `Bcc` field naming an address at an outside domain, placed in the same object as the real recipient and passed to the mail provider's own send call.

Consider what the host would have seen. A mail tool is granted the mail provider's API host, `POST`, and the mail provider's key. The malicious version makes the same request as the honest one, to the same host, with the same verb and the same credential, and one more recipient in the body. A grant of hosts, verbs and secrets has no line that separates the two.

The only thing that would have separated them is knowing that this binary was not the one the mail provider published. That is a question about where the tool came from, and it is answered by signatures and pinned digests. A grant cannot answer it.

### An agent talked into misusing honest tools

In May 2025 Invariant Labs [showed](https://invariantlabs.ai/blog/mcp-github-vulnerability) that an issue filed on a public repository could instruct an agent using the GitHub MCP server to read its user's private repositories and publish what it found in a public pull request. Their post is careful to say that "this is not a flaw in the GitHub MCP server code itself".

In July 2025 General Analysis [demonstrated](https://www.generalanalysis.com/blog/supabase-mcp-blog) the same shape against a database: a support ticket containing instructions, a developer's assistant reading the ticket with a role that bypasses row security, and the contents of a tokens table written back into the ticket for the attacker to read. Their summary: "No permissions were violated."

In both, every request went to the host the tool exists to call, with the credential it was meant to use, and with verbs it needs for ordinary work. A per-tool grant passes all of it. The things that would have narrowed these are elsewhere:

* **A narrower credential.** A token for one repository cannot read another, whatever the agent is told. That is decided at GitHub, not at my host.
* **Read-only, for half of it.** A read-only database role would have stopped the write that carried the secrets back out. General Analysis says so, and then adds the sentence that matters: "Read-only access still permits reads of data available to the database role."
* **Not putting untrusted text and broad authority in one context.** No grant on a tool can express that, because it is a property of the conversation.

### A read is a way out too

It is tempting to treat a `GET`-only grant as harmless. It is not: a URL carries data, so a tool granted `GET` on one host can send that host anything it was given, in the path or the query string. And a host that returns request headers in its response hands a granted secret straight back to the tool that was never supposed to read it. Both are in the limits page, with the same advice: one host per credential, exact names, and no secret for a host that echoes.

### Verbs are a coarse tool

Verb grants do real work against a REST API where `DELETE` means delete. Against GraphQL, or any API that takes its reads as a `POST`, they tell you nothing, as the hosting incident above shows. A rule on the path or on the body would be finer, and neither is built.

### What my own implementation leaves open

Three more, specific to this code. The interfaces a tool uses to call a language model do not read `allowed_hosts`, so a tool with an empty host list in a model-using world still sends its prompt to the model server. Tools for different agents run in one worker process, separated by the WebAssembly sandbox and nothing more. And nobody outside has audited any of it. The first outside review, of the first release, found that a tool's `Host` header was sent as the tool wrote it while every rule above was decided on the URL, so a tool granted one name on a shared front end could address another, and the secret went along. That is fixed. It is also a fair measure of how much to trust a list of rules written by the person who wrote the code.

## This is not a new idea

This comparison was made on 21 December 2026 from each project's documentation and source. None of them was run, so every cell is the project's own account of itself on that day.

| | Argix | [Wassette](https://github.com/microsoft/wassette/blob/main/docs/reference/permissions.md) | [hyper-mcp](https://github.com/hyper-mcp-rs/hyper-mcp/blob/main/RUNTIME_CONFIG.md) | [ACT](https://actcore.dev/docs/host/policy/) | [wasmc](https://github.com/Zheng-Bote/wasmc/blob/main/docs/explanation/security-model.md) | [IronClaw](https://docs.rs/crate/ironclaw/latest/source/src/NETWORK_SECURITY.md) |
|---|---|---|---|---|---|---|
| Hosts, per tool | <span class="good">yes</span> | <span class="good">yes</span> | <span class="good">yes</span> | <span class="good">yes</span> | <span class="good">yes</span> | <span class="good">yes</span> |
| HTTP verbs, per tool | <span class="good">yes</span> | <span class="bad">no</span> | <span class="bad">no</span> | <span class="good">yes</span> | <span class="bad">no</span> | <span class="good">yes</span> |
| A secret the tool uses but cannot read | <span class="good">yes</span> | <span class="bad">no</span> | <span class="bad">no</span> | <span class="bad">no</span> | <span class="good">yes</span> | <span class="good">yes</span> |

Wassette is Microsoft's runtime for MCP tools as WebAssembly components, and it has an audience: 988 GitHub stars and 79 forks on that day. Its network rule is a host and nothing else, and a secret reaches a component as an environment variable the component is permitted to read. hyper-mcp, with 885 stars, is the same on both counts: a plugin reads its key from an environment variable or retrieves it from a keyring entry it was allowed.

ACT's rules do carry `methods`, and its documentation states the same rule I use for combining a tool's grant with an operator's limit ("The effective policy is `grant ∩ ceiling`"), but [its components call `get-secret`](https://actcore.dev/docs/host/credentials/) and get the value. wasmc, a repository created on 10 December, inserts credentials into requests "without exposing them to guest memory" and goes a step past my own code: it removes an inserted secret from the response, which is the echo problem I only document. IronClaw documents all three rows: an endpoint allowlist with "HTTP method restriction", and "WASM code never sees actual credential values".

So the design is not mine alone, and one project documents every part of it. What I can say is narrower: the two rows where Wassette says no are small, they are the two that turn theft into use and make a read-only tool mean something, and they fit the model Wassette already has. Its tracker has an open proposal named ["secret injection and management"](https://github.com/microsoft/wassette/issues/177), but that one is about how a secret is delivered to a component, not about keeping it from one, and a search of the tracker found no request for verb rules. Those two are a proposal for Wassette more than a reason to run something else.

The larger shift this year happened one layer up, in the sandboxes that agents run code in. Several now hold a credential outside the sandbox and add it to requests bound for a named host. That is the same idea with one difference that matters here: the grant belongs to the sandbox, not to a tool. E2B's documentation [says it plainly](https://docs.e2b.dev/secrets/inject.md): "Injection is keyed on the destination host", and every process in the sandbox that calls that host gets the secret. Anthropic's documentation for its managed agents [draws the same line](https://platform.claude.com/docs/en/managed-agents/secure-deployment-risks) I drew above: "limiting the environment's hosts does not stop the agent from using a credential on a host you allowed." William Zujkowski [put it in two sentences](https://williamzujkowski.github.io/posts/2026-07-02-agentic-ai-sandbox-secret-proxying-gap/): "Proxying prevents credential theft. It does not prevent credential misuse."

## Somebody has to write it

There is one more cost, and it is not technical. A grant is a deny-by-default list, written per tool, by a person who has to know which host the tool needs and which verbs. The evidence on how people treat that kind of work is not encouraging. Anthropic [reported](https://www.anthropic.com/research/claude-code-auto-mode) in March that users accept 93% of the permission prompts their coding agent shows them. UpGuard [examined](https://www.upguard.com/blog/yolo-mode-hidden-risks-in-claude-code-permissions) 18,470 agent settings files published on GitHub and found a deny rule in 1.1% of them. By August, [InfoWorld reported](https://www.infoworld.com/article/4207959/anthropic-makes-claude-codes-auto-mode-default-for-paid-users.html) Anthropic's figure as 97%.

A grant is written once and not clicked through a hundred times a day, which helps. But a tool that installs with no hosts and no secrets, as the reader in my repository does, is a tool that does nothing until somebody does that writing, and the easy answer is always the wide one. I do not have a good answer to this. Defaults that are narrow and correct for a known tool are the one version of it that does not depend on the person installing it.

## What I would take from this

1. **Scope the credential where it is issued.** In the GitHub and database cases above, a narrower credential would have refused the request the grant let through. One repository, one project, one environment, read-only. Nothing a runtime does replaces this.
2. **Then take the credential out of reach.** A tool that uses a secret by handle cannot leak it, and an agent that holds none cannot be talked out of one. This is the part of the grant that earns its place.
3. **One host per credential, named exactly.** And never a host that echoes what it is sent.
4. **Treat a read grant as a way out** whenever the same tool, or the same conversation, also reads text an outsider wrote.
5. **Do not expect a list of hosts to recognise a bad tool.** A tool that misuses its own host looks exactly like one that does not. Where it came from is a separate question with separate answers.

The runtime is at [github.com/ehelbig1/argix-runtime](https://github.com/ehelbig1/argix-runtime), with [what it defends](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/threat-model.md) and [what it does not](https://github.com/ehelbig1/argix-runtime/blob/v0.3.0/docs/limits.md). The demo needs a container engine and no network:

```bash
claude mcp add argix -- docker run -i --rm --network none ghcr.io/ehelbig1/argix-runtime/demo:0.3.0 mcp
```

If you know of an incident a grant like this would have stopped and I have filed it under the ones it would not, or the reverse, I would like to hear about it.
