import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import express from "express";
import { ingestAuth } from "./ingestAuth";

const app = express();
app.use("/api/threads", ingestAuth, (_req, res) => { res.json({ threads: [] }); });
let base = "";
const server = app.listen(0, "127.0.0.1");
before(async () => {
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/threads`;
});
after(() => { server.close(); });

const get = (token?: string, path = "") => fetch(base + path, token ? { headers: { authorization: `Bearer ${token}` } } : {}).then((r) => r.status);

test("conversation routes answer only the shared token", async () => {
  process.env.INGEST_TOKEN = "right-token";
  assert.equal(await get(), 401);
  assert.equal(await get("wrong-token"), 401);
  assert.equal(await get(undefined, "/abc/messages"), 401);
  assert.equal(await get("right-token"), 200);
});

test("with no token configured the routes are closed, not open", async () => {
  delete process.env.INGEST_TOKEN;
  assert.equal(await get(), 503);
  assert.equal(await get("anything"), 503);
});

test("server.ts puts the gate in front of every conversation route", () => {
  const source = readFileSync(join(process.cwd(), "src/server.ts"), "utf8");
  for (const path of ["/api/chat", "/api/threads"]) assert.ok(source.includes(`app.use("${path}", ingestAuth, `), path);
});

test("every report write asks for the token; reads stay open", () => {
  const source = readFileSync(join(process.cwd(), "src/routes/reports.ts"), "utf8");
  const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\("[^"]+", (ingestAuth, )?/g)];
  assert.ok(routes.length >= 6);
  for (const [text, method, gate] of routes) assert.equal(Boolean(gate), method !== "get", text);
});
