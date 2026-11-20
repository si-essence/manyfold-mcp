#!/usr/bin/env node
/**
 * Generate manyfold.routes.json and src/operations.ts from spec/api-inventory.json.
 * The inventory is a hand-written list of Manyfold 0.154.3 HTTP routes.
 * Facts are method, path, and an operation id we assigned. Purposes are our own words.
 * The upstream OpenAPI document is not copied into this package.
 *
 *   node scripts/gen-operations.mjs
 *   node scripts/gen-operations.mjs --check
 *   node scripts/gen-operations.mjs --source-root /path/to/manyfold --check
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format, resolveConfig } from "prettier";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = join(root, "spec", "api-inventory.json");
const routesPath = join(root, "manyfold.routes.json");
const outPath = join(root, "src", "operations.ts");
const PINNED_VERSION = "0.154.3";
const PINNED_LICENSE = "AGPL-3.0";

const WRITE_GATE =
  "Requires confirm true and MANYFOLD_ALLOW_WRITES=true. Otherwise this is a dry-run preview and no HTTP write is sent.";

function r(tool, action, summary, extra = {}) {
  return {
    tool,
    action,
    write: false,
    destructive: false,
    pageOn: null,
    kind: "json",
    summary,
    ...extra,
  };
}
function w(tool, action, summary, extra = {}) {
  const destructive = extra.destructive === true;
  const warning = extra.warning ?? `${summary} ${WRITE_GATE}`;
  return {
    tool,
    action,
    write: true,
    destructive,
    summary,
    warning,
    pageOn: null,
    kind: extra.kind ?? "json",
    ...extra,
  };
}

const ID = [{ name: "id", required: true, type: "string" }];
const CREATOR = [{ name: "creator_id", required: true, type: "string" }];
const MODEL = [{ name: "model_id", required: true, type: "string" }];
const FILENAME = [{ name: "filename", required: true, type: "string" }];
const PAGE = [{ name: "page", required: false, type: "integer" }];
const LIST_Q = [
  ...PAGE,
  { name: "order", required: false, type: "string" },
  { name: "creator", required: false, type: "string" },
  { name: "collection", required: false, type: "string" },
  { name: "q", required: false, type: "string" },
  { name: "tag", required: false, type: "string[]" },
  { name: "missingtag", required: false, type: "string" },
  { name: "library", required: false, type: "string" },
];
const LINKS = [{ name: "links", required: false, type: "array" }];
const COLL_BODY = [
  { name: "name", required: false, type: "string" },
  { name: "caption", required: false, type: "string" },
  { name: "description", required: false, type: "string" },
  ...LINKS,
  { name: "creatorId", required: false, type: "string" },
  { name: "parentId", required: false, type: "string" },
  { name: "previewFileId", required: false, type: "string" },
];
const CREATOR_BODY = [
  { name: "name", required: false, type: "string" },
  { name: "slug", required: false, type: "string" },
  { name: "caption", required: false, type: "string" },
  { name: "description", required: false, type: "string" },
  ...LINKS,
];
const GROUP_BODY = [
  { name: "name", required: false, type: "string" },
  { name: "description", required: false, type: "string" },
  { name: "addMembers", required: false, type: "string[]" },
  { name: "removeMembers", required: false, type: "string[]" },
];
const MODEL_EDIT = [
  { name: "name", required: false, type: "string" },
  { name: "caption", required: false, type: "string" },
  { name: "description", required: false, type: "string" },
  ...LINKS,
  { name: "creatorId", required: false, type: "string" },
  { name: "collectionIds", required: false, type: "string[]" },
  { name: "licenseId", required: false, type: "string" },
  { name: "sensitive", required: false, type: "boolean" },
  { name: "keywords", required: false, type: "string[]" },
  { name: "previewFileId", required: false, type: "string" },
];
const UPLOAD_FILES = [{ name: "files", required: true, type: "array" }];
const MODEL_CREATE = [
  { name: "name", required: false, type: "string" },
  ...UPLOAD_FILES,
  { name: "creatorId", required: false, type: "string" },
  { name: "collectionIds", required: false, type: "string[]" },
  { name: "licenseId", required: false, type: "string" },
  { name: "sensitive", required: false, type: "boolean" },
  { name: "keywords", required: false, type: "string[]" },
];
const FILE_EDIT = [
  { name: "filename", required: false, type: "string" },
  { name: "description", required: false, type: "string" },
  { name: "caption", required: false, type: "string" },
  { name: "presupported", required: false, type: "boolean" },
  { name: "up", required: false, type: "string" },
  { name: "previewable", required: false, type: "boolean" },
  { name: "related", required: false, type: "array" },
];
const RAW_PUT = [
  { name: "contentBase64", required: true, type: "string" },
  { name: "contentType", required: true, type: "string" },
];
const TUS_CREATE = [
  { name: "uploadLength", required: true, type: "integer" },
  { name: "uploadMetadata", required: false, type: "string" },
];
const TUS_PATCH = [
  { name: "uploadOffset", required: true, type: "integer" },
  { name: "contentBase64", required: true, type: "string" },
];

/** @type {Record<string, object>} */
const MAP = {
  "GET /collections": r(
    "manyfold_collections",
    "list",
    "List collections. page selects a Hydra page. order is name, recent, or updated. creator, collection, q, tag, missingtag, and library narrow the same list the index action filters.",
    { query: LIST_Q, pageOn: "hydra" },
  ),
  "POST /collections": w(
    "manyfold_collections",
    "create",
    "Create a collection. name is required. creatorId, parentId, and previewFileId are public ids or paths.",
    { body: COLL_BODY },
  ),
  "GET /collections/{id}": r("manyfold_collections", "get", "Read one collection by public id.", {
    path: ID,
  }),
  "PATCH /collections/{id}": w(
    "manyfold_collections",
    "update",
    "Update one collection. Omitted fields stay unchanged.",
    { path: ID, body: COLL_BODY },
  ),
  "DELETE /collections/{id}": w(
    "manyfold_collections",
    "delete",
    "Delete one collection. Models in it are not deleted.",
    { destructive: true, path: ID },
  ),
  "GET /creators": r(
    "manyfold_creators",
    "list",
    "List creators. The same list filters as models apply, then creators are those attached to the filtered models.",
    { query: LIST_Q, pageOn: "hydra" },
  ),
  "POST /creators": w("manyfold_creators", "create", "Create a creator. name is required.", {
    body: CREATOR_BODY,
  }),
  "GET /creators/{id}": r("manyfold_creators", "get", "Read one creator by public id.", {
    path: ID,
  }),
  "PATCH /creators/{id}": w(
    "manyfold_creators",
    "update",
    "Update one creator. Omitted fields stay unchanged.",
    { path: ID, body: CREATOR_BODY },
  ),
  "DELETE /creators/{id}": w(
    "manyfold_creators",
    "delete",
    "Delete one creator record from the library.",
    {
      destructive: true,
      path: ID,
    },
  ),
  "GET /creators/{creator_id}/groups": r(
    "manyfold_groups",
    "list",
    "List user groups on one creator. page selects a Hydra page.",
    { path: CREATOR, query: PAGE, pageOn: "hydra" },
  ),
  "POST /creators/{creator_id}/groups": w(
    "manyfold_groups",
    "create",
    "Create a user group on a creator. addMembers takes usernames, emails, or fediverse addresses.",
    { path: CREATOR, body: GROUP_BODY },
  ),
  "GET /creators/{creator_id}/groups/{id}": r(
    "manyfold_groups",
    "get",
    "Read one user group by creator id and group id.",
    { path: [...CREATOR, ...ID] },
  ),
  "PATCH /creators/{creator_id}/groups/{id}": w(
    "manyfold_groups",
    "update",
    "Update a user group, including adding or removing members.",
    { path: [...CREATOR, ...ID], body: GROUP_BODY },
  ),
  "DELETE /creators/{creator_id}/groups/{id}": w(
    "manyfold_groups",
    "delete",
    "Delete one user group.",
    { destructive: true, path: [...CREATOR, ...ID] },
  ),
  "GET /models": r(
    "manyfold_models",
    "list",
    "List models. page selects a Hydra page. Filter with order, creator, collection, q (search), tag, missingtag, or library.",
    { query: LIST_Q, pageOn: "hydra" },
  ),
  "POST /models": w(
    "manyfold_models",
    "create",
    "Create a model from completed Tus uploads. Each file needs id, name, type, and size. A single loose file uses name. One archive per file can create several models.",
    { body: MODEL_CREATE },
  ),
  "GET /models/{id}": r(
    "manyfold_models",
    "get",
    "Read one model, including file links in hasPart and keywords (tags).",
    { path: ID },
  ),
  "PATCH /models/{id}": w(
    "manyfold_models",
    "update",
    "Update model metadata. keywords replace the tag list. collectionIds replace collection membership.",
    { path: ID, body: MODEL_EDIT },
  ),
  "DELETE /models/{id}": w(
    "manyfold_models",
    "delete",
    "Delete one model and its files from the library index.",
    { destructive: true, path: ID },
  ),
  "POST /models/{model_id}/model_files": w(
    "manyfold_files",
    "create",
    "Attach completed Tus uploads to an existing model. Each file needs id, name, type, and size.",
    { path: MODEL, body: UPLOAD_FILES },
  ),
  "GET /models/{model_id}/model_files/{id}": r(
    "manyfold_files",
    "get",
    "Read metadata for one file in a model, including contentUrl.",
    { path: [...MODEL, ...ID] },
  ),
  "PATCH /models/{model_id}/model_files/{id}": w(
    "manyfold_files",
    "update",
    "Update file metadata. up is +y or +z. related links a presupported version.",
    { path: [...MODEL, ...ID], body: FILE_EDIT },
  ),
  "DELETE /models/{model_id}/model_files/{id}": w(
    "manyfold_files",
    "delete",
    "Delete one file from a model.",
    { destructive: true, path: [...MODEL, ...ID] },
  ),
  "GET /models/{model_id}/raw/{filename}": r(
    "manyfold_files",
    "raw",
    "Download raw file bytes. Small bodies are returned as base64. Larger bodies are truncated.",
    { path: [...MODEL, ...FILENAME], kind: "binary" },
  ),
  "PUT /models/{model_id}/raw/{filename}": w(
    "manyfold_files",
    "replace",
    "Replace raw file bytes. contentType must match the stored file. contentBase64 is the new body.",
    { destructive: true, path: [...MODEL, ...FILENAME], client: RAW_PUT, kind: "raw-put" },
  ),
  "OPTIONS /upload": r(
    "manyfold_uploads",
    "capabilities",
    "Read Tus upload capabilities (version, extensions, maximum size).",
    { kind: "tus-options" },
  ),
  "POST /upload": w(
    "manyfold_uploads",
    "create",
    "Start a Tus upload. uploadLength is the total size in bytes. uploadMetadata is the Tus metadata header.",
    { client: TUS_CREATE, kind: "tus-create" },
  ),
  "HEAD /upload/{id}": r(
    "manyfold_uploads",
    "status",
    "Read the current Tus offset for an upload.",
    { path: ID, kind: "tus-head" },
  ),
  "PATCH /upload/{id}": w(
    "manyfold_uploads",
    "append",
    "Send the next Tus chunk. uploadOffset must match the current offset. contentBase64 is the chunk.",
    { path: ID, client: TUS_PATCH, kind: "tus-patch" },
  ),
};

