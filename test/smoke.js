// Starts the server over stdio against both example specs and calls every tool.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";

async function run(spec, checks) {
  const transport = new StdioClientTransport({ command: "node", args: ["src/index.js", spec], env: { ...process.env, ALLOW_CALLS: "true" } });
  const client = new Client({ name: "smoke", version: "0" });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { ok: !r.isError, text: r.content[0].text, data: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  await checks(call, client);
  await client.close();
  console.log("ok:", spec);
}

await run("examples/shop.openapi.yaml", async (call, client) => {
  const tools = (await client.listTools()).tools.map(t => t.name).sort();
  assert.deepEqual(tools, ["api_overview", "call_endpoint", "get_endpoint", "get_schema", "list_endpoints", "reload_spec", "search_endpoints"]);

  const o = (await call("api_overview")).data;
  assert.equal(o.baseUrl, "https://api.example.com/v1");
  assert.equal(o.endpointCount, 6);
  assert.equal(o.auth[0].scheme, "bearer");

  assert.equal((await call("list_endpoints", { tag: "orders" })).data.count, 2);

  const s = (await call("search_endpoints", { query: "refund order" })).data;
  assert.equal(s[0].operationId, "refundOrder");

  const d = (await call("get_endpoint", { method: "get", path: "/products/{productId}" })).data;
  assert.equal(d.parameters[0].name, "productId");
  assert.equal(d.responses["404"].schema.title, "Error");
  // Product refers to itself: must stop, not loop
  assert.equal(d.responses["200"].schema.properties.related.items.$ref, "Product");

  const ord = (await call("get_endpoint", { method: "POST", path: "/orders" })).data;
  assert.equal(ord.requestBody.schema.title, "NewOrder");

  const list = (await call("get_endpoint", { method: "GET", path: "/products" })).data;
  assert.equal(list.parameters[0].name, "page");

  assert.equal((await call("get_schema", { name: "order" })).data.name, "Order");
  assert.equal((await call("get_schema", { name: "Nope" })).ok, false);
  assert.equal((await call("get_endpoint", { method: "GET", path: "/nope" })).ok, false);

  const w = await call("call_endpoint", { method: "POST", path: "/orders", body: {} });
  assert.equal(w.ok, false);
  assert.match(w.text, /Only GET/);
});

await run("examples/pets.swagger.json", async call => {
  const o = (await call("api_overview")).data;
  assert.equal(o.baseUrl, "https://clinic.example.com/api");
  assert.equal(o.specFormat, "Swagger 2.0");
  const add = (await call("get_endpoint", { method: "POST", path: "/pets" })).data;
  assert.equal(add.requestBody.schema.title, "Pet");
  const v = (await call("get_endpoint", { method: "GET", path: "/visits/{visitId}" })).data;
  assert.equal(v.parameters[0].schema.type, "integer");
  assert.equal(v.responses["200"].schema.properties.pet.title, "Pet");
});

console.log("all good");
