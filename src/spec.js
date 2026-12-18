// Loads a Swagger 2.0 or OpenAPI 3.x spec and turns it into something
// an AI assistant can search and read without drowning in $refs.

import { readFile } from "node:fs/promises";
import YAML from "yaml";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

export async function loadSpec(source, headers = {}) {
  let text;
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { headers });
    if (!res.ok) throw new Error(`Could not fetch spec: ${res.status} ${res.statusText}`);
    text = await res.text();
  } else {
    text = await readFile(source, "utf8");
  }
  const trimmed = text.trim();
  const doc = trimmed.startsWith("{") ? JSON.parse(trimmed) : YAML.parse(trimmed);
  if (!doc || (!doc.openapi && !doc.swagger)) {
    throw new Error("This doesn't look like a Swagger or OpenAPI document.");
  }
  return new Spec(doc, source);
}

export class Spec {
  constructor(doc, source) {
    this.doc = doc;
    this.source = source;
    this.isV2 = !!doc.swagger;
    this.endpoints = [];
    for (const [path, item] of Object.entries(doc.paths || {})) {
      const shared = item.parameters || [];
      for (const method of METHODS) {
        const op = item[method];
        if (!op) continue;
        this.endpoints.push({
          method: method.toUpperCase(),
          path,
          operationId: op.operationId || "",
          summary: op.summary || "",
          description: op.description || "",
          tags: op.tags && op.tags.length ? op.tags : ["untagged"],
          deprecated: !!op.deprecated,
          op,
          shared,
        });
      }
    }
  }

  // Where real requests should go. Can be overridden with BASE_URL.
  baseUrl() {
    const d = this.doc;
    if (this.isV2) {
      if (!d.host) return "";
      const scheme = (d.schemes && d.schemes[0]) || "https";
      return `${scheme}://${d.host}${d.basePath || ""}`;
    }
    const s = d.servers && d.servers[0];
    if (!s) return "";
    let url = s.url;
    for (const [k, v] of Object.entries(s.variables || {})) url = url.replace(`{${k}}`, v.default);
    return url;
  }

  schemas() {
    return this.isV2 ? this.doc.definitions || {} : (this.doc.components && this.doc.components.schemas) || {};
  }

  securitySchemes() {
    return this.isV2 ? this.doc.securityDefinitions || {} : (this.doc.components && this.doc.components.securitySchemes) || {};
  }

  overview() {
    const info = this.doc.info || {};
    const tags = {};
    for (const e of this.endpoints) for (const t of e.tags) tags[t] = (tags[t] || 0) + 1;
    const tagDocs = Object.fromEntries((this.doc.tags || []).map(t => [t.name, t.description || ""]));
    return {
      title: info.title || "",
      version: info.version || "",
      description: info.description || "",
      specFormat: this.isV2 ? `Swagger ${this.doc.swagger}` : `OpenAPI ${this.doc.openapi}`,
      baseUrl: this.baseUrl(),
      endpointCount: this.endpoints.length,
      tags: Object.entries(tags).map(([name, count]) => ({ name, count, description: tagDocs[name] || "" })),
      auth: Object.entries(this.securitySchemes()).map(([name, s]) => ({
        name,
        type: s.type,
        in: s.in,
        headerName: s.name,
        scheme: s.scheme,
      })),
      schemaCount: Object.keys(this.schemas()).length,
    };
  }

  list({ tag, method } = {}) {
    return this.endpoints
      .filter(e => !tag || e.tags.some(t => t.toLowerCase() === tag.toLowerCase()))
      .filter(e => !method || e.method === method.toUpperCase())
      .map(short);
  }

