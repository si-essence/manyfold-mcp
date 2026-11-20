#!/usr/bin/env node
/**
 * Live check against a loopback Manyfold. Spawns dist/index.js over stdio.
 * Reads MANYFOLD_TOKEN or MANYFOLD_TOKEN_FILE. Unsets DATABASE_URL.
 * Does not print secrets.
 *
 * This script talks to whatever MANYFOLD_URL points at. The recorded run used
 * the throwaway Manyfold process from /workspace/tools/manyfold/start.sh.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

delete process.env["DATABASE_URL"];

const root = fileURLToPath(new URL("..", import.meta.url));
const baseUrl = process.env["MANYFOLD_URL"] ?? "";
const tokenFile = process.env["MANYFOLD_TOKEN_FILE"] ?? "";
const publicTokenFile = process.env["MANYFOLD_PUBLIC_TOKEN_FILE"] ?? "";
const clientIdFile = process.env["MANYFOLD_CLIENT_ID_FILE"] ?? "";
const clientSecretFile = process.env["MANYFOLD_CLIENT_SECRET_FILE"] ?? "";
const BAD_TOKEN = "mf_bad_token_000099";
const VENDOR = "application/vnd.manyfold.v0+json";
const STL = `solid live
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 0 1 0
    endloop
  endfacet
endsolid live
`;

function readTrim(path) {
  if (path.length === 0) return "";
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function readToken() {
  const fromEnv = process.env["MANYFOLD_TOKEN"] ?? "";
  if (fromEnv.trim().length > 0) return fromEnv.trim();
  return readTrim(tokenFile);
}

const token = readToken();
const publicToken = readTrim(publicTokenFile);
const clientId = readTrim(clientIdFile);
const clientSecret = readTrim(clientSecretFile);
/** @type {string[]} */
const secrets = [token, publicToken, clientId, clientSecret, BAD_TOKEN].filter(
  (value) => value.length >= 8,
);

/** @type {string[]} */
const stderrChunks = [];

/**
 * @param {string} text
 */
function redact(text) {
  let out = String(text);
  for (const secret of secrets) {
    out = out.split(secret).join("[redacted]");
    out = out.split(encodeURIComponent(secret)).join("[redacted]");
  }
  out = out.replace(/(authorization:\s*)\S+/gi, "$1[redacted]");
  out = out.replace(/(bearer\s+)\S+/gi, "$1[redacted]");
  return out;
}

/**
 * @param {string} text
 */
function clip(text) {
  let shortened = redact(text).replace(/\s+/g, " ").trim();
  if (shortened.length > 240) shortened = `${shortened.slice(0, 237)}...`;
  return shortened;
}

const writeLine = console.log.bind(console);
console.log = (line) => writeLine(redact(String(line)));
console.error = (line) => writeLine(redact(String(line)));

let failed = 0;
let passed = 0;
/** @type {string[]} */
const rows = [];
/** @type {number[]} */
const realStatuses = [];

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} detail
 */
function record(name, ok, detail) {
  if (ok) passed += 1;
  else failed += 1;
  rows.push(`${ok ? "PASS" : "FAIL"}  ${name}  ${clip(detail)}`);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {string} text
 */
function assertNoSecret(text) {
  for (const secret of secrets) {
    if (secret.length >= 8 && text.includes(secret)) {
      throw new Error("secret leaked into tool output");
    }
  }
}

/**
 * @param {string} value
 */
function publicId(value) {
  const clean = value.split("?")[0] ?? value;
  const parts = clean.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? "";
}

/**
 * @param {Client} client
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content;
  const block = Array.isArray(content) ? content[0] : undefined;
  const text = block && typeof block === "object" && "text" in block ? String(block.text) : "";
  assertNoSecret(text);
  const isError = result.isError === true;
  /** @type {Record<string, unknown> | null} */
  let json = null;
  if (!isError && text.length > 0) json = JSON.parse(text);
  return { text, isError, json };
}