function excludeReason(method, path) {
  const key = `${method} ${path}`;
  const reasons = {
    "GET /.well-known/nodeinfo":
      "NodeInfo discovery document. It is not the model library API this connector calls.",
    "GET /nodeinfo/2.0":
      "NodeInfo 2.0 server metadata. It is federation discovery, not library data.",
    "GET /oembed": "Generic oEmbed lookup for embedding. It is not a library management call.",
    "GET /collections/{id}.oembed":
      "oEmbed card for a collection. Embed metadata is outside this connector.",
    "GET /creators/{id}.oembed":
      "oEmbed card for a creator. Embed metadata is outside this connector.",
    "GET /models/{id}.oembed": "oEmbed card for a model. Embed metadata is outside this connector.",
  };
  return reasons[key];
}

function treeHash(files, routes) {
  const lines = [
    ...files.map((file) => `${file.path} ${file.sha256}`),
    ...routes.map((route) => `${route.method} ${route.path} ${route.operationId}`),
  ];
  return createHash("sha256")
    .update(`${lines.join("\n")}\n`)
    .digest("hex");
}

function loadInventory() {
  const inventory = JSON.parse(readFileSync(specPath, "utf8"));
  if (inventory.version !== PINNED_VERSION) {
    throw new Error(`Inventory version ${inventory.version} != ${PINNED_VERSION}`);
  }
  if (inventory.license !== PINNED_LICENSE) {
    throw new Error(`Inventory license ${inventory.license} != ${PINNED_LICENSE}`);
  }
  const hashed = treeHash(inventory.files, inventory.routes);
  if (inventory.routeTreeSha256 !== hashed) {
    throw new Error(
      `routeTreeSha256 mismatch. Inventory has ${inventory.routeTreeSha256}, computed ${hashed}.`,
    );
  }
  return inventory;
}

