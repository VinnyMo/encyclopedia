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
