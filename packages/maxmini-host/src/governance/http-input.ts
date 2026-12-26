import type { ReviewIdentity } from "../bunny/bunny-orchestrator.js";
import type { ReplyOwner } from "./interactions.js";
import type { GovernanceInput } from "./spaces.js";

type Body = Record<string, unknown>;
const record = (v: unknown): v is Body => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const revision = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const positive = (v: unknown): v is number => revision(v) && v > 0;
export const ids = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(id);

export function governanceInput(sourceSpaceId: string, body: Body): GovernanceInput | undefined {
  const { operationId, opKind, targetSpaceId, sessionIds, preview, force, targetName, targetSummary,
    sourceRevision, targetRevision, sourceContextRevision, targetContextRevision } = body;
  if (!id(operationId) || (body.sourceSpaceId !== undefined && body.sourceSpaceId !== sourceSpaceId)
    || (opKind !== "archive" && opKind !== "restore" && opKind !== "split" && opKind !== "merge" && opKind !== "migrate")
    || (preview !== undefined && typeof preview !== "boolean") || (force !== undefined && typeof force !== "boolean")
    || (targetSpaceId != null && typeof targetSpaceId !== "string") || (sessionIds !== undefined && !ids(sessionIds))
    || (sourceRevision !== undefined && !revision(sourceRevision)) || (targetRevision !== undefined && !revision(targetRevision))
    || (sourceContextRevision !== undefined && !id(sourceContextRevision)) || (targetContextRevision !== undefined && !id(targetContextRevision))
    || (targetName !== undefined && !id(targetName)) || (targetSummary !== undefined && typeof targetSummary !== "string")) return;
  return { sourceSpaceId, operationId: operationId.trim(), opKind, preview, force: force ?? false, sessionIds,
    targetSpaceId: targetSpaceId || null, targetName, targetSummary, sourceRevision, targetRevision, sourceContextRevision, targetContextRevision };
}

export function reviewIdentity(body: Body): ReviewIdentity | undefined {
  const { assignerSessionId, reportKey, generation, taskId, assignedAt } = body;
  if (!id(assignerSessionId) || !id(reportKey) || !positive(generation)
    || (taskId !== undefined && !id(taskId)) || (assignedAt !== undefined && !revision(assignedAt))) return;
  return { assignerSessionId, reportKey, generation, taskId, assignedAt };
}

export function replyOwner(body: Body): ReplyOwner | undefined {
  // Older clients send only request IDs. Never silently discard an explicit owner constraint.
  if (body.owner !== undefined && !record(body.owner)) return;
  const owner = body.owner ?? {};
  for (const key of ["sessionId", "spaceId", "originTaskId", "version"]) {
    if (key in body && key in owner && body[key] !== owner[key]) return;
  }
  const { sessionId, spaceId, originTaskId, version } = { ...body, ...owner };
  if ((sessionId !== undefined && !id(sessionId)) || (spaceId != null && !id(spaceId))
    || (originTaskId != null && !id(originTaskId)) || (version !== undefined && !positive(version))) return;
  return { sessionId, spaceId, originTaskId, version };
}

export function permissionVersions(v: unknown): v is Record<string, number> {
  return record(v) && Object.values(v).every(positive);
}
