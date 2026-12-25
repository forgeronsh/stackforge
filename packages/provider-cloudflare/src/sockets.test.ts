import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, test } from "vitest";

import { startWorkerd, type Workerd } from "./testing.ts";

let workerd: Workerd;
let server: Server;
let connections = 0;

/** A certificate of the day for `localhost`, which is its own authority. */
function certificate() {
  const dir = mkdtempSync(join(tmpdir(), "sf-tls-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  const args = "req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost";
  const names = ["-addext", "subjectAltName=DNS:localhost"];
  execFileSync("openssl", [...args.split(" "), ...names, "-keyout", key, "-out", cert], {
    stdio: "ignore",
  });
  const read = { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  rmSync(dir, { recursive: true });
  return read;
}

/** A PostgreSQL that offers TLS, lets anyone in and finds nothing. */
function postgres(tls: { key: string; cert: string }): Server {
  return createServer((clear) => {
    connections += 1;
    clear.on("error", () => undefined);
    clear.once("data", () => {
      const socket: Socket = new TLSSocket(clear, { isServer: true, ...tls });
      let kept = Buffer.alloc(0);
      let begun = false;
      socket.on("error", () => undefined);
      socket.on("data", (bytes) => {
        kept = Buffer.concat([kept, bytes]);
        for (;;) {
          const from = begun ? 1 : 0;
          if (kept.length < from + 4) return;
          const size = from + kept.readUInt32BE(from);
          if (kept.length < size) return;
          const letter = begun ? String.fromCharCode(kept[0]!) : "";
          kept = kept.subarray(size);
          if (!begun) socket.write("R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I");
          if (letter === "E") socket.write("C\0\0\0\x0dSELECT 0\0");
          if (letter === "S") socket.write("Z\0\0\0\x05T");
          if (letter === "Q") socket.write("Z\0\0\0\x05I");
          begun = true;
        }
      });
      clear.write("S");
    });
  });
}

beforeAll(async () => {
  const tls = certificate();
  server = postgres(tls);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  workerd = await startWorkerd({
    entry: fileURLToPath(new URL("../test/sql-worker.ts", import.meta.url)),
    durableObjects: { SQL: "SqlObject" },
    authority: tls.cert,
  });
}, 60_000);

afterAll(async () => {
  await workerd.dispose();
  server.close();
});

const ask = async (host: string) => {
  const { port } = server.address() as AddressInfo;
  const query = { engine: "postgres", host, port, database: "shop", user: "app", password: "" };
  const reply = await workerd.fetch("/", {
    method: "POST",
    body: JSON.stringify({ ...query, write: false, sql: "select 1 where false", params: [] }),
  });
  return reply.json();
};

test("a statement goes over TLS, and the connection serves again", async () => {
  expect(await ask("localhost")).toMatchObject({ rows: [], affected: 0 });
  expect(await ask("localhost")).toMatchObject({ rows: [], affected: 0 });
  expect(connections).toBe(1);
});

test("a certificate for another name ends the connection", async () => {
  expect(await ask("127.0.0.1")).toMatchObject({ kind: "unavailable" });
});