  // Plain keyword search, scored so the closest matches come first.
  search(query, limit = 15) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = [];
    for (const e of this.endpoints) {
      const fields = [
        [e.path.toLowerCase(), 3],
        [e.operationId.toLowerCase(), 3],
        [e.summary.toLowerCase(), 2],
        [e.tags.join(" ").toLowerCase(), 2],
        [e.description.toLowerCase(), 1],
        [paramNames(e).join(" ").toLowerCase(), 1],
      ];
      let score = 0;
      for (const w of words) for (const [text, weight] of fields) if (text.includes(w)) score += weight;
      if (score) scored.push([score, e]);
    }
    return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([score, e]) => ({ ...short(e), score }));
  }

  find(method, path) {
    const m = method.toUpperCase();
    return this.endpoints.find(e => e.method === m && e.path === path)
      || this.endpoints.find(e => e.method === m && e.path.toLowerCase() === path.toLowerCase());
  }

  // Full detail for one endpoint, with $refs resolved to a sensible depth.
  detail(e, depth = 4) {
    const op = e.op;
    const params = [...e.shared, ...(op.parameters || [])].map(p => this.resolve(p, depth));
    const out = {
      method: e.method,
      path: e.path,
      operationId: e.operationId,
      summary: e.summary,
      description: e.description,
      tags: e.tags,
      deprecated: e.deprecated || undefined,
      parameters: params
        .filter(p => p.in !== "body")
        .map(p => ({
          name: p.name,
          in: p.in,
          required: !!p.required,
          description: p.description,
          schema: p.schema || (p.type ? { type: p.type, format: p.format, enum: p.enum, items: p.items } : undefined),
        })),
      security: op.security || this.doc.security,
    };
    if (this.isV2) {
      const body = params.find(p => p.in === "body");
      if (body) out.requestBody = { required: !!body.required, contentType: (op.consumes || this.doc.consumes || ["application/json"])[0], schema: body.schema };
      out.responses = Object.fromEntries(Object.entries(op.responses || {}).map(([code, r]) => {
        const rr = this.resolve(r, depth);
        return [code, { description: rr.description, schema: rr.schema }];
      }));
    } else {
      if (op.requestBody) {
        const rb = this.resolve(op.requestBody, depth);
        const [type, media] = Object.entries(rb.content || {})[0] || [];
        out.requestBody = { required: !!rb.required, contentType: type, schema: media && media.schema, example: media && media.example };
      }
      out.responses = Object.fromEntries(Object.entries(op.responses || {}).map(([code, r]) => {
        const rr = this.resolve(r, depth);
        const [type, media] = Object.entries(rr.content || {})[0] || [];
        return [code, { description: rr.description, contentType: type, schema: media && media.schema }];
      }));
    }
    return out;
  }

  schema(name, depth = 4) {
    const all = this.schemas();
    const key = Object.keys(all).find(k => k === name) || Object.keys(all).find(k => k.toLowerCase() === name.toLowerCase());
    if (!key) return null;
    return { name: key, schema: this.resolve(all[key], depth) };
  }

  // Follows local $refs. Stops at the depth limit or on a loop and leaves a
  // short note instead, so big specs don't blow up the answer.
  resolve(node, depth, seen = new Set()) {
    if (Array.isArray(node)) return node.map(n => this.resolve(n, depth, seen));
    if (!node || typeof node !== "object") return node;
    if (node.$ref) {
      const ref = node.$ref;
      const name = ref.split("/").pop();
      if (depth <= 0 || seen.has(ref)) return { $ref: name, note: "see get_schema for the full definition" };
      const target = this.lookup(ref);
      if (!target) return { $ref: ref, note: "could not resolve" };
      const next = new Set(seen).add(ref);
      return { title: name, ...this.resolve(target, depth - 1, next) };
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = this.resolve(v, depth, seen);
    return out;
  }

  lookup(ref) {
    if (!ref.startsWith("#/")) return null;
    let cur = this.doc;
    for (const part of ref.slice(2).split("/")) {
      cur = cur && cur[part.replace(/~1/g, "/").replace(/~0/g, "~")];
    }
    return cur;
  }
}

function short(e) {
  return {
    method: e.method,
    path: e.path,
    operationId: e.operationId || undefined,
    summary: e.summary || undefined,
    tags: e.tags,
    deprecated: e.deprecated || undefined,
  };
}

function paramNames(e) {
  return [...e.shared, ...(e.op.parameters || [])].map(p => p.name || "").filter(Boolean);
}
