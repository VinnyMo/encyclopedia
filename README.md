# Encyclopedia

A question becomes an illustrated, numbered volume in a private personal library. Encyclopedia keeps the original question, researches the topic, reviews the evidence, and saves each published edition. The shelf grows in creation order. Returning to a volume opens the saved article.

**Version 0.1.0-alpha.1** · React, TypeScript, Node.js, SQLite and the official OpenAI SDK · Single-owner, self-hosted

## Install on the server

Use Node.js 22.18 or later. The production deployment targets a Debian-style host with systemd, Nginx and Certbot. Run the build and routine tests without credentials.

```sh
npm ci
npm run build
npm test
```

Run the credential and deployment helpers yourself in a terminal. The first prompt hides the OpenAI key. Deployment prompts for a private library password. The server binds to 127.0.0.1:4783.

```sh
sudo bash scripts/configure-key.sh
sudo bash scripts/deploy.sh --domain encyclopedia.vincentmossman.com
```

Read the [deployment and rollback instructions](docs/DEPLOY.md) before activation. For a real, separately budgeted integration check, follow the [provider smoke test](docs/API.md#optional-capped-real-integration-test).

## Local development

Build as above. Use the same absolute DATA_DIR for both processes. Establish the owner interactively, then start the web process. Local HTTP is available on loopback. The installed HTTPS service uses secure cookies.

```sh
export DATA_DIR="$PWD/data" PORT=4783 ORIGIN=http://127.0.0.1:4783
npm run owner
npm start
```

In a second terminal, set the same DATA_DIR and start a single worker under its exclusive lock. For paid generation, supply OPENAI_API_KEY only to that worker through your secret manager. Production uses the hidden-key helper and a service-managed credential file. Routine tests inject deterministic fixtures from tests/ and do not require a key.

```sh
export DATA_DIR="$PWD/data"
flock -n "$DATA_DIR/.worker.lock" npm run worker
```

## Using the library

Enter a subject or a question. Arrow keys select local suggestions and Enter submits. An exact saved query opens its volume immediately. New wording goes to the librarian for resolution. Choose a subject if the query needs clarification. You can close the page while editorial work runs. The reviewer can request additional research or editing within a cumulative $3 volume allowance. Approve another $3 on a paused job to continue. Choose Update in the reader to research a new edition using current sources.

Select a spine to reveal its cover and open the article. The reader has source links beside the claims, a reference list and previous editions. Eligible editions include a locally cached illustration with attribution and its reuse license. [Article figures](docs/FIGURES.md) Open the library menu for API usage, or choose List on any shelf. Use the reader's cover action to request another illustration. A private library starts empty.

| Documentation | Contents |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | Database, queue, publication, recovery and limits |
| [Design](DESIGN.md) | Typography, bindings, reader, keyboard and touch interaction |
| [API and prompt templates](docs/API.md) | Models, evidence matching, structured review, rates and provider smoke test |
| [Environment reference](.env.example) | Deployment paths, budgets, reasoning and concurrency |
| [Security](docs/SECURITY.md) | Owner access, data boundaries and upstream processing |
| [Operations](docs/DEPLOY.md) | Service setup, key rotation, upgrades and rollback |
| [Backup and restore](docs/BACKUP.md) | Private snapshots, recovery and verification |
| [Changelog](CHANGELOG.md) | Release changes |
| [Roadmap](docs/ROADMAP.md) | Next iteration |

Application source is MIT licensed. Bundled font packages retain their SIL Open Font Licenses.
