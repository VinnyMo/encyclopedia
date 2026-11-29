# Architecture

The HTTP process serves the Vite build and owner-only JSON API. React renders plain structured fields. The separate worker uses the official OpenAI Node SDK. The Node runtime executes erasable TypeScript directly, avoiding a second server build. A single SQLite file in WAL mode provides transactional state across the two processes. Local WebP files hold the illustrations.

## Data and migrations

The initial transactional migration in server/db.ts creates the initial tables; version 2 adds persistent allowances to volumes and unidentified jobs. A newer database version aborts startup. Both processes apply migrations with BEGIN IMMEDIATE and a busy timeout. Back up the full private data directory before any upgrade.

The owner and sessions tables establish the access boundary. History preserves the original query. Canonical titles and completed query aliases accelerate exact reuse. FTS5 indexes title and article text, with a bounded local shortlist supplied to the librarian. Articles retain permanent integer volume numbers, creation timestamps, categories and current descriptions. Each immutable revision contains its own structured paragraphs, numbered source registry and editorial metadata. This keeps citation numbering stable when later editions change. Related titles resolve against the local catalog on read.

## Queue and recovery

An HTTP search transaction appends history, coalesces a pending identical query, or enqueues a job. Each worker lane claims work inside an immediate transaction. Resolving a new topic creates its volume and enqueues independent cover work. The worker checkpoints intermediate research, draft and review results and records completed stages. Publication writes the edition, search index, library summary and new aliases together. An expansion checks that its base edition is still current. Previous editions stay readable during an update. Failed covers leave a CSS fallback. Successfully written replacements use an atomic rename.

Every paid submission reserves its stage estimate against the cumulative volume allowance, initially $3 including prior usage and illustration. Unidentified jobs temporarily use their own allowance. A reservation that would exceed the allowance leaves the current stage waiting for owner approval. A $3 increase applies to the volume and wakes its paused jobs. SQLite serializes reservations and approvals; a repeated approval for the previous amount cannot charge another increment. Estimates can differ from invoices. The reviewer can request more evidence or targeted edits until approval or a budget pause. Operational failures and uncertain provider outcomes still require recovery. Updates run fresh hosted search for the same volume and preserve earlier editions. The librarian can attach facet queries to a selected candidate volume by ID.

The installed worker uses a single process lock and configurable in-process concurrency. Startup recovers interrupted jobs. A known background response ID permits retrieval. An interrupted submission with no recoverable ID requires an owner decision to retry. A cancellation prevents future stages; a paid call already in flight can finish and incur usage. The usage ledger joins calls to jobs and volumes and records estimated cost, duration, tokens, tool counts and reservations. Provider invoices remain authoritative.

The first release targets one owner on one host. Exact-title and alias uniqueness are enforced in SQLite. Semantic matching uses bounded candidate retrieval and can miss distant synonyms in large collections. Research excerpts and AI review give the reader an audit trail. Source interpretation and completeness still require human judgment.
