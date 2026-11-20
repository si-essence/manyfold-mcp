import { z, type core } from "zod";
import { confirmField } from "./confirm.js";
import { OPERATIONS } from "./operations.js";
import { fixedError } from "./zod-messages.js";

export { confirmField };

const actionError = fixedError("action must be a published Manyfold operation for this tool");
const idError = fixedError("id must be 1 to 300 characters without spaces, queries, or traversal");
const textError = fixedError("must be 1 to 2000 characters without control characters");
const shortError = fixedError("must be 1 to 200 characters without control characters");
const pageError = fixedError("page must be an integer from 1 to 100000");
const orderError = fixedError("order must be name, recent, or updated");
const upError = fixedError("up must be +y or +z");
const boolError = fixedError("must be a boolean");
const intError = fixedError("must be an integer from 0 to 1000000000");
const b64Error = fixedError("contentBase64 must be base64 without whitespace");
const mediaError = fixedError("contentType must be a media type without control characters");

const ID = /^[A-Za-z0-9][A-Za-z0-9_./:@~+-]{0,299}$/;

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function safeToken(value: string): boolean {
  return (
    !value.includes("..") &&
    !value.includes("?") &&
    !value.includes("#") &&
    !value.includes("\\") &&
    !hasControlChar(value)
  );
}

export function actionField(actions: [string, ...string[]]): z.ZodType<string> {
  return z.enum(actions, { error: actionError }).describe("Manyfold operation to call.");
}

function inputKeysFor(tool: string, action: string): ReadonlySet<string> | undefined {
  const operation = OPERATIONS.find((item) => item.tool === tool && item.action === action);
  if (operation === undefined) return undefined;
  const keys = new Set<string>(["action"]);
  for (const field of operation.fields) keys.add(field.name);
  for (const field of operation.bodyFields) keys.add(field.name);
  for (const field of operation.headerFields) keys.add(field.name);
  if (operation.write) keys.add("confirm");
  return keys;
}

function rejectForeignFields(tool: string) {
  return (value: { action: string }, ctx: core.$RefinementCtx): void => {
    const allowed = inputKeysFor(tool, value.action);
    if (allowed === undefined) return;
    for (const key of Object.keys(value)) {
      if (allowed.has(key)) continue;
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `${key} is not valid for ${value.action}`,
      });
    }
  };
}

const optionalId = z
  .string()
  .trim()
  .regex(ID, { error: idError })
  .refine(safeToken, { error: idError })
  .optional();

const optionalText = z
  .string()
  .trim()
  .min(1, { error: textError })
  .max(2000, { error: textError })
  .refine((value) => !hasControlChar(value), { error: textError })
  .optional();

const optionalShort = z
  .string()
  .trim()
  .min(1, { error: shortError })
  .max(200, { error: shortError })
  .refine((value) => !hasControlChar(value), { error: shortError })
  .optional();

const optionalPage = z
  .number()
  .int()
  .min(1, { error: pageError })
  .max(100_000, { error: pageError })
  .optional()
  .describe("Hydra page number. The response view has first, prev, next, and last links.");

const optionalOrder = z
  .enum(["name", "recent", "updated"], { error: orderError })
  .optional()
  .describe("Sort by name, recent creation, or updated time.");

const optionalBool = z.boolean({ error: boolError }).optional();

const optionalUp = z.enum(["+y", "+z"], { error: upError }).optional().describe("Model up axis.");

const stringList = z
  .array(
    z
      .string()
      .trim()
      .min(1, { error: shortError })
      .max(200, { error: shortError })
      .refine((value) => !hasControlChar(value), { error: shortError }),
  )
  .max(50)
  .optional();

const linkSchema = z
  .object({
    url: z.url({ error: textError }),
    text: optionalShort,
  })
  .strict();

const linksField = z
  .array(linkSchema)
  .max(20)
  .optional()
  .describe("External links. Each needs a url.");

const uploadFileSchema = z
  .object({
    id: z.string().trim().min(1).max(500).refine(safeToken, { error: idError }),
    name: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((value) => !hasControlChar(value), { error: shortError }),
    type: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !hasControlChar(value), { error: mediaError }),
    size: z.number().int().min(0).max(1_000_000_000),
  })
  .strict();

const filesField = z
  .array(uploadFileSchema)
  .min(1)
  .max(20)
  .optional()
  .describe("Completed Tus uploads. Each item needs id, name, type, and size.");

const relatedSchema = z
  .object({
    id: z.string().trim().regex(ID, { error: idError }).refine(safeToken, { error: idError }),
    relationship: z.enum(["presupported_version", "presupported_version_of"], {
      error: shortError,
    }),
  })
  .strict();

const relatedField = z.array(relatedSchema).max(20).optional();

const optionalBase64 = z
  .string()
  .trim()
  .min(1, { error: b64Error })
  .max(1_400_000, { error: b64Error })
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, { error: b64Error })
  .optional()
  .describe(
    "File bytes as standard base64. Not a secret, but it is not echoed in previews when it is huge.",
  );