/**
 * @param {{ allowWrites: boolean, token?: string, tokenFile?: string, client?: boolean }} options
 */
async function connect(options) {
  const env = { ...process.env };
  delete env["DATABASE_URL"];
  delete env["MANYFOLD_TOKEN"];
  delete env["MANYFOLD_TOKEN_FILE"];
  delete env["MANYFOLD_CLIENT_ID"];
  delete env["MANYFOLD_CLIENT_SECRET"];
  delete env["MANYFOLD_CLIENT_SECRET_FILE"];
  env["MANYFOLD_URL"] = baseUrl;
  env["MANYFOLD_ALLOW_WRITES"] = options.allowWrites ? "true" : "false";
  env["MANYFOLD_CACHE_TTL_SEC"] = "0";
  env["MANYFOLD_PER_MINUTE"] = "600";
  env["MANYFOLD_TIMEOUT_MS"] = "20000";
  if (options.client === true) {
    env["MANYFOLD_CLIENT_ID"] = clientId;
    env["MANYFOLD_CLIENT_SECRET_FILE"] = clientSecretFile;
  } else if (options.token !== undefined) {
    env["MANYFOLD_TOKEN"] = options.token;
  } else if (options.tokenFile !== undefined) {
    env["MANYFOLD_TOKEN_FILE"] = options.tokenFile;
  } else if (tokenFile.length > 0) {
    env["MANYFOLD_TOKEN_FILE"] = tokenFile;
  } else {
    env["MANYFOLD_TOKEN"] = token;
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "dist/index.js")],
    cwd: root,
    env,
    stderr: "pipe",
  });
  const stderr = transport.stderr;
  if (stderr && typeof stderr === "object" && "on" in stderr) {
    stderr.on("data", (chunk) => {
      stderrChunks.push(String(chunk));
    });
  }
  const client = new Client({ name: "manyfold-live-check", version: "0" });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
      await transport.close();
    },
  };
}

/**
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [init]
 */
async function raw(path, init) {
  const headers = new Headers(init?.headers);
  const response = await fetch(`${baseUrl}${path}`, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body,
    redirect: "manual",
  });
  realStatuses.push(response.status);
  await response.arrayBuffer();
  return response.status;
}

function finish(code) {
  for (const row of rows) console.log(row);
  const unique = [...new Set(realStatuses)].sort((left, right) => left - right);
  console.log(`STATUSES ${unique.join(",")}`);
  console.log(`LIVE ${passed} passed, ${failed} failed`);
  if (stderrChunks.length > 0) {
    console.log(`STDERR ${clip(stderrChunks.join(" "))}`);
  }
  process.exit(code);
}

/**
 * @param {Record<string, unknown> | null} json
 */
function resultOf(json) {
  if (!isRecord(json)) return null;
  return isRecord(json["result"]) ? json["result"] : json;
}