function verifySource(inventory, sourceRoot) {
  for (const file of inventory.files) {
    const bytes = readFileSync(join(sourceRoot, file.path));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== file.sha256) {
      throw new Error(`sha256 mismatch for ${file.path}`);
    }
  }
}

function buildRow(operation, mapped) {
  const path = mapped.path ?? [];
  const query = mapped.query ?? [];
  const body = mapped.body ?? [];
  const client = mapped.client ?? [];
  const header = mapped.header ?? [];
  const fields = [
    ...path.map((field) => ({ ...field, in: "path" })),
    ...query.map((field) => ({ ...field, in: "query" })),
    ...client.map((field) => ({ ...field, in: "client" })),
    ...header.map((field) => ({ ...field, in: "header" })),
  ];
  return {
    method: operation.method,
    path: operation.path,
    routeId: operation.operationId,
    operationId: operation.operationId,
    tool: mapped.tool,
    action: mapped.action,
    write: mapped.write,
    destructive: mapped.destructive,
    kind: mapped.kind ?? "json",
    reveal: false,
    pageOn: mapped.pageOn ?? null,
    summary: mapped.summary,
    pathParams: path.map((field) => field.name),
    queryParams: query.map((field) => field.name),
    fields,
    bodyFields: body.map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required,
    })),
    headerFields: header.map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required,
    })),
    warnings: mapped.warning === undefined ? [] : [mapped.warning],
  };
}

