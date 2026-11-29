# OpenAI integration

Only the worker requires the project API key. Use the hidden terminal prompt in `scripts/configure-key.sh`. The browser communicates exclusively with the local application. The worker sends the owner question, selected library context and cited evidence to OpenAI for the requested edition. Background Responses require provider-side storage and are incompatible with Zero Data Retention. Consult the provider retention settings before using this library with sensitive material. [Background mode](https://developers.openai.com/api/docs/guides/background)

## Models and rates

The lockfile pins the official Node SDK. The defaults use GPT-5.4 mini for text and GPT-Image-2.6 Sunburst for a medium-quality 1024 × 1536 portrait. The text model supports Responses, web search, structured output and configurable reasoning. The image endpoint emits compressed WebP directly. Model catalog availability was checked November 29, 2026. Project access and usage tier depend on the owner's key. [Node SDK](https://github.com/openai/openai-node) · [Text model](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Image model](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst)

| Setting | Default |
| --- | --- |
| MODEL_LIBRARIAN, MODEL_RESEARCHER, MODEL_AUTHOR, MODEL_REVIEWER, MODEL_EDITOR | gpt-5.4-mini |
| MODEL_ILLUSTRATOR | gpt-image-2.6-sunburst |
| EFFORT_LIBRARIAN | low |
| EFFORT_RESEARCHER, EFFORT_AUTHOR, EFFORT_REVIEWER, EFFORT_EDITOR | medium |
| MAX_WEB_CALLS | 5 per research request, configurable from 1 to 12 |
| OPENAI_RATE_CARD_JSON | Built-in rates for the default models |

The rate fields are USD per million tokens. For text, the built-in input, cached input and output rates are $0.75, $0.075 and $4.50. Each hosted web search costs an estimated $0.01 plus model tokens. Image generation uses text input at $5 and image output at $30 per million, with one image per request. A single default cover reserves $0.13312, based on a 2,048-byte prompt envelope and a 4,096-output-token estimate. The Images API provides size and quality controls without a token ceiling, so this reservation is an estimate. The application estimates actual charges from reported tokens and observed web tool calls. Missing usage retains the reservation value as a conservative estimate. Invoices may differ with organization pricing, caching, regional processing or rate changes. [Standard pricing](https://developers.openai.com/api/docs/pricing) · [Image pricing](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst)

For another compatible model, set its MODEL variable and add its current rates to the JSON object. Example syntax for the built-in text model:

```dotenv
OPENAI_RATE_CARD_JSON='{"gpt-5.4-mini":{"input":0.75,"cached":0.075,"output":4.50}}'
```

All three rate fields are mandatory for a new model. The owner must check its endpoint, structured-output and reasoning compatibility. The application has bounded output token envelopes by stage, a 96 KB input envelope, a bounded web-call allowance and conservative upfront reservations. Account-level spend monitoring remains advisable as external billing and search context sizes can vary.

## Editorial interface

Prompt templates live in [server/prompts.ts](../server/prompts.ts). The librarian receives the original question and nearby library entries. The researcher uses the Responses API hosted web search with source-list inclusion enabled. External content always enters prompts as data. The author and editor produce plain structured paragraphs and one-based citation numbers. The independent reviewer assesses every passage/citation pair. Publication requires a complete review including the summary, and any edited draft receives another review. [Hosted web search](https://developers.openai.com/api/docs/guides/tools-web-search)

The source registry accepts only HTTPS URLs supplied by structured web annotations. A bounded fetcher pins a public DNS address for each connection, revalidates redirects and enforces time and size limits. It removes scripts, styles and common page chrome. A source enters the numbered registry only if a short quoted excerpt can be matched in the fetched page after case, whitespace and typographic normalization. The source record retains its provider title, URL, domain, retrieval date, available publication metadata, matched evidence and citation offsets. The author and reviewer also receive a small directly retrieved window around each matched excerpt, preserving case and units. The reviewer must account for every cited passage and identify unsupported assertions. This combination supports source inspection. AI can still misinterpret a correctly quoted source, overlook disagreement or omit important context.

Broad overview research plans four to seven subject-specific facets. Before drafting, the worker checks verified facet coverage, five distinct sources and three source hosts. It can spend up to two additional pre-draft passes on missing facets and different publishers under the existing volume allowance. Source scarcity then proceeds to drafting with the verified evidence available. The editor must incorporate at least four verified sources into a broad overview when at least four are available, with a fresh review of each cited passage. Focused questions retain a proportionate scope. Distinct hosts are a diversity signal; the researcher and reviewer still need to evaluate independence and expertise.

Pages requiring JavaScript, payment or authentication and PDF-only references cannot currently supply matched text. The researcher is asked to seek accessible primary HTML sources and independent corroboration. When a completed paid search yields no admissible evidence, the researcher tries other accessible sources within the volume allowance before drafting. The article remains AI-authored.

## Reconciliation and artwork

Each paid create request disables SDK retries. A successful background submission immediately checkpoints the response ID and polls via read-only retrieval. Queued and in-progress responses can be reconciled with the same ID after restart. Local timeouts and ambiguous submission failures preserve uncertainty. Some provider records eventually expire. Never interpret lost connectivity as evidence that OpenAI did not process a request.

The illustrator submits a separate text-to-image request. Covers are subject-specific images without typography, with titles and volume numbers rendered locally. Only a bounded, signature-checked WebP payload is accepted. The Images endpoint returns an HTTP request identifier for support but lacks an equivalent GET endpoint for retrieving a prior image. Interrupted image submissions require explicit owner recovery. [Image API guide](https://developers.openai.com/api/docs/guides/image-generation)

## Optional capped real integration test

After installing the worker credential and release, run the command below manually to authorize **one real run with a separate $0.75 allowance**. Choose a lower amount by changing the final argument. The CLI requires an explicit positive amount, caps it at $2. It tests a fixed astronomy question, actual model calls and source retrieval, a cover, a duplicate revisit, and reopening the database. One article job and one cover job run sequentially in this diagnostic. Automatic paid retries are disabled.

```bash
sudo systemd-run --wait --pipe --collect --uid=encyclopedia --gid=encyclopedia \
  -p EnvironmentFile=/etc/encyclopedia/application.env \
  -p EnvironmentFile=/etc/encyclopedia/worker.env \
  --setenv=DATA_DIR=/var/lib/encyclopedia \
  /usr/bin/node --experimental-strip-types /opt/encyclopedia/current/server/live-smoke.ts --budget-usd=0.75
```

Each invocation starts a new private directory under `/var/lib/encyclopedia/smoke-runs` and prints its path. The test's SQLite ledger, matched excerpts, cover and receipt stay there for inspection. Application budget checks apply against this isolated ledger, so the diagnostic allowance is additional to normal library activity. Account-level project limits apply across both. If an allowed envelope cannot fit or the provider reports an ambiguous outcome, inspect this run's receipt and provider activity before authorizing another run.

For a settled smoke run that stopped with “Review omitted required passage and citation checks,” append `--resume=live-XXXXXX` to the same command, using the original directory basename and budget. Deploy the updated worker code first. Recovery reuses the saved research, edited draft and spend ledger. It submits one new review and finishes any queued cover work independently. The original receipt is retained alongside `receipt-resumed.json`. A complete review can still decline publication on editorial grounds.

## Incomplete responses

The worker reads the provider's incomplete reason before parsing any output. A confirmed output-token cutoff checkpoints a larger allowance for that stage and settles the original usage. The replacement call must fit the volume budget, including outstanding reservations. For the default text model, the worker grows the allowance up to the documented model ceiling; custom text models use a conservative recovery ceiling of 32,000 tokens. Other incomplete reasons remain visible for owner inspection. Retrying a review held by an older release with only the generic incomplete-status message retrieves the recorded response ID first when available.

### Reader requests and topic scope

Authenticated sentence requests identify the displayed edition, section, paragraph, sentence index and text. The server checks the anchor against the latest edition before queuing work. Reconsider revises the introduction. Expand develops the selected section with additional verified evidence. Ask passes the question and its original context to the librarian. Visualize searches Commons for a reusable camera photograph, then a diagram. If the search yields no suitable replacement, the configured illustrator creates a landscape WebP under the volume allowance. Each section heading has one figure slot in an edition. Replacing an illustration preserves the previous edition and its text review timestamp. A later rewrite that removes a heading omits its illustration.

New text reviews also assess topic scope. Owners can request this assessment for an existing edition, then accept a suggested companion. Each approval prepares one companion, followed by a revision of the original. Source checks, revision history and per-volume allowances apply to both. Clearing cancelled jobs hides them while retaining usage and job records.

A keep recommendation offers an owner override. Opening the title picker requests two companion options for the current edition. The worker uses the reviewer model and the volume allowance, and caches the pair for that edition. Selecting and confirming one title starts the normal split workflow.