async function main() {
  if (baseUrl.length === 0) {
    record("url", false, "MANYFOLD_URL is missing");
    finish(1);
    return;
  }
  if (token.length < 8) {
    record("token", false, "MANYFOLD_TOKEN or MANYFOLD_TOKEN_FILE is missing");
    finish(1);
    return;
  }

  const stamp = Date.now().toString(36);
  const stlBytes = Buffer.from(STL, "utf8");
  const stlBase64 = stlBytes.toString("base64");

  let session;
  try {
    session = await connect({ allowWrites: true });
  } catch (error) {
    record("connect", false, error instanceof Error ? error.message : "connect failed");
    finish(1);
    return;
  }

  try {
    const listed = await session.client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    record(
      "tools",
      names.join(",") ===
        "manyfold_collections,manyfold_creators,manyfold_files,manyfold_groups,manyfold_models,manyfold_uploads",
      names.join(","),
    );

    const models = await call(session.client, "manyfold_models", {
      action: "list",
      q: "cube",
      page: 1,
      order: "name",
    });
    const members =
      isRecord(models.json) && Array.isArray(models.json["member"]) ? models.json["member"] : [];
    const view = isRecord(models.json) ? models.json["view"] : undefined;
    record(
      "models-list",
      !models.isError &&
        isRecord(models.json) &&
        typeof models.json["totalItems"] === "number" &&
        members.length > 0 &&
        isRecord(view) &&
        typeof view["first"] === "string",
      models.text,
    );
    const pageTwo = await call(session.client, "manyfold_models", { action: "list", page: 2 });
    record(
      "models-page-2",
      !pageTwo.isError && isRecord(pageTwo.json) && Array.isArray(pageTwo.json["member"]),
      pageTwo.text,
    );

    const cube = members.find(
      (item) => isRecord(item) && item["name"] === "cube" && typeof item["@id"] === "string",
    );
    const cubeId = isRecord(cube) && typeof cube["@id"] === "string" ? publicId(cube["@id"]) : "";
    const one = await call(session.client, "manyfold_models", { action: "get", id: cubeId });
    const parts =
      isRecord(one.json) && Array.isArray(one.json["hasPart"]) ? one.json["hasPart"] : [];
    const stlPart = parts.find(
      (item) => isRecord(item) && item["encodingFormat"] === "model/stl" && typeof item["@id"] === "string",
    );
    const fileId =
      isRecord(stlPart) && typeof stlPart["@id"] === "string" ? publicId(stlPart["@id"]) : "";
    record(
      "model-get",
      !one.isError && isRecord(one.json) && one.json["name"] === "cube" && fileId.length > 0,
      one.text,
    );

    const file = await call(session.client, "manyfold_files", {
      action: "get",
      model_id: cubeId,
      id: fileId,
    });
    record(
      "file-get",
      !file.isError &&
        isRecord(file.json) &&
        file.json["encodingFormat"] === "model/stl" &&
        file.json["contentSize"] === 141,
      file.text,
    );
    const rawFile = await call(session.client, "manyfold_files", {
      action: "raw",
      model_id: cubeId,
      filename: "cube.stl",
    });
    const rawText =
      isRecord(rawFile.json) && typeof rawFile.json["base64"] === "string"
        ? Buffer.from(rawFile.json["base64"], "base64").toString("utf8")
        : "";
    record(
      "file-raw",
      !rawFile.isError && rawText.startsWith("solid cube") && rawFile.json?.["truncated"] === false,
      rawFile.text,
    );

    const collections = await call(session.client, "manyfold_collections", { action: "list" });
    record(
      "collections-list",
      !collections.isError &&
        isRecord(collections.json) &&
        typeof collections.json["totalItems"] === "number",
      collections.text,
    );
    const creators = await call(session.client, "manyfold_creators", {
      action: "list",
      tag: ["none-such-tag"],
    });
    record(
      "creators-list",
      !creators.isError && isRecord(creators.json) && Array.isArray(creators.json["member"]),
      creators.text,
    );

    const caps = await call(session.client, "manyfold_uploads", { action: "capabilities" });
    record(
      "tus-capabilities",
      !caps.isError && isRecord(caps.json) && caps.json["tusResumable"] === "1.0.0",
      caps.text,
    );

    const preview = await call(session.client, "manyfold_collections", {
      action: "create",
      name: `preview ${stamp}`,
    });
    record(
      "preview-create",
      !preview.isError &&
        isRecord(preview.json) &&
        preview.json["executed"] === false &&
        preview.json["dry_run"] === true &&
        preview.json["blocked"] === false &&
        preview.json["method"] === "POST",
      preview.text,
    );

    const created = await call(session.client, "manyfold_collections", {
      action: "create",
      name: `shelf ${stamp}`,
      confirm: true,
    });
    const createdBody = resultOf(created.json);
    const collectionId =
      isRecord(createdBody) && typeof createdBody["@id"] === "string"
        ? publicId(createdBody["@id"])
        : "";
    record(
      "collection-create",
      !created.isError &&
        isRecord(created.json) &&
        created.json["executed"] === true &&
        collectionId.length > 0,
      created.text,
    );
    const updated = await call(session.client, "manyfold_collections", {
      action: "update",
      id: collectionId,
      caption: "live check",
      confirm: true,
    });
    const updatedBody = resultOf(updated.json);
    record(
      "collection-update",
      !updated.isError && isRecord(updatedBody) && updatedBody["caption"] === "live check",
      updated.text,
    );
    const removedCollection = await call(session.client, "manyfold_collections", {
      action: "delete",
      id: collectionId,
      confirm: true,
    });
    record(
      "collection-delete",
      !removedCollection.isError &&
        isRecord(removedCollection.json) &&
        removedCollection.json["executed"] === true,
      removedCollection.text,
    );

    const creator = await call(session.client, "manyfold_creators", {
      action: "create",
      name: `maker${stamp}`,
      confirm: true,
    });
    const creatorBody = resultOf(creator.json);
    const creatorId =
      isRecord(creatorBody) && typeof creatorBody["@id"] === "string"
        ? publicId(creatorBody["@id"])
        : "";
    record(
      "creator-create",
      !creator.isError && isRecord(creator.json) && creator.json["executed"] === true && creatorId.length > 0,
      creator.text,
    );
    const creatorGet = await call(session.client, "manyfold_creators", {
      action: "get",
      id: creatorId,
    });
    record(
      "creator-get",
      !creatorGet.isError && isRecord(creatorGet.json) && creatorGet.json["name"] === `maker${stamp}`,
      creatorGet.text,
    );
    const group = await call(session.client, "manyfold_groups", {
      action: "create",
      creator_id: creatorId,
      name: `readers${stamp}`,
      confirm: true,
    });
    const groupBody = resultOf(group.json);
    const groupId =
      isRecord(groupBody) && typeof groupBody["@id"] === "string" ? publicId(groupBody["@id"]) : "";
    record(
      "group-create",
      !group.isError && isRecord(group.json) && group.json["executed"] === true && groupId.length > 0,
      group.text,
    );
    const groupList = await call(session.client, "manyfold_groups", {
      action: "list",
      creator_id: creatorId,
      page: 1,
    });
    record(
      "group-list",
      !groupList.isError && isRecord(groupList.json) && Array.isArray(groupList.json["member"]),
      groupList.text,
    );
    const groupUpdate = await call(session.client, "manyfold_groups", {
      action: "update",
      creator_id: creatorId,
      id: groupId,
      description: "live",
      confirm: true,
    });
    const groupUpdateBody = resultOf(groupUpdate.json);
    record(
      "group-update",
      !groupUpdate.isError && isRecord(groupUpdateBody) && groupUpdateBody["description"] === "live",
      groupUpdate.text,
    );
    const groupDelete = await call(session.client, "manyfold_groups", {
      action: "delete",
      creator_id: creatorId,
      id: groupId,
      confirm: true,
    });
    record(
      "group-delete",
      !groupDelete.isError && isRecord(groupDelete.json) && groupDelete.json["executed"] === true,
      groupDelete.text,
    );

    const upload = await call(session.client, "manyfold_uploads", {
      action: "create",
      uploadLength: stlBytes.length,
      uploadMetadata: `filename ${Buffer.from("live.stl").toString("base64")}`,
      confirm: true,
    });
    const uploadBody = resultOf(upload.json);
    const uploadId =
      isRecord(uploadBody) && typeof uploadBody["uploadId"] === "string" ? uploadBody["uploadId"] : "";
    record(
      "tus-create",
      !upload.isError && isRecord(upload.json) && upload.json["executed"] === true && uploadId.length > 0,
      upload.text,
    );
    const appended = await call(session.client, "manyfold_uploads", {
      action: "append",
      id: uploadId,
      uploadOffset: 0,
      contentBase64: stlBase64,
      confirm: true,
    });
    const appendBody = resultOf(appended.json);
    record(
      "tus-append",
      !appended.isError &&
        isRecord(appended.json) &&
        appended.json["executed"] === true &&
        isRecord(appendBody) &&
        (appendBody["status"] === 204 || appendBody["uploadOffset"] === String(stlBytes.length)),
      appended.text,
    );
    const status = await call(session.client, "manyfold_uploads", { action: "status", id: uploadId });
    record(
      "tus-status",
      !status.isError && isRecord(status.json) && status.json["uploadOffset"] === String(stlBytes.length),
      status.text,
    );

    const model = await call(session.client, "manyfold_models", {
      action: "create",
      name: `live${stamp}`,
      files: [
        {
          id: uploadId,
          name: "live.stl",
          type: "model/stl",
          size: stlBytes.length,
        },
      ],
      keywords: ["live-check"],
      confirm: true,
    });
    const modelBody = resultOf(model.json);
    let modelId = "";
    if (isRecord(modelBody) && typeof modelBody["location"] === "string") {
      modelId = publicId(modelBody["location"]);
    } else if (isRecord(modelBody) && typeof modelBody["@id"] === "string") {
      modelId = publicId(modelBody["@id"]);
    }
    record(
      "model-create",
      !model.isError && isRecord(model.json) && model.json["executed"] === true && modelId.length > 0,
      model.text,
    );

    let madeFileId = "";
    for (let attempt = 0; attempt < 8 && madeFileId.length === 0; attempt += 1) {
      const fetched = await call(session.client, "manyfold_models", { action: "get", id: modelId });
      const fetchedParts =
        isRecord(fetched.json) && Array.isArray(fetched.json["hasPart"]) ? fetched.json["hasPart"] : [];
      const part = fetchedParts.find(
        (item) => isRecord(item) && item["encodingFormat"] === "model/stl" && typeof item["@id"] === "string",
      );
      if (isRecord(part) && typeof part["@id"] === "string") madeFileId = publicId(part["@id"]);
      if (madeFileId.length === 0) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    record("model-file-visible", madeFileId.length > 0, madeFileId.length > 0 ? "stl linked" : "no stl part");

    const patched = await call(session.client, "manyfold_models", {
      action: "update",
      id: modelId,
      caption: "checked",
      confirm: true,
    });
    const patchedBody = resultOf(patched.json);
    record(
      "model-update",
      !patched.isError && isRecord(patchedBody) && patchedBody["caption"] === "checked",
      patched.text,
    );
    const filePatch = await call(session.client, "manyfold_files", {
      action: "update",
      model_id: modelId,
      id: madeFileId,
      caption: "mesh",
      confirm: true,
    });
    const filePatchBody = resultOf(filePatch.json);
    record(
      "file-update",
      !filePatch.isError && isRecord(filePatchBody) && filePatchBody["caption"] === "mesh",
      filePatch.text,
    );
    const replaced = await call(session.client, "manyfold_files", {
      action: "replace",
      model_id: modelId,
      filename: "live.stl",
      contentType: "model/stl",
      contentBase64: stlBase64,
      confirm: true,
    });
    record(
      "file-replace",
      !replaced.isError && isRecord(replaced.json) && replaced.json["executed"] === true,
      replaced.text,
    );
    const removedModel = await call(session.client, "manyfold_models", {
      action: "delete",
      id: modelId,
      confirm: true,
    });
    record(
      "model-delete",
      !removedModel.isError && isRecord(removedModel.json) && removedModel.json["executed"] === true,
      removedModel.text,
    );
    const creatorDelete = await call(session.client, "manyfold_creators", {
      action: "delete",
      id: creatorId,
      confirm: true,
    });
    record(
      "creator-delete",
      !creatorDelete.isError &&
        isRecord(creatorDelete.json) &&
        creatorDelete.json["executed"] === true,
      creatorDelete.text,
    );

    const missing = await call(session.client, "manyfold_models", {
      action: "get",
      id: "does-not-exist",
    });
    record(
      "http-404",
      missing.isError && missing.text.includes("[not-found]") && missing.text.includes("HTTP 404"),
      missing.text,
    );
    const invalid = await call(session.client, "manyfold_creators", {
      action: "create",
      name: "!!!",
      confirm: true,
    });
    record(
      "http-422",
      invalid.isError && invalid.text.includes("[input]") && invalid.text.includes("HTTP 422"),
      invalid.text,
    );
  } catch (error) {
    record("session", false, error instanceof Error ? error.message : "session failed");
  } finally {
    await session.close();
  }

  let blocked;
  try {
    blocked = await connect({ allowWrites: false });
    const denied = await call(blocked.client, "manyfold_collections", {
      action: "create",
      name: `blocked ${stamp}`,
      confirm: true,
    });
    record(
      "writes-blocked",
      !denied.isError &&
        isRecord(denied.json) &&
        denied.json["executed"] === false &&
        denied.json["blocked"] === true &&
        denied.json["dry_run"] === true,
      denied.text,
    );
  } catch (error) {
    record("writes-blocked", false, error instanceof Error ? error.message : "blocked session failed");
  } finally {
    if (blocked !== undefined) await blocked.close();
  }

  let unauth;
  try {
    unauth = await connect({ allowWrites: false, token: BAD_TOKEN });
    const denied = await call(unauth.client, "manyfold_collections", { action: "list" });
    record(
      "http-401",
      denied.isError &&
        denied.text.includes("[unauthorized]") &&
        denied.text.includes("HTTP 401") &&
        !denied.text.includes(BAD_TOKEN),
      denied.text,
    );
  } catch (error) {
    record("http-401", false, error instanceof Error ? error.message : "401 session failed");
  } finally {
    if (unauth !== undefined) await unauth.close();
  }

  let narrow;
  try {
    if (publicToken.length < 8) {
      record("http-403", false, "MANYFOLD_PUBLIC_TOKEN_FILE is missing");
    } else {
      narrow = await connect({ allowWrites: true, token: publicToken });
      const denied = await call(narrow.client, "manyfold_collections", {
        action: "create",
        name: `narrow ${stamp}`,
        confirm: true,
      });
      record(
        "http-403",
        denied.isError && denied.text.includes("[forbidden]") && denied.text.includes("HTTP 403"),
        denied.text,
      );
    }
  } catch (error) {
    record("http-403", false, error instanceof Error ? error.message : "403 session failed");
  } finally {
    if (narrow !== undefined) await narrow.close();
  }

  if (clientId.length >= 8 && clientSecret.length >= 8) {
    let oauth;
    try {
      oauth = await connect({ allowWrites: false, client: true });
      const listed = await call(oauth.client, "manyfold_collections", { action: "list" });
      record(
        "client-credentials",
        !listed.isError && isRecord(listed.json) && typeof listed.json["totalItems"] === "number",
        listed.text,
      );
    } catch (error) {
      record(
        "client-credentials",
        false,
        error instanceof Error ? error.message : "client credentials failed",
      );
    } finally {
      if (oauth !== undefined) await oauth.close();
    }
  } else {
    record("client-credentials", false, "oauth client files are missing");
  }

  const accept = await raw("/collections", {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
  });
  record("http-406", accept === 406, `direct GET /collections accept json -> ${accept}`);

  /** @type {number[]} */
  const tokenStatuses = [];
  for (let index = 0; index < 12; index += 1) {
    const status = await raw("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials&client_id=live-check-bogus&client_secret=bogus-secret-000099",
    });
    tokenStatuses.push(status);
  }
  record(
    "http-429",
    tokenStatuses.includes(429),
    `oauth token burst ${tokenStatuses.join(",")}`,
  );

  finish(failed === 0 ? 0 : 1);
}

await main();
