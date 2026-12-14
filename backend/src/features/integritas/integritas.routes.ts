import { Router } from "express";
import type { Response } from "express";
import fs from "node:fs/promises";
import { requireRole } from "../auth/auth.middleware.js";
import { fileOperationRateLimiter, integritasStampRateLimiter } from "../auth/rate-limit.middleware.js";
import { badRequest, notFound, sendApiError, unexpected } from "../../shared/api-error.js";
import { appError, systemError } from "../../shared/structured-error.js";
import { getIntegritasApiKey } from "../settings/secrets.service.js";
import { createProofRecord, deleteProofRecords, getProofRecord, listProofRecords, countProofRecords, countPollablePendingProofRecords, PROOF_LIST_STATUSES, updateVerifyResponse } from "./integritas.repository.js";
import { getIntegritasConfig, parseProofPayload, requestProofUid, saveVerificationReport, sha3HashFile, verificationReportFilePath, verifyProof, writeProofExport, writeProofSourceZip } from "./integritas.service.js";
import type { IntegritasApiFailure } from "./integritas.types.js";
import { parseListQuery, toPaginatedResult } from "../../shared/list-query.js";
import { upload } from "./upload.middleware.js";

export const integritasRouter = Router();

const MAX_SELECTED_IDS = 500;

function parseSelectedIds(req: { body?: unknown }): { ok: true; ids: string[] } | { ok: false; error: string } {
  const raw = (req.body as { ids?: unknown } | undefined)?.ids;
  const ids = Array.isArray(raw) ? raw.filter((id: unknown) => typeof id === "string" && id) : [];
  if (ids.length === 0) return { ok: false, error: "ids must contain at least one id" };
  if (ids.length > MAX_SELECTED_IDS)
    return {
      ok: false,
      error: `ids must contain ${MAX_SELECTED_IDS} or fewer entries`,
    };
  return { ok: true, ids };
}

function proofHistoryPage(query: { page: number; pageSize: number; status?: string; q?: string }) {
  const total = countProofRecords(query);
  const items = listProofRecords(query);
  return {
    ...toPaginatedResult(items, total, query),
    pendingTotal: countPollablePendingProofRecords(),
  };
}

function sendIntegritasError(res: Response, result: IntegritasApiFailure) {
  // Reserve HTTP 401 for browser session auth; upstream key rejection is an app error.
  const status = result.errorCode === "unauthorized" ? 403 : result.status;
  return sendApiError(res, status, status >= 500
    ? systemError({ type: "dependency_unavailable", message: result.error, context: { upstreamStatus: result.status } })
    : appError({ type: result.errorCode === "unauthorized" ? "forbidden" : "bad_request", message: result.error, context: { upstreamStatus: result.status } }), {
    errorCode: result.errorCode,
    responseBody: result.responseBody,
    ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
  });
}

function requireIntegritasApiKey(res: Response) {
  const apiKey = getIntegritasApiKey();
  if (apiKey) return apiKey;
  badRequest(res, "Integritas Connect is not linked");
  return "";
}

integritasRouter.get("/config", (_req, res) => {
  res.json(getIntegritasConfig());
});

integritasRouter.post("/stamp-file", requireRole("admin"), integritasStampRateLimiter, upload.single("file"), async (req, res) => {
  // multer has already written the upload to /tmp by the time any of these checks run, so the
  // cleanup has to cover the early returns too, not just the success path.
  const file = req.file;
  if (!file) {
    if (!requireIntegritasApiKey(res)) return;
    return badRequest(res, "file is required", { field: "file" });
  }

  try {
    const apiKey = requireIntegritasApiKey(res);
    if (!apiKey) return;

    const hash = await sha3HashFile(file.path);
    const result = await requestProofUid({ apiKey, hash });
    if (!result.ok) return sendIntegritasError(res, result);
    const record = createProofRecord({
      fileName: file.originalname,
      fileSize: file.size,
      hash,
      proofUid: result.proofUid,
      proofStatus: "pending",
    });
    return res.json({ record, stamp: result });
  } catch (error) {
    return unexpected(res, "The file could not be stamped.", error);
  } finally {
    await fs.rm(file.path, { force: true });
  }
});

integritasRouter.get("/history", (req, res) => {
  const parsed = parseListQuery(req.query, {
    allowedStatuses: PROOF_LIST_STATUSES,
  });
  if (!parsed.ok) return badRequest(res, parsed.error);

  return res.json(proofHistoryPage(parsed.value));
});