function planOperations(operations) {
  for (const key of Object.keys(MAP)) {
    if (!operations.some((item) => `${item.method} ${item.path}` === key)) {
      throw new Error(`Mapped route is not in the inventory: ${key}`);
    }
  }
  const rows = [];
  const exclusions = [];
  const pairs = new Set();
  const missing = [];
  for (const operation of operations) {
    const key = `${operation.method} ${operation.path}`;
    const mapped = MAP[key];
    if (mapped !== undefined) {
      if (!/^manyfold_[a-z0-9_]+$/.test(mapped.tool)) {
        throw new Error(`Bad tool name ${mapped.tool}`);
      }
      const pair = `${mapped.tool}:${mapped.action}`;
      if (pairs.has(pair)) throw new Error(`Duplicate tool action ${pair}`);
      pairs.add(pair);
      rows.push(buildRow(operation, mapped));
      continue;
    }
    const reason = excludeReason(operation.method, operation.path);
    if (reason === undefined) {
      missing.push(key);
      continue;
    }
    if (reason.length < 20) throw new Error(`Exclusion reason too short for ${key}`);
    exclusions.push({
      method: operation.method,
      path: operation.path,
      routeId: operation.operationId,
      operationId: operation.operationId,
      reason,
    });
  }
  if (missing.length > 0) {
    throw new Error(`Unmapped Manyfold operations (map or exclude each): ${missing.join(", ")}`);
  }
  return { rows, exclusions };
}

function tsString(value) {
  return JSON.stringify(value);
}

function emitObjectList(items, indent) {
  if (items.length === 0) return "[]";
  if (items.length === 1) return `[${items[0]}]`;
  const inner = indent + "  ";
  return `[\n${items.map((item) => `${inner}${item}`).join(",\n")},\n${indent}]`;
}

