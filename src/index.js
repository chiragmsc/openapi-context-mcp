#!/usr/bin/env node
// openapi-context-mcp: gives Claude, Codex, Cursor and other MCP clients
// a clear view of any Swagger / OpenAPI API.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadSpec } from "./spec.js";

const env = process.env;
const source = process.argv[2] || env.OPENAPI_SPEC;

if (!source) {
  console.error("Usage: openapi-context-mcp <spec file or URL>   (or set OPENAPI_SPEC)");
  process.exit(1);
}

// Extra headers for fetching the spec and calling the API, e.g. auth.
// API_HEADERS='{"Authorization":"Bearer xyz"}'  or  API_TOKEN=xyz
let headers = {};
try {
  headers = env.API_HEADERS ? JSON.parse(env.API_HEADERS) : {};
} catch {
  console.error("API_HEADERS must be valid JSON");
  process.exit(1);
}
if (env.API_TOKEN && !headers.Authorization) headers.Authorization = `Bearer ${env.API_TOKEN}`;

const allowCalls = env.ALLOW_CALLS === "true";
const allowWrites = env.ALLOW_WRITES === "true";

let spec = await loadSpec(source, headers);

const server = new McpServer({ name: "openapi-context-mcp", version: "0.1.0" });

const reply = data => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
const fail = message => ({ content: [{ type: "text", text: message }], isError: true });

server.registerTool(
  "api_overview",
  {
    title: "API overview",
    description: "Start here. Title, version, base URL, auth, and the list of tags with how many endpoints each has.",
    inputSchema: {},
  },
  async () => reply(spec.overview())
);

server.registerTool(
  "list_endpoints",
  {
    title: "List endpoints",
    description: "List endpoints, optionally only one tag or one HTTP method. Returns method, path, operationId and summary.",
    inputSchema: {
      tag: z.string().optional().describe("Only endpoints with this tag"),
      method: z.string().optional().describe("Only this HTTP method, e.g. GET"),
    },
  },
  async ({ tag, method }) => {
    const items = spec.list({ tag, method });
    return reply({ count: items.length, endpoints: items });
  }
);

server.registerTool(
  "search_endpoints",
  {
    title: "Search endpoints",
    description: "Find endpoints by keyword across paths, operationIds, summaries, descriptions, tags and parameter names. Best matches first.",
    inputSchema: {
      query: z.string().describe("Words to look for, e.g. 'refund order'"),
      limit: z.number().int().min(1).max(50).optional(),
    },
  },
  async ({ query, limit }) => reply(spec.search(query, limit))
);

server.registerTool(
  "get_endpoint",
  {
    title: "Get endpoint",
    description: "Everything about one endpoint: parameters, request body, responses and auth, with schemas resolved.",
    inputSchema: {
      method: z.string().describe("HTTP method, e.g. POST"),
      path: z.string().describe("Path exactly as in the spec, e.g. /orders/{id}"),
      depth: z.number().int().min(1).max(8).optional().describe("How deep to expand nested schemas (default 4)"),
    },
  },
  async ({ method, path, depth }) => {
    const e = spec.find(method, path);
    if (!e) return fail(`No ${method.toUpperCase()} ${path} in this spec. Try search_endpoints.`);
    return reply(spec.detail(e, depth || 4));
  }
);

server.registerTool(
  "get_schema",
  {
    title: "Get schema",
    description: "The full definition of a named model / schema from the spec.",
    inputSchema: {
      name: z.string().describe("Schema name, e.g. Order"),
      depth: z.number().int().min(1).max(8).optional(),
    },
  },
  async ({ name, depth }) => {
    const s = spec.schema(name, depth || 4);
    if (!s) return fail(`No schema called ${name}. Known schemas: ${Object.keys(spec.schemas()).slice(0, 60).join(", ")}`);
    return reply(s);
  }
);

server.registerTool(
  "reload_spec",
  {
    title: "Reload spec",
    description: "Load the spec again, for when the API has changed.",
    inputSchema: {},
  },
  async () => {
    spec = await loadSpec(source, headers);
    return reply({ reloaded: true, endpointCount: spec.endpoints.length });
  }
);

// Calling the real API is off unless you turn it on. Read-only (GET) by default.
if (allowCalls) {
  server.registerTool(
    "call_endpoint",
    {
      title: "Call endpoint",
      description: allowWrites
        ? "Send a real request to the API."
        : "Send a real GET request to the API. Other methods are switched off on this server.",
      inputSchema: {
        method: z.string(),
        path: z.string().describe("Path as in the spec, e.g. /orders/{id}"),
        pathParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
        body: z.any().optional(),
      },
    },
    async ({ method, path, pathParams = {}, query = {}, body }) => {
      const m = method.toUpperCase();
      if (m !== "GET" && !allowWrites) return fail("Only GET is allowed. Set ALLOW_WRITES=true to allow other methods.");
      if (!spec.find(m, path)) return fail(`${m} ${path} is not in the spec.`);
      const base = (env.BASE_URL || spec.baseUrl()).replace(/\/$/, "");
      if (!base) return fail("No base URL in the spec. Set BASE_URL.");
      let p = path;
      for (const [k, v] of Object.entries(pathParams)) p = p.replace(`{${k}}`, encodeURIComponent(String(v)));
      if (/\{[^}]+\}/.test(p)) return fail(`Missing path parameters in ${p}`);
      const url = new URL(base + p);
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
      const init = { method: m, headers: { Accept: "application/json", ...headers } };
      if (body !== undefined && m !== "GET") {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      try {
        const res = await fetch(url, init);
        const text = await res.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text.slice(0, 20000); }
        return reply({ status: res.status, url: url.toString(), body: data });
      } catch (err) {
        return fail(`Request failed: ${err.message}`);
      }
    }
  );
}

await server.connect(new StdioServerTransport());
