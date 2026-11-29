import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { hash } from "./auth.ts";
import { one, run } from "./db.ts";
if (one("SELECT id FROM owner")) {
  console.log("Owner already established.");
  process.exit(0);
}
if (!process.stdin.isTTY)
  throw new Error("Run owner setup at an interactive terminal");
const tty = createInterface({ input: process.stdin, terminal: false });
function echo(on: boolean) {
  if (
    spawnSync("stty", [on ? "echo" : "-echo"], { stdio: "inherit" }).status !==
    0
  )
    throw new Error("Cannot control terminal echo");
}
process.on("SIGINT", () => process.exit(130));
process.on("exit", () => echo(true));
echo(false);
try {
  process.stdout.write("New owner password (16 or more characters): ");
  const password = await tty.question("");
  process.stdout.write("\nRepeat password: ");
  if (password.length < 16 || password !== (await tty.question("")))
    throw new Error("Password too short or mismatch");
  run("INSERT INTO owner VALUES(1,?)", await hash(password));
  console.log("\nOwner created.");
} finally {
  echo(true);
  tty.close();
}