integritasRouter.get("/history/:id", (req, res) => {
  const record = getProofRecord(req.params.id);
  if (!record) return notFound(res, "Proof record not found");
  return res.json({ record });
});

integritasRouter.post("/history/delete-selected", requireRole("admin"), (req, res) => {
  const parsed = parseSelectedIds(req);
  if (!parsed.ok) return badRequest(res, parsed.error, { field: "ids" });
  deleteProofRecords(parsed.ids);
  return res.json({ deleted: parsed.ids.length });
});

integritasRouter.post("/history/export-selected", fileOperationRateLimiter, async (req, res) => {
  const parsed = parseSelectedIds(req);
  if (!parsed.ok) return badRequest(res, parsed.error, { field: "ids" });
  const ids = parsed.ids;

  try {
    const merged = ids.flatMap((id: string) => parseProofPayload(getProofRecord(id)?.proof_payload ?? null) ?? []);
    if (merged.length === 0) return badRequest(res, "Selected rows do not contain proof payloads", { field: "ids" });
    const filePath = await writeProofExport(merged);
    return res.download(filePath);
  } catch (error) {
    return unexpected(res, error instanceof Error ? error.message : "Proof export failed", error);
  }
});

integritasRouter.get("/history/:id/download-zip", fileOperationRateLimiter, async (req, res) => {
  const record = getProofRecord(req.params.id);
  if (!record) return notFound(res, "Proof record not found");

  try {
    const filePath = await writeProofSourceZip(record);
    return res.download(filePath, `integritas-proof-${record.id}.zip`);
  } catch {
    return badRequest(res, "Proof ZIP is unavailable for this record");
  }
});

integritasRouter.post("/history/:id/verify", requireRole("admin"), fileOperationRateLimiter, async (req, res) => {
  const apiKey = requireIntegritasApiKey(res);
  if (!apiKey) return;
  const record = getProofRecord(req.params.id);
  if (!record) return notFound(res, "Proof record not found");
  const proofPayload = parseProofPayload(record.proof_payload);
  if (!proofPayload) return badRequest(res, "Proof record has no proof payload");
  const result = await verifyProof({ apiKey, proofPayload });
  if (!result.ok) return sendIntegritasError(res, result);
  const verificationReportFile = await saveVerificationReport(record.id, result.response).catch(() => null);
  const updated = updateVerifyResponse(req.params.id, result.response, verificationReportFile);
  return res.json({
    record: updated,
    currentHash: record.hash,
    response: result.response,
    verificationReportUrl: verificationReportFile ? `/api/integritas/history/${record.id}/verification-report` : null,
  });
});

integritasRouter.get("/history/:id/verification-report", fileOperationRateLimiter, async (req, res) => {
  const record = getProofRecord(req.params.id);
  if (!record) return notFound(res, "Proof record not found");
  if (!record.verification_report_file) return notFound(res, "Verification report not found");

  const filePath = verificationReportFilePath(record.verification_report_file);
  try {
    await fs.access(filePath);
  } catch {
    return notFound(res, "Verification report not found");
  }

  return res.sendFile(filePath, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="integritas-verification-report-${record.id}.pdf"`,
    },
  });
});

integritasRouter.post("/verify-proof-file", fileOperationRateLimiter, upload.single("file"), async (req, res) => {
  // Same early-return orphan as /stamp-file: the missing-API-key check ran before the finally.
  const file = req.file;
  if (!file) {
    if (!requireIntegritasApiKey(res)) return;
    return badRequest(res, "file is required", { field: "file" });
  }

  try {
    const apiKey = requireIntegritasApiKey(res);
    if (!apiKey) return;

    let proofPayload: unknown;
    try {
      proofPayload = JSON.parse(await fs.readFile(file.path, "utf8")) as unknown;
    } catch {
      return badRequest(res, "proof file is not valid JSON", { field: "file" });
    }
    if (!Array.isArray(proofPayload) || proofPayload.length === 0) return badRequest(res, "proof JSON must be a non-empty array", { field: "file" });
    const result = await verifyProof({ apiKey, proofPayload });
    if (!result.ok) return sendIntegritasError(res, result);
    return res.json({ response: result.response });
  } catch (error) {
    return unexpected(res, "The proof could not be verified.", error);
  } finally {
    await fs.rm(file.path, { force: true });
  }
});
