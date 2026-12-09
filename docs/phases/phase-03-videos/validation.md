---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 13
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-09T20:33:45-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T20:32:52-03:00"
issues:
  - id: IC-1
    status: open
    summary: "Testing guide prescribes local-filesystem storage in tests; architecture fixes MinIO"
  - id: IC-2
    status: open
    summary: "TD-08 Option A contradicts C4 arrow 'Frontend → Object Storage: Streams'"
  - id: DG-1
    status: open
    summary: "Phase 02 baseline fails DoD: lint (150 errors) and migrations integration spec"
  - id: OQ-1
    status: open
    summary: "phase-03-videos/TD-01 pending — Upload Protocol for Files up to 10GB"
  - id: OQ-2
    status: open
    summary: "phase-03-videos/TD-02 pending — Object Storage Client Library"
  - id: OQ-3
    status: open
    summary: "phase-03-videos/TD-03 pending — Message Queue Technology"
  - id: OQ-4
    status: open
    summary: "phase-03-videos/TD-04 pending — Video Worker Runtime and Deployment"
  - id: OQ-5
    status: open
    summary: "phase-03-videos/TD-05 pending — Processing Trigger"
  - id: OQ-6
    status: open
    summary: "phase-03-videos/TD-06 pending — Media Inspection and Thumbnail Tooling"
  - id: OQ-7
    status: open
    summary: "phase-03-videos/TD-07 pending — Unique Public URL Identifier"
  - id: OQ-8
    status: open
    summary: "phase-03-videos/TD-08 pending — Streaming and Download Delivery"
  - id: OQ-9
    status: open
    summary: "phase-03-videos/TD-09 pending — Video Status Lifecycle and Failure Handling"
  - id: OQ-10
    status: open
    summary: "phase-03-videos/TD-10 pending — Upload Limits and Part-Size Policy"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` § "Object Storage — Local Filesystem" prescribes a local-filesystem adapter in dev and tests, while `docs/diagrams/software-arch.mermaid` / root `CLAUDE.md` fix the storage as S3-compatible (MinIO locally) and the same guide's principle is to use real infrastructure from Compose for DB and queue. Explicit choice: (a) test storage against the real MinIO service in Compose and update the testing-guide reference; (b) introduce a filesystem adapter only for tests.
- **IC-2** — `phase-03-videos/TD-08` recommends Option A (API Range proxy), whereas the C4 diagram draws `Rel(frontend, storage, "Streams")`. Explicit choice: (a) keep Option A and update the diagram + root `CLAUDE.md` so the frontend streams through the API; (b) choose Option B (presigned redirect) and keep the diagram as is.

### Ambiguities

_None._

### Missing Decisions

_None._ (every capability bullet maps to ≥1 TD in `## Capability Coverage`)

### Dependency Gaps

- **DG-1** — Phase 02 is the dependency of this phase, but its delivered baseline does not meet the Definition of Done on a clean environment: `npm run lint` reports 150 errors (mostly `@typescript-eslint/no-unsafe-*` in specs and `channels.service.ts`), and `src/database/migrations.integration-spec.ts` fails because it drops tables but not the `verification_tokens_type_enum` type (and runs the drops in parallel, which can deadlock and hang Jest). Phase 03 touches this spec (new migration) and must end with lint green. Explicit choice: (a) plan a dedicated corrective SI at the start of Phase 03; (b) open a separate bugfix branch before Phase 03.

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-1** — TD-01 pending — Upload Protocol for Files up to 10GB. Resolution: fill the **Decision:** field of TD-01 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run /plan-validate 03.
- **OQ-2** — TD-02 pending — Object Storage Client Library. Resolution: same as OQ-1 for TD-02.
- **OQ-3** — TD-03 pending — Message Queue Technology. Resolution: same as OQ-1 for TD-03.
- **OQ-4** — TD-04 pending — Video Worker Runtime and Deployment. Resolution: same as OQ-1 for TD-04.
- **OQ-5** — TD-05 pending — Processing Trigger. Resolution: same as OQ-1 for TD-05.
- **OQ-6** — TD-06 pending — Media Inspection and Thumbnail Tooling. Resolution: same as OQ-1 for TD-06.
- **OQ-7** — TD-07 pending — Unique Public URL Identifier. Resolution: same as OQ-1 for TD-07.
- **OQ-8** — TD-08 pending — Streaming and Download Delivery. Resolution: same as OQ-1 for TD-08 (coupled with IC-2).
- **OQ-9** — TD-09 pending — Video Status Lifecycle and Failure Handling. Resolution: same as OQ-1 for TD-09.
- **OQ-10** — TD-10 pending — Upload Limits and Part-Size Policy. Resolution: same as OQ-1 for TD-10.

### UI Coverage Gaps

_None._ (no UI scope in this phase)

## Resolved Issues

_No issues resolved yet._
