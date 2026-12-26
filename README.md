# KnowledgeOS

KnowledgeOS is an executable foundation for the V4.x enterprise knowledge and AI-agent architecture. It keeps one domain-independent knowledge language while separating authored truth, enterprise operational truth, immutable audit history, and rebuildable runtime indexes.

The core contract is:

```text
Node + attrs + assertions + relations + logic_refs
```

Cost analysis, industry research, project management, and future domains all use that contract. Domain packs only define how agents retrieve, reason, calculate, assemble context, and call tools.

## Enterprise experience · 4.9.0

[GitHub Release](https://github.com/non-linear-dai/KnowledgeOS/releases/tag/v4.9.0) · [Try a retrospective and check its evidence](docs/knowledgeos-4.9.md) · [Cross-domain acceptance tests](pytests/test_foundation_49.py) · [Outcome and rule governance tests](pytests/test_experience_p1.py)

The experience domain links reviewed cases to business objects and counterexamples. Versioned outcome imports support expert-reviewed decision tables, impact analysis and historical replay. Scoped queries retain the membership path. Rule extraction checks individual components and routes incomplete scope and draft logic to review.

## Retrieval · 4.8.0

[Query examples, ranking modes and offline models](docs/knowledgeos-4.8.md) · [Retrieval tests](pytests/test_retrieval.py) · [GitHub Release](https://github.com/non-linear-dai/KnowledgeOS/releases/tag/v4.8.0)

## Multiple libraries · included in 4.8.0

[Setup, source sync, review and recovery](docs/knowledgeos-4.7.md) · [Joint acceptance tests](pytests/test_libraries.py)

Use the personal launcher below. Sign in with a local account and select the library name in the top bar to register or connect other libraries. Team and shared libraries have independent accounts and storage. Publishing a reviewed excerpt makes it visible to authorized members of the destination library only.

## Personal workspace · 4.6.0

[Release notes and upgrade guide](docs/knowledgeos-4.6.md) · [Roadmap](ROADMAP.md) · [GitHub Release](https://github.com/non-linear-dai/KnowledgeOS/releases/tag/v4.6.0)

On macOS open [启动KnowledgeOS个人版.command](启动KnowledgeOS个人版.command) or run `bash scripts/personal.sh`. Create a local owner at [Studio](http://127.0.0.1:5273). The isolated workspace starts empty and keeps paired backups with its authored files. See the [personal guide](docs/knowledgeos-4.6.md) for reviewed file imports, evidence changes, knowledge maintenance, offline evaluation and recovery.

## What is implemented

- Canonical Markdown/YAML node envelope and external NDJSON assertions
- Executable predicate, authority, freshness, provenance, maintenance-budget, retention, and externalization policies
- Deterministic validation and incremental compilation
- Rebuildable SQLite node/assertion/edge/FTS/vector/entity-card projection
- Append-only, hash-chained immutable ledger with transactional outbox recovery and tamper verification
- Hot/Warm/Cold assertion classification
- Source references, Tier A/B/C provenance checks, review queue, and maintenance priority
- Generic NDJSON enterprise connector with canonical mapping (no Markdown copy)
- [Model-backed extraction host](docs/extraction-agent.md) with bounded repair, verification and reviewed changes through MCP
- Structured source envelopes for external Agent/Skill adapters and [read-only file rehearsals](docs/extraction-samples.md) in Studio and MCP
- Ontology-derived validation for externally proposed structured candidates, with evidence checks and no implicit writes
- Extraction protocol v2 server side: registry-generated extraction contracts, versioned source registration with block diffs and facts-at-risk, deterministic Chinese-aware value normalization, field-level evidence acceptance, governed ChangeSet proposals, and pending-verification/draft/rule-signal queues (`/v2/extraction/*`)
- Authenticated, role-authorized domain-independent Knowledge API and HTTP server
- Agent/LLM facade for capability discovery, grounded task packets, governed tool calls, and cited output validation
- C-R-L-T-P context-plan output
- Safe deterministic arithmetic, schedule-variance, and project-risk models with result traces
- Thin Cost, Industry, and Project Management domain packs
- Portable two-layer skill packages (`SKILL.md` for Agents, `contract.yaml` for service policy) for cost, industry, and project work
- Complete non-instance control-plane catalog for schemas, ontology, predicates, policies, models, domains, retrieval profiles, connector mappings, and explicit extension points
- Executable JSON Schema, concept/cardinality, relation endpoint/reification, deterministic model, constraint, rule, and control-reference validation
- Example entities and automated tests

KnowledgeOS includes a deterministic local hash-vector index for provider-free hybrid retrieval. Higher-quality embedding providers and real ERP/QMS/PLM/PM adapters remain extension points; no fake external integration is bundled.

4.0 adds a generated RDF/JSON-LD and SHACL projection, SKOS terminology, PROV-O provenance export, portable ontology assistance, competency checks and explicit batch review. Git-authored truth and connector authority remain the source of record.

## Quick start

For a one-command local preview of the backend API and Studio (macOS/Linux, Python ≥ 3.10, Node.js ≥ 22.13):

```bash
bash scripts/preview.sh   # opens http://localhost:5173 ; sign in with local-admin-token
```


Python 3.10+ is required for the backend. The commands below work in macOS/Linux shells and Windows PowerShell after Python is on `PATH`:
On macOS installations that expose Python as `python3`, use `python3` in place of `python`.

```bash
python -m pip install -e '.[test]'
```

```bash
knowledgeos doctor
knowledgeos rebuild
knowledgeos search "KnowledgeOS"
knowledgeos get org:acme
knowledgeos context org:acme --domain industry
knowledgeos agent-capabilities --domain industry
knowledgeos agent-skill industry-evidence-brief
knowledgeos agent-request "What is Acme's market position?" --domain industry --target org:acme
knowledgeos control
knowledgeos verify-ledger
python -m pytest -q
```

Start the local API:

```bash
knowledgeos dev-serve --port 8787
```

`dev-serve` always binds `127.0.0.1` and accepts the development-only admin token `local-admin-token`. It also accepts `local-reviewer-token` for independent reviews of ordinary and template ChangeSets. This reviewer can read and review. Use the admin account to apply and publish approved changes. These keys remain available after restarting the local API. For a separately configured server, use:

```bash
export KNOWLEDGEOS_AUTH_MODE=required
export KNOWLEDGEOS_AUTH_TOKENS='{"replace-with-a-long-random-token":{"principal":"local:admin","roles":["admin"]}}'
knowledgeos serve --bind 127.0.0.1 --port 8787
curl -H 'Authorization: Bearer replace-with-a-long-random-token' \
  'http://127.0.0.1:8787/v1/get?id=org:acme'
```

Supported roles are `reader`, `agent`, `reviewer`, `publisher`, `template_author`, `template_reviewer`, `template_publisher`, and `admin`. Normal `serve` tokens live only in the process environment. `KNOWLEDGEOS_AUTH_MODE=disabled` is available solely for explicit local test harnesses.

Runtime databases are created in `runtime/` and intentionally ignored by Git. The query index is disposable; both `knowledge.state.db` and `knowledge.ledger.db` must be backed up together. Rebuild replays durable connector records and preserves governance state:

```bash
knowledgeos rebuild
```

All Studio workspaces share one sign-in screen. Use a local account or select “使用访问凭证” to enter a personal token. The Studio proxy forwards each user's own credential. The navigation and page guards use effective permissions from `/v1/session`, and the API checks each request. Tokens stay in page memory, so reloading ends the browser session.

For a portable snapshot including authored files, stop all writers and use [backup-full and restore-full](docs/knowledgeos-4.6.md#自动备份和换机恢复). Keep a copy outside the workspace.

For an offline, checksummed database-only backup, stop API/CLI writers and run `knowledgeos backup <new-backup-directory>`. Restore the matching Git-authored checkout into a separate workspace with an empty runtime, then run `knowledgeos restore <backup-directory>`, `knowledgeos rebuild`, and `knowledgeos verify-ledger`. Restore refuses to overwrite existing databases. On Windows, quote paths containing spaces.

In PowerShell, set server credentials with `$env:KNOWLEDGEOS_AUTH_MODE = 'required'` and `$env:KNOWLEDGEOS_AUTH_TOKENS = '{"replace-with-a-long-random-token":{"principal":"local:admin","roles":["admin"]}}'` before running `knowledgeos serve`. The repository-local `bin/knowledgeos` file remains available on Unix; Windows uses the installed `knowledgeos` entry point.

The current control/API contract is **4.6**, with backend and MCP **4.9.0**, Studio **4.8.0** (durable state schema 7). See [4.6](docs/knowledgeos-4.6.md) for personal use and migration, [4.5](docs/knowledgeos-4.5.md) for extraction protocol v2 and local multi-agent access, and [4.0](docs/knowledgeos-4.0.md) for semantic modeling. CI validates the Python backend and TypeScript Studio separately.

## Repository map

```text
control/      Knowledge code: ontology, predicates, policies, models, domain packs
knowledge/    Git-authored knowledge truth
connectors/   Enterprise source mapping examples
src/          Python compiler, index, ledger, services, API, connector and engine
runtime/      Disposable index and paired durable state and ledger databases
.personal/    Local personal workspace, backups and logs (ignored by Git)
ROADMAP.md    Shipped capabilities, field validation and proposed next steps
pytests/      Python backend architecture and behavior tests
prototype/ontology-studio/tests/  TypeScript Studio tests
docs/         Architecture decisions and implementation mapping
prototype/    KnowledgeOS structure and governance control panel
```

See [docs/architecture.md](docs/architecture.md) for the reviewed current architecture and [docs/architecture.html](docs/architecture.html) for its offline HTML view. Edit `docs/architecture.model.json`, then run `python scripts/generate_architecture.py` and `python scripts/generate_architecture.py --check` after architectural changes. Historical [docs/architecture-v3.md](docs/architecture-v3.md) retains the frozen design-to-code mapping; [docs/contracts.md](docs/contracts.md) describes authoring and API contracts.
See [docs/extraction.md](docs/extraction.md) for the compatibility protocol used by external extraction Agents and Skills; it is not a KnowledgeOS Studio product page.
See [docs/extraction-v2.md](docs/extraction-v2.md) for extraction protocol v2: contract, source registration, acceptance rules, normalization, proposals and queues, with a worked example in `docs/examples/extraction-v2/`.
See [docs/extraction-evaluation.md](docs/extraction-evaluation.md) for offline gold-set scoring of saved Agent submissions, reproducible Git-only precheck and CI quality thresholds. The bundled synthetic suite validates the scorer, not real-world Agent quality.
See [docs/agent-service.md](docs/agent-service.md) for the Agent/LLM request, tool, grounding, and response protocol.
See [docs/authoring-assistant.md](docs/authoring-assistant.md) for model-assisted authoring in Studio: the deterministic `/v1/authoring` contract (context, standard instructions, dry-run checks), the optional `knowledgeos-assistant` gateway, and how assistant-written drafts stay inside ChangeSet review. The kernel itself never calls a model.

See [docs/agent-collaboration-mcp.md](docs/agent-collaboration-mcp.md) for multi-agent access: local accounts and registered agents with scoped credentials, accountability-chain review independence and the personal self-review policy, the governance event cursor, and the `knowledgeos-mcp` adapter (loopback HTTP and stdio) with ready-made configuration for Claude Code, Claude Desktop, Cursor, Kimi Code and Codex.
See [docs/python-backend.md](docs/python-backend.md) for migration and validation commands.
See [docs/knowledgeos-v3.5-guide.html](docs/knowledgeos-v3.5-guide.html) for a Chinese, diagram-rich V3.5 architecture and Ontology Studio user guide.
See [docs/units-formulas-fx.md](docs/units-formulas-fx.md) for physical units, currencies, source-backed FX, bound empirical formulas, and Studio review behavior.
