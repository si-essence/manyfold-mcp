import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toolDescription, toolName } from "./brand.js";
import { CONNECTOR_NAME, CONNECTOR_TITLE, CONNECTOR_VERSION } from "./constants.js";
import {
  collectionInput,
  creatorInput,
  fileInput,
  groupInput,
  modelInput,
  uploadInput,
} from "./fields.js";
import {
  handleCollections,
  handleCreators,
  handleFiles,
  handleGroups,
  handleModels,
  handleUploads,
} from "./handlers.js";
import { toolIsWrite } from "./operations.js";
import type { Runtime } from "./runtime.js";
import {
  READ_ONLY_REMOTE,
  WRITE_DESTRUCTIVE,
  registerConnectorTool,
  type ToolAnnotations,
  type ToolContext,
} from "./tools.js";

export function createServer(runtime: Runtime): McpServer {
  const server = new McpServer({
    name: CONNECTOR_NAME,
    title: CONNECTOR_TITLE,
    version: CONNECTOR_VERSION,
  });
  const ctx: ToolContext = { secrets: runtime.secrets, logger: runtime.logger };

  registerConnectorTool(
    server,
    {
      name: toolName("manyfold_collections"),
      description: toolDescription(
        "List, get, create, update, or delete Manyfold collections. List accepts page plus order, creator, collection, q, tag, missingtag, and library. Writes run only when confirm is true and MANYFOLD_ALLOW_WRITES=true. Otherwise the tool returns a dry-run and sends nothing. Actions: list, get, create, update, delete.",
      ),
      inputSchema: collectionInput,
      annotations: annotationsFor("manyfold_collections"),
      handler: (args) => handleCollections(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("manyfold_creators"),
      description: toolDescription(
        "List, get, create, update, or delete creators. List filters match the model index filter, then creators are those on the matching models. Writes need confirm true and MANYFOLD_ALLOW_WRITES=true. Actions: list, get, create, update, delete.",
      ),
      inputSchema: creatorInput,
      annotations: annotationsFor("manyfold_creators"),
      handler: (args) => handleCreators(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("manyfold_groups"),
      description: toolDescription(
        "List, get, create, update, or delete user groups on a creator. addMembers and removeMembers take usernames, emails, or fediverse addresses. Writes need confirm true and MANYFOLD_ALLOW_WRITES=true. Actions: list, get, create, update, delete.",
      ),
      inputSchema: groupInput,
      annotations: annotationsFor("manyfold_groups"),
      handler: (args) => handleGroups(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("manyfold_models"),
      description: toolDescription(
        "List, get, create, update, or delete models. List filters: page, order, creator, collection, q, tag, missingtag, library. Create needs completed Tus file records (id, name, type, size). keywords are tags. Writes need confirm true and MANYFOLD_ALLOW_WRITES=true. Actions: list, get, create, update, delete.",
      ),
      inputSchema: modelInput,
      annotations: annotationsFor("manyfold_models"),
      handler: (args) => handleModels(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("manyfold_files"),
      description: toolDescription(
        "Get, attach, update, or delete a model file, download raw bytes, or replace raw bytes. raw returns a short base64 prefix. replace needs contentType and contentBase64. Writes need confirm true and MANYFOLD_ALLOW_WRITES=true. Actions: get, create, update, delete, raw, replace.",
      ),
      inputSchema: fileInput,
      annotations: annotationsFor("manyfold_files"),
      handler: (args) => handleFiles(runtime, args),
    },
    ctx,
  );
  registerConnectorTool(
    server,
    {
      name: toolName("manyfold_uploads"),
      description: toolDescription(
        "Tus resumable uploads used before creating models or files. capabilities reads server limits. create starts an upload. status reads the offset. append sends the next chunk. create and append need confirm true and MANYFOLD_ALLOW_WRITES=true. Actions: capabilities, create, status, append.",
      ),
      inputSchema: uploadInput,
      annotations: annotationsFor("manyfold_uploads"),
      handler: (args) => handleUploads(runtime, args),
    },
    ctx,
  );
  return server;
}

function annotationsFor(name: string): ToolAnnotations {
  return toolIsWrite(name) ? WRITE_DESTRUCTIVE : READ_ONLY_REMOTE;
}