function emitFields(fields, withIn, indent) {
  const items = fields.map((field) => {
    const loc = withIn && field.in !== undefined ? `, in: ${tsString(field.in)}` : "";
    return `{ name: ${tsString(field.name)}, type: ${tsString(field.type)}, required: ${field.required}${loc} }`;
  });
  return emitObjectList(items, indent);
}

function emitRow(row) {
  const warningItems = row.warnings.map((item) => tsString(item));
  const oneLineWarnings = `[${warningItems.join(", ")}]`;
  const warnings =
    warningItems.length === 0
      ? "[]"
      : oneLineWarnings.length <= 80
        ? oneLineWarnings
        : `[\n      ${warningItems.join(",\n      ")},\n    ]`;
  const pageOn = row.pageOn === null ? "null" : tsString(row.pageOn);
  return `  row(${tsString(row.method)}, ${tsString(row.path)}, ${tsString(row.tool)}, {
    action: ${tsString(row.action)},
    routeId: ${tsString(row.routeId)},
    operationId: ${tsString(row.operationId)},
    write: ${row.write},
    destructive: ${row.destructive},
    kind: ${tsString(row.kind)},
    reveal: ${row.reveal},
    pageOn: ${pageOn},
    summary: ${tsString(row.summary)},
    pathParams: [${row.pathParams.map((name) => tsString(name)).join(", ")}],
    queryParams: [${row.queryParams.map((name) => tsString(name)).join(", ")}],
    fields: ${emitFields(row.fields, true, "    ")},
    bodyFields: ${emitFields(row.bodyFields, false, "    ")},
    headerFields: ${emitFields(row.headerFields, false, "    ")},
    warnings: ${warnings},
  })`;
}

function emitExclusions(exclusions) {
  if (exclusions.length === 0) return "";
  return exclusions
    .map(
      (row) => `  {
    method: ${tsString(row.method)},
    path: ${tsString(row.path)},
    routeId: ${tsString(row.routeId)},
    operationId: ${tsString(row.operationId)},
    reason:
      ${tsString(row.reason)},
  }`,
    )
    .join(",\n");
}

function emitOperations(rows, exclusions) {
  return `/** Generated by scripts/gen-operations.mjs from manyfold3d/manyfold 0.154.3 spec/api-inventory.json. Do not edit by hand. */

import { ConnectorError } from "./errors.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
export type ResponseKind =
  | "json"
  | "binary"
  | "raw-put"
  | "tus-options"
  | "tus-create"
  | "tus-head"
  | "tus-patch";
export type PageOn = "hydra";

export interface FieldSchema {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly in?: "path" | "query" | "client" | "header";
}

export interface Operation {
  readonly method: HttpMethod;
  readonly path: string;
  readonly routeId: string;
  readonly tool: string;
  readonly action: string;
  readonly operationId: string;
  readonly write: boolean;
  readonly destructive: boolean;
  readonly kind: ResponseKind;
  readonly reveal: boolean;
  readonly pageOn: PageOn | null;
  readonly summary: string;
  readonly pathParams: readonly string[];
  readonly queryParams: readonly string[];
  readonly fields: readonly FieldSchema[];
  readonly bodyFields: readonly FieldSchema[];
  readonly headerFields: readonly FieldSchema[];
  readonly warnings: readonly string[];
}

export interface ExcludedOperation {
  readonly method: HttpMethod;
  readonly path: string;
  readonly routeId: string;
  readonly operationId: string;
  readonly reason: string;
}

function row(
  method: HttpMethod,
  path: string,
  tool: string,
  options: {
    action: string;
    routeId: string;
    operationId: string;
    write: boolean;
    destructive: boolean;
    kind: ResponseKind;
    reveal: boolean;
    pageOn: PageOn | null;
    summary: string;
    pathParams: readonly string[];
    queryParams: readonly string[];
    fields: readonly FieldSchema[];
    bodyFields: readonly FieldSchema[];
    headerFields: readonly FieldSchema[];
    warnings: readonly string[];
  },
): Operation {
  return {
    method,
    path,
    tool,
    action: options.action,
    routeId: options.routeId,
    operationId: options.operationId,
    write: options.write,
    destructive: options.destructive,
    kind: options.kind,
    reveal: options.reveal,
    pageOn: options.pageOn,
    summary: options.summary,
    pathParams: options.pathParams,
    queryParams: options.queryParams,
    fields: options.fields,
    bodyFields: options.bodyFields,
    headerFields: options.headerFields,
    warnings: options.warnings,
  };
}

export const SOURCE_VERSION = ${tsString(PINNED_VERSION)};

export const OPERATIONS: readonly Operation[] = [
${rows.map((item) => emitRow(item)).join(",\n")},
];

export const EXCLUSIONS: readonly ExcludedOperation[] = [${exclusions.length === 0 ? "" : `\n${emitExclusions(exclusions)}\n`}];

export function toolNames(): string[] {
  return [...new Set(OPERATIONS.map((operation) => operation.tool))].sort();
}

export function operationsForTool(name: string): Operation[] {
  return OPERATIONS.filter((operation) => operation.tool === name);
}

export function toolIsWrite(name: string): boolean {
  return OPERATIONS.some((operation) => operation.tool === name && operation.write);
}

export function requireOp(tool: string, action: string): Operation {
  const found = OPERATIONS.find(
    (operation) => operation.tool === tool && operation.action === action,
  );
  if (found === undefined) {
    throw new ConnectorError("input", \`Unknown Manyfold operation \${tool} \${action}.\`);
  }
  return found;
}
`;
}