const optionalContentType = z
  .string()
  .trim()
  .min(1, { error: mediaError })
  .max(200, { error: mediaError })
  .regex(/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/, { error: mediaError })
  .optional();

const optionalLength = z
  .number()
  .int()
  .min(0, { error: intError })
  .max(1_000_000_000, { error: intError })
  .optional()
  .describe("Total upload size in bytes.");

const optionalOffset = z
  .number()
  .int()
  .min(0, { error: intError })
  .max(1_000_000_000, { error: intError })
  .optional()
  .describe("Byte offset for this Tus chunk. It must match the current upload offset.");

const optionalMetadata = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((value) => !hasControlChar(value), { error: textError })
  .optional()
  .describe("Tus Upload-Metadata header value.");

const listFilters = {
  page: optionalPage,
  order: optionalOrder,
  creator: optionalId.describe("Filter by creator public id."),
  collection: optionalId.describe(
    "Filter by collection public id. Use 0 for unassigned where the server allows it.",
  ),
  q: optionalText.describe("Search text applied by the list filter."),
  tag: stringList.describe("Tag names. Repeatable filter."),
  missingtag: optionalShort.describe("Keep models missing this tag."),
  library: optionalId.describe("Library public id used with the list filter."),
};

export const collectionInput = z
  .object({
    action: actionField(["list", "get", "create", "update", "delete"]),
    id: optionalId.describe("Collection public id."),
    ...listFilters,
    name: optionalShort,
    caption: optionalText,
    description: optionalText,
    links: linksField,
    creatorId: optionalId.describe("Creator public id or path."),
    parentId: optionalId.describe("Parent collection public id or path."),
    previewFileId: optionalId.describe(
      "Preview model public id. Sent as preview_model, which the 0.154.3 deserializer reads.",
    ),
    confirm: confirmField,
  })
  .strict()
  .superRefine(rejectForeignFields("manyfold_collections"));

export const creatorInput = z
  .object({
    action: actionField(["list", "get", "create", "update", "delete"]),
    id: optionalId.describe("Creator public id."),
    ...listFilters,
    name: optionalShort,
    slug: optionalShort,
    caption: optionalText,
    description: optionalText,
    links: linksField,
    confirm: confirmField,
  })
  .strict()
  .superRefine(rejectForeignFields("manyfold_creators"));

export const groupInput = z
  .object({
    action: actionField(["list", "get", "create", "update", "delete"]),
    creator_id: optionalId.describe("Creator public id that owns the group."),
    id: optionalId.describe("Group public id."),
    page: optionalPage,
    name: optionalShort,
    description: optionalText,
    addMembers: stringList.describe("Usernames, emails, or fediverse addresses to add."),
    removeMembers: stringList.describe("Usernames, emails, or fediverse addresses to remove."),
    confirm: confirmField,
  })
  .strict()
  .superRefine(rejectForeignFields("manyfold_groups"));

export const modelInput = z
  .object({
    action: actionField(["list", "get", "create", "update", "delete"]),
    id: optionalId.describe("Model public id."),
    ...listFilters,
    name: optionalShort,
    caption: optionalText,
    description: optionalText,
    links: linksField,
    creatorId: optionalId,
    collectionIds: stringList.describe("Collection public ids. On update they replace membership."),
    licenseId: optionalShort.describe("SPDX license id, for example MIT."),
    sensitive: optionalBool,
    keywords: stringList.describe("Tags. On update they replace the keyword list."),
    previewFileId: optionalId,
    files: filesField,
    confirm: confirmField,
  })
  .strict()
  .superRefine(rejectForeignFields("manyfold_models"));

export const fileInput = z
  .object({
    action: actionField(["get", "create", "update", "delete", "raw", "replace"]),
    model_id: optionalId.describe("Model public id."),
    id: optionalId.describe("File public id."),
    filename: optionalText.describe(
      "Stored filename, including a relative folder if the file lives in one.",
    ),
    description: optionalText,
    caption: optionalText,
    presupported: optionalBool,
    up: optionalUp,
    previewable: optionalBool,
    related: relatedField,
    files: filesField,
    contentBase64: optionalBase64,
    contentType: optionalContentType,
    confirm: confirmField,
  })
  .strict()
  .superRefine(rejectForeignFields("manyfold_files"));

export const uploadInput = z
  .object({
    action: actionField(["capabilities", "create", "status", "append"]),
    id: optionalId.describe("Tus upload id."),
    uploadLength: optionalLength,
    uploadMetadata: optionalMetadata,
    uploadOffset: optionalOffset,
    contentBase64: optionalBase64,
    confirm: confirmField,
  })
  .strict()
  .superRefine(rejectForeignFields("manyfold_uploads"));

export type CollectionInput = z.infer<typeof collectionInput>;
export type CreatorInput = z.infer<typeof creatorInput>;
export type GroupInput = z.infer<typeof groupInput>;
export type ModelInput = z.infer<typeof modelInput>;
export type FileInput = z.infer<typeof fileInput>;
export type UploadInput = z.infer<typeof uploadInput>;
