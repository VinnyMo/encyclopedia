import {
  randomBytes,
  scrypt as derive,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { promisify } from "node:util";
import { one, run, transaction } from "./db.ts";
const scrypt = promisify(derive);
export async function hash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return (
    salt + ":" + ((await scrypt(password, salt, 64)) as Buffer).toString("hex")
  );
}
export async function valid(password: string) {
  const [salt, expected] = String(
    one("SELECT hash FROM owner WHERE id=1")?.hash ?? "disabled:",
  ).split(":");
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  return (
    expected.length === 128 &&
    timingSafeEqual(actual, Buffer.from(expected, "hex"))
  );
}
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export function session() {
  const token = randomBytes(32).toString("hex"),
    csrf = randomBytes(32).toString("hex");
  run("DELETE FROM sessions WHERE expires<=?", Date.now());
  run(
    "INSERT INTO sessions VALUES(?,?,?)",
    digest(token),
    csrf,
    Date.now() + 7 * 86400000,
  );
  return { token, csrf };
}
export function allowed(kind: string, max: number, interval: number) {
  return transaction(() => {
    const t = Date.now(),
      old = one("SELECT * FROM limits WHERE kind=?", kind);
    if (!old || old.start + interval <= t) {
      run("INSERT OR REPLACE INTO limits VALUES(?,?,1)", kind, t);
      return true;
    }
    if (old.count >= max) return false;
    run("UPDATE limits SET count=count+1 WHERE kind=?", kind);
    return true;
  });
}
