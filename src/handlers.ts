import { VENDOR_MEDIA } from "./constants.js";
import { ConnectorError } from "./errors.js";
import type {
  CollectionInput,
  CreatorInput,
  FileInput,
  GroupInput,
  ModelInput,
  UploadInput,
} from "./fields.js";
import { definedQuery, fillPath } from "./json.js";
import type { QueryMap, QueryValue, RawCall } from "./http.js";
import { jsonValueSchema } from "./schemas.js";
import { requireOp, type HttpMethod, type Operation } from "./operations.js";
import { currentSecretScope, type SecretScope } from "./redact.js";
import type { Runtime } from "./runtime.js";
import { sanitizePayload } from "./sanitize.js";
import { withWrite, type WritePlan } from "./write-gate.js";

type ToolArgs = CollectionInput | CreatorInput | GroupInput | ModelInput | FileInput | UploadInput;

const BINARY_PREVIEW = 65_536;

function asArgs(value: ToolArgs): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}

function requirePresent(value: unknown, label: string): unknown {
  if (value === undefined) {
    throw new ConnectorError("input", `${label} is required for this action.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pathParamsOf(operation: Operation, args: Record<string, unknown>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const name of operation.pathParams) {
    const value = requirePresent(args[name], name);
    if (typeof value !== "string" || value.length === 0) {
      throw new ConnectorError("input", `${name} is required for this action.`);
    }
    params[name] = value;
  }
  return params;
}

function queryOf(operation: Operation, args: Record<string, unknown>): QueryMap | undefined {
  const record: Record<string, QueryValue | undefined> = {};
  for (const field of operation.fields) {
    if (field.in !== "query") continue;
    const value = args[field.name];
    if (field.required) requirePresent(value, field.name);
    if (value === undefined) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      record[field.name] = value;
      continue;
    }
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      record[field.name] = value;
      continue;
    }
    throw new ConnectorError(
      "input",
      `${field.name} must be a string, number, boolean, or string list.`,
    );
  }
  return definedQuery(record);
}

function resourceRef(value: string, resource: string, type: string): Record<string, string> {
  const id =
    value.startsWith("/") || value.startsWith("http://") || value.startsWith("https://")
      ? value
      : `/${resource}/${value}`;
  return { "@id": id, "@type": type };
}

function stringArg(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new ConnectorError("input", `${name} must be a string.`);
  }
  return value;
}

function boolArg(args: Record<string, unknown>, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new ConnectorError("input", `${name} must be a boolean.`);
  return value;
}

function stringListArg(args: Record<string, unknown>, name: string): string[] | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new ConnectorError("input", `${name} must be a list of strings.`);
  }
  return value;
}

function put(body: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) body[key] = value;
}

function licenseOf(args: Record<string, unknown>): Record<string, string> | undefined {
  const licenseId = stringArg(args, "licenseId");
  if (licenseId === undefined) return undefined;
  return { "@type": "spdx:License", licenseId };
}

function collectionBody(args: Record<string, unknown>, creating: boolean): Record<string, unknown> {
  const name = stringArg(args, "name");
  if (creating && name === undefined) {
    throw new ConnectorError("input", "name is required to create a collection.");
  }
  const body: Record<string, unknown> = {};
  put(body, "name", name);
  put(body, "caption", stringArg(args, "caption"));
  put(body, "description", stringArg(args, "description"));
  put(body, "links", args["links"]);
  const creatorId = stringArg(args, "creatorId");
  if (creatorId !== undefined) body["creator"] = resourceRef(creatorId, "creators", "Organization");
  const parentId = stringArg(args, "parentId");
  if (parentId !== undefined) body["isPartOf"] = resourceRef(parentId, "collections", "Collection");
  const preview = stringArg(args, "previewFileId");
  if (preview !== undefined) {
    const ref = resourceRef(preview, "models", "3DModel");
    body["preview_model"] = ref;
    body["preview_file"] = ref;
  }
  return body;
}

function creatorBody(args: Record<string, unknown>, creating: boolean): Record<string, unknown> {
  const name = stringArg(args, "name");
  if (creating && name === undefined) {
    throw new ConnectorError("input", "name is required to create a creator.");
  }
  const body: Record<string, unknown> = {};
  put(body, "name", name);
  put(body, "slug", stringArg(args, "slug"));
  put(body, "caption", stringArg(args, "caption"));
  put(body, "description", stringArg(args, "description"));
  put(body, "links", args["links"]);
  return body;
}

function groupBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  put(body, "name", stringArg(args, "name"));
  put(body, "description", stringArg(args, "description"));
  put(body, "add_members", stringListArg(args, "addMembers"));
  put(body, "remove_members", stringListArg(args, "removeMembers"));
  return body;
}

function modelEditBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  put(body, "name", stringArg(args, "name"));
  put(body, "caption", stringArg(args, "caption"));
  put(body, "description", stringArg(args, "description"));
  put(body, "links", args["links"]);
  const creatorId = stringArg(args, "creatorId");
  if (creatorId !== undefined) body["creator"] = resourceRef(creatorId, "creators", "Organization");
  const collections = stringListArg(args, "collectionIds");
  if (collections !== undefined) {
    body["isPartOf"] = collections.map((id) => resourceRef(id, "collections", "Collection"));
  }
  put(body, "spdx:license", licenseOf(args));
  put(body, "sensitive", boolArg(args, "sensitive"));
  put(body, "keywords", stringListArg(args, "keywords"));
  const preview = stringArg(args, "previewFileId");
  if (preview !== undefined) body["preview_file"] = resourceRef(preview, "models", "3DModel");
  return body;
}

function filesArg(args: Record<string, unknown>, required: boolean): unknown {
  const files = args["files"];
  if (files === undefined) {
    if (required) throw new ConnectorError("input", "files is required for this action.");
    return undefined;
  }
  if (!Array.isArray(files) || files.length === 0) {
    throw new ConnectorError("input", "files must be a non-empty list.");
  }
  return files;
}

function modelCreateBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = { files: filesArg(args, true) };
  put(body, "name", stringArg(args, "name"));
  const creatorId = stringArg(args, "creatorId");
  if (creatorId !== undefined) body["creator"] = resourceRef(creatorId, "creators", "Organization");
  const collections = stringListArg(args, "collectionIds");
  if (collections !== undefined) {
    body["isPartOf"] = collections.map((id) => resourceRef(id, "collections", "Collection"));
  }
  put(body, "spdx:license", licenseOf(args));
  put(body, "sensitive", boolArg(args, "sensitive"));
  put(body, "keywords", stringListArg(args, "keywords"));
  return body;
}

function fileEditBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  put(body, "filename", stringArg(args, "filename"));
  put(body, "description", stringArg(args, "description"));
  put(body, "caption", stringArg(args, "caption"));
  put(body, "presupported", boolArg(args, "presupported"));
  put(body, "up", stringArg(args, "up"));
  put(body, "previewable", boolArg(args, "previewable"));
  const related = args["related"];
  if (related !== undefined) {
    if (!Array.isArray(related)) throw new ConnectorError("input", "related must be a list.");
    body["related"] = related.map((item) => {
      if (
        !isRecord(item) ||
        typeof item["id"] !== "string" ||
        typeof item["relationship"] !== "string"
      ) {
        throw new ConnectorError("input", "related items need id and relationship.");
      }
      return {
        ...resourceRef(item["id"], "models", "3DModel"),
        relationship: item["relationship"],
      };
    });
  }
  return body;
}

function jsonBody(operation: Operation, args: Record<string, unknown>): unknown {
  switch (operation.operationId) {
    case "createCollection":
      return collectionBody(args, true);
    case "updateCollection":
      return collectionBody(args, false);
    case "createCreator":
      return creatorBody(args, true);
    case "updateCreator":
      return creatorBody(args, false);
    case "createGroup":
    case "updateGroup":
      return groupBody(args);
    case "updateModel":
      return modelEditBody(args);
    case "createModel":
      return modelCreateBody(args);
    case "createModelFile":
      return { files: filesArg(args, true) };
    case "updateModelFile":
      return fileEditBody(args);
    default:
      return undefined;
  }
}

function decodeBase64(value: string): Uint8Array {
  if (value.length % 4 !== 0) {
    throw new ConnectorError("input", "contentBase64 length is not a multiple of 4.");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 && value !== "") {
    throw new ConnectorError("input", "contentBase64 could not be decoded.");
  }
  if (bytes.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, "")) {
    throw new ConnectorError("input", "contentBase64 is not canonical base64.");
  }
  if (bytes.byteLength > 1_000_000) {
    throw new ConnectorError("input", "File body was too large.");
  }
  return bytes;
}

function intArg(args: Record<string, unknown>, name: string): number {
  const value = requirePresent(args[name], name);
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new ConnectorError("input", `${name} must be an integer.`);
  }
  return value;
}

function specialCall(
  operation: Operation,
  path: string,
  args: Record<string, unknown>,
  query: QueryMap | undefined,
): RawCall {
  const base = {
    path,
    query,
    jsonBody: undefined,
    headers: undefined as Record<string, string> | undefined,
  };
  if (operation.kind === "binary") {
    return {
      ...base,
      method: "GET",
      rawBody: undefined,
      accept: "*/*",
      contentType: undefined,
    };
  }
  if (operation.kind === "raw-put") {
    const contentType = stringArg(args, "contentType");
    const encoded = stringArg(args, "contentBase64");
    if (contentType === undefined || encoded === undefined) {
      throw new ConnectorError(
        "input",
        "contentType and contentBase64 are required to replace a file.",
      );
    }
    const rawBody = decodeBase64(encoded);
    return {
      ...base,
      // Rails treats the last path extension as the request format and only
      // skips CSRF for the v0 API format. The file lookup still matches the
      // name without this suffix. Content-Type stays the file mime.
      path: `${path}.manyfold_api_v0`,
      method: "PUT",
      rawBody,
      accept: VENDOR_MEDIA,
      contentType,
      headers: { "content-length": String(rawBody.byteLength) },
    };
  }
  if (operation.kind === "tus-options") {
    return {
      ...base,
      method: "OPTIONS",
      rawBody: undefined,
      accept: "*/*",
      contentType: undefined,
      headers: { "tus-resumable": "1.0.0" },
    };
  }
  if (operation.kind === "tus-create") {
    const length = intArg(args, "uploadLength");
    const headers: Record<string, string> = {
      "tus-resumable": "1.0.0",
      "upload-length": String(length),
    };
    const metadata = stringArg(args, "uploadMetadata");
    if (metadata !== undefined) headers["upload-metadata"] = metadata;
    return {
      ...base,
      method: "POST",
      rawBody: undefined,
      accept: "*/*",
      contentType: undefined,
      headers,
    };
  }
  if (operation.kind === "tus-head") {
    return {
      ...base,
      method: "HEAD",
      rawBody: undefined,
      accept: "*/*",
      contentType: undefined,
      headers: { "tus-resumable": "1.0.0" },
    };
  }
  if (operation.kind === "tus-patch") {
    const offset = intArg(args, "uploadOffset");
    const encoded = stringArg(args, "contentBase64");
    if (encoded === undefined) {
      throw new ConnectorError("input", "contentBase64 is required to append upload bytes.");
    }
    const rawBody = decodeBase64(encoded);
    return {
      ...base,
      method: "PATCH",
      rawBody,
      accept: "*/*",
      contentType: "application/offset+octet-stream",
      headers: {
        "tus-resumable": "1.0.0",
        "upload-offset": String(offset),
        "content-length": String(rawBody.byteLength),
      },
    };
  }
  throw new ConnectorError("config", `Unsupported response kind ${operation.kind}.`);
}

function binarySummary(
  bytes: Uint8Array,
  headers: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const slice = bytes.subarray(0, BINARY_PREVIEW);
  return {
    contentType: headers["content-type"] ?? "application/octet-stream",
    byteLength: bytes.byteLength,
    truncated: bytes.byteLength > BINARY_PREVIEW,
    base64: Buffer.from(slice).toString("base64"),
  };
}

function tusSummary(
  status: number,
  headers: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const location = headers["location"];
  let uploadId: string | undefined;
  if (location !== undefined) {
    const clean = location.split("?")[0] ?? location;
    const parts = clean.split("/").filter((part) => part.length > 0);
    uploadId = parts[parts.length - 1];
  }
  return {
    status,
    location,
    uploadId,
    uploadOffset: headers["upload-offset"],
    uploadLength: headers["upload-length"],
    tusVersion: headers["tus-version"],
    tusExtension: headers["tus-extension"],
    tusResumable: headers["tus-resumable"],
    tusMaxSize: headers["tus-max-size"],
  };
}

function planFor(
  operation: Operation,
  path: string,
  body: unknown,
  query: QueryMap | undefined,
  headers: Record<string, string> | undefined,
): WritePlan {
  if (operation.method === "GET" || operation.method === "HEAD" || operation.method === "OPTIONS") {
    throw new ConnectorError("config", "Write plan cannot use a read method.");
  }
  return {
    method: operation.method,
    path,
    query,
    body,
    headers,
    summary: operation.summary,
    warnings: operation.warnings,
  };
}

async function sendJson(
  runtime: Runtime,
  method: HttpMethod,
  path: string,
  query: QueryMap | undefined,
  body: unknown,
): Promise<unknown> {
  if (method === "GET") {
    return runtime.client.getJson({ path, query, ttlSec: runtime.cacheTtlSec }, jsonValueSchema);
  }
  const request = { path, query, body, headers: undefined };
  if (method === "POST") return runtime.client.postJson(request, jsonValueSchema);
  if (method === "PUT") return runtime.client.putJson(request, jsonValueSchema);
  if (method === "PATCH") return runtime.client.patchJson(request, jsonValueSchema);
  if (method === "DELETE") return runtime.client.deleteJson(request, jsonValueSchema);
  throw new ConnectorError("config", "JSON send does not support this method.");
}

async function sendSpecial(runtime: Runtime, call: RawCall): Promise<Record<string, unknown>> {
  const result = await runtime.client.exchange(call);
  if (call.method === "GET") return binarySummary(result.bytes, result.headers);
  return tusSummary(result.status, result.headers);
}

function present(payload: unknown, scope: SecretScope): Record<string, unknown> {
  return sanitizePayload(payload, scope);
}

function previewBody(
  operation: Operation,
  args: Record<string, unknown>,
  call: RawCall | undefined,
): unknown {
  if (operation.kind === "json") return jsonBody(operation, args);
  if (call === undefined) return undefined;
  return {
    contentType: call.contentType,
    byteLength: call.rawBody?.byteLength,
    headers: call.headers,
  };
}

export async function dispatch(
  runtime: Runtime,
  tool: string,
  args: ToolArgs,
): Promise<Record<string, unknown>> {
  const record = asArgs(args);
  const action = record["action"];
  if (typeof action !== "string") {
    throw new ConnectorError("input", "action is required.");
  }
  const operation = requireOp(tool, action);
  const path = fillPath(operation.path, pathParamsOf(operation, record));
  const query = queryOf(operation, record);
  const scope = currentSecretScope(runtime.scope);
  const special =
    operation.kind === "json" ? undefined : specialCall(operation, path, record, query);
  const body = previewBody(operation, record, special);
  if (operation.write) {
    const confirm = record["confirm"];
    if (confirm !== undefined && typeof confirm !== "boolean") {
      throw new ConnectorError("input", "confirm must be a boolean.");
    }
    const plan = planFor(operation, special?.path ?? path, body, query, special?.headers);
    return withWrite(runtime, confirm, plan, async () => {
      if (special !== undefined) {
        const result = await sendSpecial(runtime, special);
        if (operation.kind === "binary") return present(result, scope);
        return present(result, scope);
      }
      const result = await sendJson(
        runtime,
        operation.method,
        path,
        query,
        jsonBody(operation, record),
      );
      return present(result, scope);
    });
  }
  if (special !== undefined) {
    return present(await sendSpecial(runtime, special), scope);
  }
  return present(await sendJson(runtime, operation.method, path, query, undefined), scope);
}

export async function handleCollections(
  runtime: Runtime,
  args: CollectionInput,
): Promise<Record<string, unknown>> {
  return dispatch(runtime, "manyfold_collections", args);
}

export async function handleCreators(
  runtime: Runtime,
  args: CreatorInput,
): Promise<Record<string, unknown>> {
  return dispatch(runtime, "manyfold_creators", args);
}

export async function handleGroups(
  runtime: Runtime,
  args: GroupInput,
): Promise<Record<string, unknown>> {
  return dispatch(runtime, "manyfold_groups", args);
}

export async function handleModels(
  runtime: Runtime,
  args: ModelInput,
): Promise<Record<string, unknown>> {
  return dispatch(runtime, "manyfold_models", args);
}

export async function handleFiles(
  runtime: Runtime,
  args: FileInput,
): Promise<Record<string, unknown>> {
  return dispatch(runtime, "manyfold_files", args);
}

export async function handleUploads(
  runtime: Runtime,
  args: UploadInput,
): Promise<Record<string, unknown>> {
  return dispatch(runtime, "manyfold_uploads", args);
}
