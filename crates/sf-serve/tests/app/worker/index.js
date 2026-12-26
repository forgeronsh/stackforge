// A small app without the SDK, written against host-api/1 and the C4 callbacks only: what the
// Local Runtime test (tests/dev.rs) runs on Bun.
async function call(env, op, resource, args, ctx) {
  const response = await fetch(`http://host/host-api/1/${op}`, {
    method: "POST",
    unix: env.host.url.slice("unix:".length),
    headers: { authorization: `Bearer ${env.host.token}`, "content-type": "application/json" },
    body: JSON.stringify({ resource, args, ...(ctx ? { ctx } : {}) }),
  });
  return response.json();
}

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ctx = {
      request_id: request.headers.get("x-stackforge-request-id") ?? "none",
      ticket: request.headers.get("x-stackforge-ticket") ?? undefined,
    };
    if (url.pathname === "/__stackforge/host/run") {
      const { run, steps, ticket } = await request.json();
      // As an app built before runs, for its crons.
      if (run.kind === "cron") return json({ error: "not found" }, 404);
      const batch = (statements, work) =>
        call(
          env,
          "database.batch",
          "main",
          { statements, work: { run: { id: run.id, attempt: run.attempt }, ...work } },
          { request_id: run.id, ticket },
        );
      if (run.input.ask && steps.length === 0) {
        await batch([], { waits: [{ step: "chief", approval: run.input.ask }], park: true });
        return json({ state: "done" });
      }
      if (run.kind === "workflow") {
        if (steps.length === 0) {
          const at = new Date(Date.now() + run.input.rest).toISOString();
          await batch([], { waits: [{ step: "rest", at }], park: true });
          return json({ state: "done" });
        }
        const version = await Bun.file(new URL("../assets/version.txt", import.meta.url)).text();
        const sql = "INSERT INTO notes (text) VALUES (?)";
        await batch([{ sql, params: [`${run.name} on ${version}`] }], { end: true });
        return json({ state: "done" });
      }
      if (steps.length === 0) {
        const insert = {
          sql: "INSERT INTO notes (text) VALUES (?)",
          params: [run.input.text ?? run.input.data.value[0].id],
        };
        await batch([insert], { step: { name: "note", value: run.tries } });
      }
      if (run.input.crash && steps.length === 0) process.exit(3);
      if (run.input.slow) await new Promise((done) => setTimeout(done, run.input.slow));
      if (run.input.fail) return json({ state: "failed", error: "CONFLICT: Not now." });
      await batch([], { end: true });
      return json({ state: "done" });
    }
    if (url.pathname === "/__stackforge/host/replay") {
      // `follows` still rests at the same place, `changes` now waits for something else.
      const { run } = await request.json();
      const name = run.name === "follows" ? "rest" : "pause";
      return json({ state: "replayed", next: [{ name, kind: "sleep" }], unknown: [] });
    }
    if (url.pathname === "/run" && request.method === "POST") {
      const input = await request.json();
      if (input.workflow !== undefined) {
        const start = [{ id: crypto.randomUUID(), kind: "workflow", name: input.workflow, input }];
        const work = { start };
        return json(await call(env, "database.batch", "main", { statements: [], work }, ctx));
      }
      const id = crypto.randomUUID();
      const kind = input.in === undefined ? "event" : "timer";
      const name = kind === "timer" ? "reminders" : "write";
      const at = new Date(Date.now() + (input.in ?? 0)).toISOString();
      const work = { start: [{ id, kind, name, at, input }] };
      const kept = await call(env, "database.batch", "main", { statements: [], work }, ctx);
      return json(kept.ok ? { id } : kept);
    }
    if (url.pathname === "/mail/send") {
      const to = [{ email: "gone@acme.test" }];
      return json(
        await call(env, "email.send", null, { id: "eml_1", to, subject: "s", text: "t" }, ctx),
      );
    }
    if (url.pathname === "/mail/state")
      return json(await call(env, "email.get", null, { id: "eml_1" }, ctx));
    if (url.pathname.startsWith("/run/")) {
      const [name, id] = url.pathname.slice(5).split("/");
      const found = await call(env, "database.run", "main", { name, id }, ctx);
      return json(found.result.run);
    }
    if (url.pathname === "/__stackforge/host/queue") {
      const delivery = await request.json();
      for (const message of delivery.messages) {
        await call(
          env,
          "kv.put",
          "main",
          { key: `seen:${message.body.note}`, value: "yes" },
          {
            request_id: message.id,
            ticket: delivery.ticket,
          },
        );
      }
      return json({ ack: delivery.messages.map((m) => m.id), retry: [] });
    }
    if (url.pathname === "/__stackforge/host/schedule") {
      const fire = await request.json();
      if (fire.payload?.fail) {
        return json({ ok: false, error: { code: "CONFLICT", message: "Not now." } }, 409);
      }
      const jobCtx = { request_id: fire.run_id, ticket: fire.ticket };
      const step = await call(
        env,
        "step.get",
        fire.schedule,
        { run_id: fire.run_id, step: "mark" },
        jobCtx,
      );
      if (!step.result.found) {
        await call(
          env,
          "kv.put",
          "main",
          { key: `fired:${fire.payload?.tag ?? fire.schedule}`, value: fire.run_id },
          jobCtx,
        );
        await call(
          env,
          "step.put",
          fire.schedule,
          { run_id: fire.run_id, step: "mark", value: true },
          jobCtx,
        );
      }
      return json({ ok: true });
    }
    if (url.pathname === "/origin") return json(env.origin);
    if (url.pathname === "/pid") return json(process.pid);
    if (url.pathname === "/ai") {
      // The answer of a model as it comes: a JSON object per line, the reply last.
      const response = await fetch("http://host/host-api/1/stream/ai.generate", {
        method: "POST",
        unix: env.host.url.slice("unix:".length),
        headers: { authorization: `Bearer ${env.host.token}` },
        body: JSON.stringify({
          resource: null,
          args: {
            model: "fast",
            messages: [{ role: "user", content: [{ type: "text", text: "Sum up my notes." }] }],
          },
          ctx,
        }),
      });
      const lines = (await response.text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const last = lines.pop();
      return json({ said: lines.map((line) => line.text).join(""), last });
    }
    if (url.pathname === "/closed") {
      // What the app's code may not do by itself, as on Forgeron Cloud.
      const refused = {};
      const tries = {
        fetch: () => fetch("https://example.com/path?key=k"),
        socket: () => new WebSocket("wss://example.com"),
      };
      for (const [name, attempt] of Object.entries(tries)) {
        try {
          await attempt();
          refused[name] = null;
        } catch (error) {
          refused[name] = error.message;
        }
      }
      const inline = await (await fetch("data:text/plain,inline")).text();
      return json({ ...refused, env: Object.keys(process.env), inline });
    }
    if (url.pathname === "/slow") {
      await new Promise((done) => setTimeout(done, 1000));
      return json("slow");
    }
    if (url.pathname === "/crash") {
      // Out of the request: nothing catches it, and the process exits.
      setTimeout(() => {
        throw new Error("crashed on purpose");
      }, 10);
      return json("soon");
    }
    if (url.pathname === "/block") {
      // A stuck event loop, for the server's watchdog.
      for (;;);
    }
    if (url.pathname === "/notes" && request.method === "POST") {
      const { text } = await request.json();
      const insert = await call(
        env,
        "database.query",
        "main",
        { sql: "INSERT INTO notes (text) VALUES (?)", params: [text] },
        ctx,
      );
      const id = insert.result.meta.last_row_id;
      await call(env, "queue.send", "main", { body: { note: id } }, ctx);
      return json({ id });
    }
    if (url.pathname === "/notes") {
      const rows = await call(
        env,
        "database.query",
        "main",
        { sql: "SELECT id, text FROM notes ORDER BY id" },
        ctx,
      );
      return json(rows.result.rows);
    }
    if (url.pathname.startsWith("/kv/")) {
      const got = await call(env, "kv.get", "main", { key: url.pathname.slice(4) }, ctx);
      return json(got.result.value);
    }
    if (url.pathname === "/later") {
      const at = url.searchParams.get("in") ?? "500";
      const runAt = new Date(Date.now() + Number(at)).toISOString();
      const fail = url.searchParams.has("fail");
      const set = await call(
        env,
        "schedule.at",
        "reminders",
        { run_at: runAt, payload: { tag: "soon", ...(fail ? { fail } : {}) } },
        ctx,
      );
      return json(set);
    }
    if (url.pathname === "/forbidden") {
      const refused = await call(env, "kv.get", "other", { key: "x" }, ctx);
      return json(refused.error.kind);
    }
    if (url.pathname === "/forged") {
      const refused = await call(
        env,
        "kv.get",
        "main",
        { key: "x" },
        { request_id: "r", ticket: "tkt_forged" },
      );
      return json(refused.error.kind);
    }
    // A stand-in for the SDK's MCP endpoint (tests/mcp.rs): tools by the caller's levels.
    if (url.pathname === "/mcp" && request.method === "POST") {
      const actor = JSON.parse(request.headers.get("x-stackforge-actor") ?? "null");
      const levels = actor?.levels ?? [];
      const message = await request.json();
      const reply = (result) => json({ jsonrpc: "2.0", id: message.id, result });
      const tools = [
        { name: "notes_whoami", description: "Who calls.", inputSchema: { type: "object" } },
      ];
      if (levels.includes("admin")) {
        tools.push({
          name: "notes_purge",
          description: "Admins only.",
          inputSchema: { type: "object" },
        });
      }
      if (message.method === "tools/list") return reply({ tools });
      if (message.method === "tools/call") {
        const name = message.params?.name;
        if (request.headers.get("mcp-name") !== name || !tools.some((t) => t.name === name)) {
          return json({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `Unknown tool: ${name}` },
          });
        }
        const kv = await call(env, "kv.get", "main", { key: "x" }, ctx);
        return reply({
          content: [{ type: "text", text: `${actor.name} ${kv.ok}` }],
          structuredContent: {
            id: actor.id,
            levels,
            arguments: message.params.arguments ?? null,
            hostOk: kv.ok,
          },
          isError: message.params.arguments?.fail === true,
        });
      }
      return json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "no" } });
    }
    if (url.pathname === "/actor") {
      return json(JSON.parse(request.headers.get("x-stackforge-actor") ?? "null"));
    }
    if (url.pathname === "/headers") return json(Object.fromEntries(request.headers));
    if (url.pathname === "/notify") {
      const args = await request.json();
      return json(await call(env, "notification.send", null, args, ctx));
    }
    if (url.pathname.startsWith("/connector/")) {
      const name = url.pathname.slice("/connector/".length);
      const status = await call(env, "connector.status", name, {}, ctx);
      return json([status, await call(env, "connector.fetch", name, { path: "/me" }, ctx)]);
    }
    if (url.pathname === "/secret") {
      const secret = await call(env, "secret.get", "NOTES_KEY", {}, ctx);
      return json(secret.ok ? secret.result.value.length : secret.error.kind);
    }
    if (url.pathname === "/blob") {
      const put = await fetch("http://host/host-api/1/blob/main/a%2Fb.txt", {
        method: "PUT",
        unix: env.host.url.slice("unix:".length),
        headers: {
          authorization: `Bearer ${env.host.token}`,
          "content-type": "text/plain",
          "x-sf-meta-owner": "lea",
        },
        body: "hello blob",
      });
      const got = await fetch("http://host/host-api/1/blob/main/a%2Fb.txt", {
        unix: env.host.url.slice("unix:".length),
        headers: { authorization: `Bearer ${env.host.token}`, range: "bytes=6-9" },
      });
      return json({
        put: put.status,
        status: got.status,
        body: await got.text(),
        owner: got.headers.get("x-sf-meta-owner"),
      });
    }
    return json({ error: "not found" }, 404);
  },
};