function catalog(inventory, plan) {
  return {
    source: {
      project: inventory.project,
      version: inventory.version,
      license: inventory.license,
      commit: inventory.commit,
      root: inventory.root,
      sourceSha256: inventory.sourceSha256,
      routeTreeSha256: inventory.routeTreeSha256,
      files: inventory.files,
    },
    operations: inventory.routes.map((operation) => {
      const row = plan.rows.find((item) => item.routeId === operation.operationId);
      const excluded = plan.exclusions.find((item) => item.operationId === operation.operationId);
      if (row !== undefined) {
        return {
          method: operation.method,
          path: operation.path,
          operationId: operation.operationId,
          sourceFile: operation.sourceFile,
          exclude: false,
          tool: row.tool,
          action: row.action,
          write: row.write,
          destructive: row.destructive,
          summary: row.summary,
        };
      }
      if (excluded !== undefined) {
        return {
          method: operation.method,
          path: operation.path,
          operationId: operation.operationId,
          sourceFile: operation.sourceFile,
          exclude: true,
          reason: excluded.reason,
        };
      }
      throw new Error(`Missing plan for ${operation.operationId}`);
    }),
  };
}

function readFlag(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} needs a value`);
  }
  return value;
}

async function pretty(text, filepath) {
  const config = await resolveConfig(filepath);
  return format(text, { ...config, filepath });
}

async function main() {
  const check = process.argv.includes("--check");
  const sourceRoot = readFlag("--source-root");
  const inventory = loadInventory();
  if (sourceRoot !== undefined) verifySource(inventory, sourceRoot);
  const plan = planOperations(inventory.routes);
  const operationsText = await pretty(emitOperations(plan.rows, plan.exclusions), outPath);
  const catalogJson = await pretty(
    `${JSON.stringify(catalog(inventory, plan), null, 2)}\n`,
    routesPath,
  );
  const summary = `${plan.rows.length} mapped routes, ${plan.exclusions.length} excluded routes, ${plan.rows.length} registry actions\n`;
  if (check) {
    const currentOps = readFileSync(outPath, "utf8");
    const currentRoutes = readFileSync(routesPath, "utf8");
    if (currentOps !== operationsText || currentRoutes !== catalogJson) {
      throw new Error(
        "Generated operations are stale. Run node scripts/gen-operations.mjs and commit the result.",
      );
    }
    process.stderr.write(summary);
    return;
  }
  writeFileSync(outPath, operationsText);
  writeFileSync(routesPath, catalogJson);
  process.stderr.write(summary);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "generator failed";
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}
