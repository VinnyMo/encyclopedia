import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
test("Owner HTTP workflow survives both processes restarting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-http-"));
  process.env.DATA_DIR = dir;
  const { run, db, one } = await import("../server/db.ts");
  const { hash } = await import("../server/auth.ts");
  const password = randomBytes(24).toString("hex");
  run("INSERT INTO owner VALUES(1,?)", await hash(password));
  const portProbe = createServer().listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const port = (portProbe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));
  const origin = "http://127.0.0.1:" + port;
  const env = {
    ...process.env,
    DATA_DIR: dir,
    PORT: String(port),
    ORIGIN: origin,
    OPENAI_API_KEY: "",
  };
  let child: ChildProcess | null = null;
  async function start() {
    child = spawn(
      process.execPath,
      ["--experimental-strip-types", "server/http.ts"],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const limit = Date.now() + 12000;
    while (Date.now() < limit) {
      if (child.exitCode !== null)
        throw Error("Application stopped at startup");
      try {
        if ((await fetch(origin + "/api/health")).ok) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    throw Error("App readiness timed out");
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    child = null;
  }
  let cookie = "",
    csrf = "";
  const post = (path: string, data: any, token = csrf) =>
    fetch(origin + "/api/" + path, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "Content-Type": "application/json",
        "x-csrf-token": token,
      },
      body: JSON.stringify(data),
    });
  const get = (path: string) =>
    fetch(origin + "/api/" + path, { headers: { cookie } });
  try {
    await start();
    assert.equal((await post("search", { query: "unauthorized" })).status, 401);
    assert.equal((await get("library")).status, 401);
    assert.equal(one("SELECT count(*) n FROM jobs")!.n, 0);
    const login = await post("login", { password });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie")!.split(";")[0];
    csrf = (await login.json()).csrf;
    assert.equal(
      (await post("search", { query: "unauthorized" }, "bad")).status,
      403,
    );
    assert.equal((await (await get("library")).json()).total, 0);
    const j = await (
      await post("search", {
        query: "why does time slow down near black holes",
      })
    ).json();
    assert.ok(j.jobId);
    await stop();
    execFileSync(
      process.execPath,
      ["--experimental-strip-types", "tests/run-fixture.ts"],
      { env, stdio: "pipe" },
    );
    await start();
    const library = await (await get("library")).json();
    assert.equal(library.articles[0].title, "Gravitational Time Dilation");
    assert.equal(
      library.jobs.find((i: any) => i.id === j.jobId).status,
      "completed",
    );
    const article = await (await get("articles/1")).json();
    assert.equal(article.sources.length, 1);
    assert.equal(article.figure.caption, "Demonstration figure");
    const figurePath = "figures/" + article.figure.file;
    assert.equal(
      (await get(figurePath)).headers.get("content-type"),
      "image/png",
    );
    assert.equal((await fetch(origin + "/api/" + figurePath)).status, 401);
    const progress = library.jobs.find((item: any) => item.id === j.jobId);
    assert.equal(
      progress.stages.filter((s: any) => s.stage === "Reviewing").length,
      1,
    );
    assert.equal(
      progress.stages.find((s: any) => s.stage === "Reviewing").count,
      2,
    );
    assert.equal(
      (await get("covers/1")).headers.get("content-type"),
      "image/webp",
    );
    assert.equal(
      (await (await get("suggest?q=gravit")).json()).articles.length,
      1,
    );
    assert.deepEqual(
      await (
        await post("search", { query: "Gravitational time dilation" })
      ).json(),
      { articleId: 1 },
    );
    const { tick } = await import("../server/queue.ts");
    const { fixture } = await import("./fixture.ts");
    const rev = article.revisions[0].id;
    const select = {
      revision: rev,
      section: 0,
      paragraph: 0,
      index: 0,
      sentence: article.content.sections[0].paragraphs[0].text,
    };
    const endpoint = "articles/1/sentence";
    assert.equal(
      (await post(endpoint, { ...select, action: "reconsider" })).status,
      400,
    );
    assert.equal(
      (
        await post(endpoint, {
          ...select,
          sentence: "invented",
          action: "ask",
          question: "What?",
        })
      ).status,
      409,
    );
    const ask = await (
      await post(endpoint, {
        ...select,
        action: "ask",
        question: "What about other systems?",
      })
    ).json();
    const askJob = one("SELECT * FROM jobs WHERE id=?", ask.jobId)!;
    assert.equal(askJob.article_id, null);
    assert.equal(JSON.parse(askJob.state).selection.originId, 1);
    await post("jobs/" + ask.jobId + "/cancel", {});
    await post("jobs/clear-cancelled", {});
    assert.ok(
      !(await (await get("library")).json()).jobs.some(
        (j: any) => j.id === ask.jobId,
      ),
    );
    assert.equal(
      one("SELECT status FROM jobs WHERE id=?", ask.jobId)!.status,
      "cancelled",
    );
    for (let n = 0; n < 2; n++) {
      const latest = await (await get("articles/1")).json();
      const body = {
        ...select,
        revision: latest.revisions[0].id,
        action: "visualize",
      };
      const job = await (await post(endpoint, body)).json();
      assert.ok(job.jobId);
      assert.deepEqual(await (await post(endpoint, body)).json(), job);
      if (n === 0) {
        await tick({
          ...fixture,
          findSectionFigure: async () => ({
            ...article.figure,
            kind: "photograph",
          }),
        });
        assert.equal(
          one("SELECT count(*) n FROM calls WHERE job_id=?", job.jobId)!.n,
          0,
        );
      } else {
        await tick({
          ...fixture,
          findSectionFigure: async (_s, _d, previous) => {
            assert.equal(previous, article.figure.file);
            return null;
          },
        });
        assert.equal(
          one("SELECT stage FROM jobs WHERE id=?", job.jobId)!.stage,
          "Illustrating",
        );
        await tick(fixture);
      }
      const edition = await (await get("articles/1")).json();
      assert.equal(edition.sectionFigures.length, 1);
      assert.equal(edition.reviewed, article.reviewed);
      assert.equal(
        (await get("figures/" + edition.sectionFigures[0].file)).headers.get(
          "content-type",
        ),
        n === 0 ? "image/png" : "image/webp",
      );
    }
    assert.equal(
      (await post(endpoint, { ...select, action: "expand" })).status,
      409,
    );
    assert.equal(
      (await (await get("articles/1?revision=" + rev)).json()).sectionFigures
        .length,
      0,
    );
    const edition = (await (await get("articles/1")).json()).revisions[0].id;
    const scopeRoute = "articles/1/scope",
      splitRoute = "articles/1/split";
    assert.equal((await post(splitRoute, { revision: edition })).status, 409);
    assert.ok(
      (await (await post(scopeRoute, { revision: edition })).json()).jobId,
    );
    await tick({
      ...fixture,
      perform: async () => ({
        data: {
          split: { title: "Companion example", reason: "Distinct subject" },
        },
        usage: { cost: 0.001 },
      }),
    });
    assert.equal(
      (await (await get("articles/1")).json()).scope.proposal.title,
      "Companion example",
    );
    const splitJob = await (
      await post(splitRoute, { revision: edition })
    ).json();
    assert.deepEqual(
      await (await post(splitRoute, { revision: edition })).json(),
      splitJob,
    );
    for (let i = 0; i < 25 && (await tick(fixture)); i++) {}
    assert.equal(
      one("SELECT status FROM jobs WHERE id=?", splitJob.jobId)!.status,
      "completed",
    );
    const original = await (await get("articles/1")).json();
    assert.ok(
      original.related.some(
        (v: any) => v.id === 2 && v.title === "Companion example",
      ),
    );
    assert.ok(
      (await (await get("articles/2")).json()).related.some(
        (v: any) => v.id === 1,
      ),
    );
    // The targeted revision keeps the other passages and requires fresh evidence.
    const expand = await (
      await post(endpoint, {
        ...select,
        revision: original.revisions[0].id,
        action: "expand",
      })
    ).json();
    const richer = " A second, independently supported example.";
    const targeted = {
      ...fixture,
      perform: async (stage: string, input: any, hooks: any) => {
        const result = await fixture.perform(stage, input, hooks);
        if (stage === "Researching")
          result.data.sources[0].url = "https://example.org/additional";
        if (stage === "Editing" && input.selection.action === "expand") {
          result.data.sections = [
            {
              heading: "Example",
              paragraphs: [
                { text: select.sentence + richer, citations: [1, 2] },
              ],
            },
          ];
        }
        if (stage === "Editing" && input.selection.action === "reconsider")
          result.data.summary = "A revised introduction.";
        return result;
      },
    };
    for (let i = 0; i < 12 && (await tick(targeted)); i++) {}
    assert.equal(
      one("SELECT status FROM jobs WHERE id=?", expand.jobId)!.status,
      "completed",
    );
    const expanded = await (await get("articles/1")).json();
    assert.ok(expanded.content.sections[0].paragraphs[0].text.includes(richer));
    assert.equal(expanded.content.summary, original.content.summary);
    const reconsider = await (
      await post(endpoint, {
        revision: expanded.revisions[0].id,
        section: -1,
        paragraph: 0,
        index: 0,
        sentence: expanded.content.summary,
        action: "reconsider",
      })
    ).json();
    assert.ok(reconsider.jobId);
    for (let i = 0; i < 12 && (await tick(targeted)); i++) {}
    const reconsidered = await (await get("articles/1")).json();
    assert.equal(reconsidered.content.summary, "A revised introduction.");
    assert.deepEqual(reconsidered.content.sections, expanded.content.sections);
    // A keep decision on an already-published edition can be overridden independently.
    const kept = reconsidered.revisions[0].id;
    run(
      "UPDATE revisions SET metadata=json_set(metadata,'$.review.split',NULL) WHERE id=?",
      kept,
    );
    const choicesRoute = "articles/1/split-options";
    const gather = await (await post(choicesRoute, { revision: kept })).json();
    assert.ok(gather.jobId);
    assert.equal(
      (await (await post(choicesRoute, { revision: kept })).json()).jobId,
      gather.jobId,
    );
    const options = [
      { title: "One example", reason: "First facet" },
      { title: "Another example", reason: "Second facet" },
    ];
    await tick({
      ...fixture,
      perform: async (stage) => {
        assert.equal(stage, "Proposing split titles");
        return { data: { options }, usage: { cost: 0.001 } };
      },
    });
    assert.deepEqual(
      (await (await get(choicesRoute + "?revision=" + kept)).json()).options,
      options,
    );
    assert.equal(
      (await post(splitRoute, { revision: kept, title: "Forged title" }))
        .status,
      409,
    );
    assert.equal(
      (await post(splitRoute, { revision: edition, title: options[1].title }))
        .status,
      409,
    );
    const alternative = await (
      await post(splitRoute, { revision: kept, title: options[1].title })
    ).json();
    assert.equal(
      JSON.parse(
        one("SELECT state FROM jobs WHERE id=?", alternative.jobId)!.state,
      ).splitBrief.companion,
      options[1].title,
    );
    assert.equal(
      (await post(splitRoute, { revision: kept, title: options[0].title }))
        .status,
      409,
    );
    const refresh = await (await post("articles/1/update", {})).json();
    assert.ok(refresh.jobId);
    assert.deepEqual(
      await (await post("articles/1/update", {})).json(),
      refresh,
    );
    assert.equal(
      one("SELECT stage FROM jobs WHERE id=?", refresh.jobId)!.stage,
      "Researching",
    );
    // A typical duration needs comparable observations from independent jobs.
    run("UPDATE jobs SET status='running' WHERE id=?", refresh.jobId);
    run(
      "INSERT INTO calls(job_id,stage,model,created,status,reserved) VALUES(?,'Researching','timing-fixture',datetime('now'),'open',0)",
      refresh.jobId,
    );
    for (const duration of [1000, 9000, 3000]) {
      const past = run(
        "INSERT INTO jobs(kind,query,term,stage,status,created,updated) VALUES('article','fixture','fixture','Published','completed',datetime('now'),datetime('now'))",
      ).lastInsertRowid;
      run(
        "INSERT INTO calls(job_id,stage,model,created,status,reserved,output,duration) VALUES(?,'Researching','timing-fixture',datetime('now'),'settled',0,1,?)",
        past,
        duration,
      );
      const activity = (await (await get("library")).json()).jobs.find(
        (item: any) => item.id === refresh.jobId,
      );
      assert.equal(activity.typicalMs, duration === 3000 ? 3000 : undefined);
    }
    run("UPDATE jobs SET status='budget' WHERE id=?", refresh.jobId);
    assert.equal(
      (await post("jobs/" + refresh.jobId + "/fund", { allowance: 3 }, "bad"))
        .status,
      403,
    );
    assert.equal(
      (await post("jobs/" + refresh.jobId + "/fund", { allowance: 3 })).status,
      200,
    );
    assert.equal(
      (await post("jobs/" + refresh.jobId + "/fund", { allowance: 3 })).status,
      409,
    );
    assert.equal(
      one("SELECT allowance FROM articles WHERE id=1")!.allowance,
      6,
    );
    const secretPaths = [
      "/.env",
      "/server/provider.ts",
      "/data/library.sqlite",
      "/api/config",
    ];
    for (const path of secretPaths)
      assert.equal(
        (await fetch(origin + path, { headers: { cookie } })).status,
        404,
      );
    assert.equal((await post("logout", {})).status, 200);
    assert.equal((await get("articles/1")).status, 401);
  } finally {
    await stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
