import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { assertPublicUrl, isPublicAddress, publicFetch } from "./publicFetch";

test("private, loopback, link-local and mapped addresses are not public", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.17.0.1", "192.168.1.193", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "::", "::ffff:192.168.1.1", "fe80::1", "fd00::1", "64:ff9b::c0a8:101", "2002:c0a8:101::", "x"]) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ["1.1.1.1", "101.202.37.20", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(a), true, a);
});

test("alternative spellings of private hosts and other schemes are refused", () => {
  for (const u of ["http://127.1/", "http://2130706433/", "http://0x7f.1/", "http://0300.0250.1.1/", "http://[::1]/",
    "http://[::ffff:c0a8:101]/", "file:///etc/passwd", "gopher://1.1.1.1/", "nonsense"]) {
    assert.throws(() => assertPublicUrl(u), /public http/, u);
  }
  assertPublicUrl("https://a2a-builder-dev.ainetwork.ai/api/agents/x");
});

test("a name that resolves to loopback never reaches the server", async () => {
  let hits = 0;
  const server = createServer((_req, res) => { hits++; res.end("{}"); }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  await assert.rejects(publicFetch(`http://localhost:${port}/`));
  await assert.rejects(publicFetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "{}" }));
  assert.equal(hits, 0);
  server.close();
});

test("goes out through the proxy when one is set, even for localhost names", async () => {
  const seen: string[] = [];
  const proxy = createServer();
  proxy.on("connect", (req, socket) => {
    seen.push(req.url!);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as AddressInfo;
  const script = `const { publicFetch } = require(${JSON.stringify(join(__dirname, "publicFetch"))});
    (async () => { for (const u of ["https://agent.example/", "https://localhost/"]) await publicFetch(u).catch(() => {}); })();`;
  await promisify(execFile)(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), "-e", script], {
    env: { ...process.env, HTTPS_PROXY: `http://127.0.0.1:${port}`, NO_PROXY: "localhost,127.0.0.1" },
  });
  proxy.close();
  assert.deepEqual(seen, ["agent.example:443", "localhost:443"]);
});
