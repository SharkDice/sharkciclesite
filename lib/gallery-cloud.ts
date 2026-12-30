import "server-only"

import { del, get, issueSignedToken, presignUrl } from "@vercel/blob"
import { handleUpload } from "@vercel/blob/client"
import { neon, type NeonQueryFunction } from "@neondatabase/serverless"
import { createHash } from "crypto"
import { z } from "zod"

const maximumImageSize = 25 * 1024 * 1024
const dailySubmissionLimit = 10
const maximumQueuedSubmissions = 50
const privateBlobAccess = "private" as const

const uploadMetadataSchema = z
  .object({
    id: z.string().uuid(),
    caption: z.string().max(50),
    username: z.string().trim().min(1).max(50),
    contentType: z.enum(["image/png", "image/jpeg"]),
    size: z.number().int().positive().lt(maximumImageSize),
  })
  .strict()

export type CloudGalleryImage = {
  id: string
  filename: string
  blobPath: string
  caption: string
  username: string
  submittedAt: string
  approvedAt?: string
}

let cachedConnectionString: string | undefined
type GallerySql = NeonQueryFunction<false, false>
let cachedSql: GallerySql | undefined
let schemaSetup: Promise<void> | undefined

function getDatabaseUrl(): string | undefined {
  const preferredKeys = [
    "DATABASE_URL",
    "POSTGRES_URL",
    "NEON_DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "POSTGRES_URL_NON_POOLING",
  ]
  for (const key of preferredKeys) {
    const value = process.env[key]
    if (value) return value
  }

  const integrationKey = Object.keys(process.env).find((key) =>
    /_(?:DATABASE_URL|POSTGRES_URL)$/.test(key),
  )
  return integrationKey ? process.env[integrationKey] : undefined
}

function getBlobToken(): string | undefined {
  const directToken = process.env.BLOB_READ_WRITE_TOKEN
  if (directToken) return directToken

  const integrationKey = Object.keys(process.env).find((key) =>
    /_BLOB_READ_WRITE_TOKEN$/.test(key),
  )
  return integrationKey ? process.env[integrationKey] : undefined
}

function getMissingConfiguration(): string[] {
  const missing: string[] = []
  if (!getDatabaseUrl()) missing.push("the Neon database connection string")
  if (!getBlobToken()) missing.push("the Vercel Blob read/write token")
  return missing
}

export function hasGalleryCloudConfiguration(): boolean {
  return getMissingConfiguration().length === 0
}

export function getGalleryCloudConfigurationError(): string | undefined {
  const missing = getMissingConfiguration()
  if (missing.length === 0) return undefined
  return `Community gallery storage is not fully configured: missing ${missing.join(" and ")}. Connect the Blob store and Neon database to this environment.`
}

export function isGalleryCloudMode(): boolean {
  return (
    process.env.VERCEL === "1" ||
    Boolean(getDatabaseUrl()) ||
    Boolean(getBlobToken())
  )
}

function getSql(): GallerySql {
  const connectionString = getDatabaseUrl()
  if (!connectionString) {
    throw new Error(
      "Gallery cloud storage is missing its Neon database connection string.",
    )
  }

  if (connectionString !== cachedConnectionString || !cachedSql) {
    cachedConnectionString = connectionString
    cachedSql = neon<false, false>(connectionString)
    schemaSetup = undefined
  }
  return cachedSql
}

async function getReadySql(): Promise<GallerySql> {
  const sql = getSql()
  if (!schemaSetup) {
    schemaSetup = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS gallery_submissions (
          id UUID PRIMARY KEY,
          status TEXT NOT NULL CHECK (status IN ('uploading', 'pending', 'approved')),
          blob_path TEXT NOT NULL UNIQUE,
          content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg')),
          caption VARCHAR(50) NOT NULL DEFAULT '',
          username VARCHAR(50) NOT NULL,
          submitter_hash CHAR(64) NOT NULL,
          submission_date DATE NOT NULL,
          submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          approved_at TIMESTAMPTZ
        )
      `
      await sql`
        CREATE INDEX IF NOT EXISTS gallery_submissions_status_date_idx
        ON gallery_submissions (status, submitted_at DESC)
      `
      await sql`
        CREATE TABLE IF NOT EXISTS gallery_daily_counts (
          submission_date DATE NOT NULL,
          submitter_hash CHAR(64) NOT NULL,
          submission_count INTEGER NOT NULL CHECK (submission_count >= 0),
          PRIMARY KEY (submission_date, submitter_hash)
        )
      `
    })().catch((error) => {
      schemaSetup = undefined
      throw error
    })
  }
  await schemaSetup
  return sql
}

function dateFromDatabase(value: Date | string): string {
  return new Date(value).toISOString()
}

function filenameFor(id: string, pathname: string, approvedAt?: string): string {
  const extension = pathname.endsWith(".png") ? "png" : "jpg"
  return approvedAt ? `${Date.parse(approvedAt)}-${id}.${extension}` : `${id}.${extension}`
}

const cloudImageRowSchema = z.object({
  id: z.string(),
  blob_path: z.string(),
  caption: z.string(),
  username: z.string(),
  submitted_at: z.union([z.date(), z.string()]),
  approved_at: z.union([z.date(), z.string()]).nullable().optional(),
})

function mapCloudImage(value: unknown): CloudGalleryImage {
  const row = cloudImageRowSchema.parse(value)
  const submittedAt = dateFromDatabase(row.submitted_at)
  const approvedAt = row.approved_at ? dateFromDatabase(row.approved_at) : undefined
  return {
    id: row.id,
    filename: filenameFor(row.id, row.blob_path, approvedAt),
    blobPath: row.blob_path,
    caption: row.caption,
    username: row.username,
    submittedAt,
    ...(approvedAt ? { approvedAt } : {}),
  }
}

function assertBlobConfiguration(): void {
  if (!getBlobToken()) {
    throw new Error(
      "Gallery cloud storage is missing the Vercel Blob read/write token. Check that the Blob store is connected to this Vercel environment.",
    )
  }
}

export function validateClientUploadMetadata(
  value: unknown,
  pathname: string,
): z.infer<typeof uploadMetadataSchema> {
  const parsed = uploadMetadataSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Submission details are invalid.")
  }

  const expectedPath = `gallery-pending/${parsed.data.id}.${
    parsed.data.contentType === "image/png" ? "png" : "jpg"
  }`
  if (pathname !== expectedPath) {
    throw new Error("The upload path does not match the submission.")
  }
  return parsed.data
}

async function deleteBlobPaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return
  assertBlobConfiguration()
  await del(paths)
}

async function cleanExpiredReservations(
  sql: GallerySql,
): Promise<void> {
  const expired = await sql`
    WITH removed AS (
      DELETE FROM gallery_submissions
      WHERE status = 'uploading'
        AND submitted_at < NOW() - INTERVAL '30 minutes'
      RETURNING blob_path, submitter_hash, submission_date
    ),
    grouped AS (
      SELECT submitter_hash, submission_date, COUNT(*)::INTEGER AS removed_count
      FROM removed
      GROUP BY submitter_hash, submission_date
    ),
    adjusted AS (
      UPDATE gallery_daily_counts AS counts
      SET submission_count = GREATEST(0, counts.submission_count - grouped.removed_count)
      FROM grouped
      WHERE counts.submitter_hash = grouped.submitter_hash
        AND counts.submission_date = grouped.submission_date
      RETURNING counts.submitter_hash
    )
    SELECT blob_path FROM removed
  `

  const paths = expired.map((row) => row.blob_path)
  if (paths.length > 0) {
    try {
      await deleteBlobPaths(paths)
    } catch (error) {
      console.error("Unable to remove expired community image uploads:", error)
    }
  }
}

export async function reserveCloudGalleryUpload(input: {
  metadata: z.infer<typeof uploadMetadataSchema>
  submitterHash: string
  submittedAt?: Date
}): Promise<void> {
  assertBlobConfiguration()
  const sql = await getReadySql()
  await cleanExpiredReservations(sql)

  const submissionDate = (input.submittedAt ?? new Date()).toISOString().slice(0, 10)
  const rows = await sql`
    WITH quota AS (
      INSERT INTO gallery_daily_counts (
        submission_date,
        submitter_hash,
        submission_count
      )
      VALUES (${submissionDate}::DATE, ${input.submitterHash}, 1)
      ON CONFLICT (submission_date, submitter_hash)
      DO UPDATE SET submission_count = gallery_daily_counts.submission_count + 1
      WHERE gallery_daily_counts.submission_count < ${dailySubmissionLimit}
      RETURNING submission_count
    ),
    reservation AS (
      INSERT INTO gallery_submissions (
        id,
        status,
        blob_path,
        content_type,
        caption,
        username,
        submitter_hash,
        submission_date
      )
      SELECT
        ${input.metadata.id}::UUID,
        'uploading',
        ${`gallery-pending/${input.metadata.id}.${input.metadata.contentType === "image/png" ? "png" : "jpg"}`},
        ${input.metadata.contentType},
        ${input.metadata.caption},
        ${input.metadata.username},
        ${input.submitterHash},
        ${submissionDate}::DATE
      FROM quota
      RETURNING id
    )
    SELECT quota.submission_count, reservation.id
    FROM quota
    LEFT JOIN reservation ON TRUE
  `

  if (rows.length === 0) {
    throw new Error("DAILY_LIMIT_REACHED")
  }
  if (!rows[0].id) {
    throw new Error("Unable to reserve this image submission.")
  }
}

export async function cancelCloudGalleryUpload(
  id: string,
  submitterHash: string,
): Promise<void> {
  const sql = await getReadySql()
  const removed = await sql`
    WITH removed AS (
      DELETE FROM gallery_submissions
      WHERE id = ${id}::UUID
        AND status = 'uploading'
        AND submitter_hash = ${submitterHash}
      RETURNING blob_path, submitter_hash, submission_date
    ),
    adjusted AS (
      UPDATE gallery_daily_counts AS counts
      SET submission_count = GREATEST(0, counts.submission_count - 1)
      FROM removed
      WHERE counts.submitter_hash = removed.submitter_hash
        AND counts.submission_date = removed.submission_date
      RETURNING counts.submitter_hash
    )
    SELECT blob_path FROM removed
  `
  await deleteBlobPaths(removed.map((row) => row.blob_path))
}

async function getBlobSignature(pathname: string): Promise<"png" | "jpg"> {
  assertBlobConfiguration()
  const result = await get(pathname, { access: privateBlobAccess })
  if (!result?.stream) {
    throw new Error("The uploaded image could not be found in Blob storage.")
  }

  const reader = result.stream.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (length < 8) {
      const next = await reader.read()
      if (next.done) break
      chunks.push(next.value)
      length += next.value.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }

  const signature = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  if (
    signature.length >= 8 &&
    signature.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return "png"
  }
  if (signature.length >= 3 && signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff) {
    return "jpg"
  }
  throw new Error("The uploaded file is not a valid PNG or JPEG image.")
}

export async function completeCloudGalleryUpload(input: {
  id: string
  submitterHash: string
}): Promise<{ remainingToday: number; cleanupWarning?: string }> {
  assertBlobConfiguration()
  const sql = await getReadySql()
  const rows = await sql`
    SELECT id, status, blob_path, content_type, submitter_hash, submission_date
    FROM gallery_submissions
    WHERE id = ${input.id}::UUID
  `
  const submission = rows[0]
  if (!submission) {
    throw new Error("UPLOAD_RESERVATION_NOT_FOUND")
  }
  if (submission.submitter_hash.trim() !== input.submitterHash) {
    throw new Error("UPLOAD_SUBMITTER_MISMATCH")
  }
  if (submission.status !== "uploading") {
    if (submission.status === "pending") {
      const counts = await sql`
        SELECT submission_count
        FROM gallery_daily_counts
        WHERE submission_date = ${submission.submission_date}::DATE
          AND submitter_hash = ${input.submitterHash}
      `
      return {
        remainingToday: Math.max(
          0,
          dailySubmissionLimit - Number(counts[0]?.submission_count ?? 0),
        ),
      }
    }
    throw new Error("UPLOAD_ALREADY_MODERATED")
  }

  const signature = await getBlobSignature(submission.blob_path)
  if (
    (signature === "png" && submission.content_type !== "image/png") ||
    (signature === "jpg" && submission.content_type !== "image/jpeg")
  ) {
    await cancelCloudGalleryUpload(input.id, input.submitterHash)
    throw new Error("The uploaded file type does not match its image contents.")
  }

  const removed = await sql.transaction((transaction) => [
    transaction`SELECT pg_advisory_xact_lock(741920261)`,
    transaction`
      UPDATE gallery_submissions
      SET status = 'pending', submitted_at = NOW()
      WHERE id = ${input.id}::UUID AND status = 'uploading'
      RETURNING id
    `,
    transaction`
      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY submitted_at DESC, id DESC) AS position
        FROM gallery_submissions
        WHERE status = 'pending'
      )
      DELETE FROM gallery_submissions
      WHERE id IN (SELECT id FROM ranked WHERE position > ${maximumQueuedSubmissions})
      RETURNING blob_path
    `,
  ])
  if (removed[1].length === 0) {
    const current = await sql`
      SELECT status FROM gallery_submissions WHERE id = ${input.id}::UUID
    `
    if (current[0]?.status !== "pending") {
      throw new Error("UPLOAD_RESERVATION_NOT_FOUND")
    }
  }
  let cleanupWarning: string | undefined
  const expiredPaths = removed[2].map((row) => row.blob_path)
  if (expiredPaths.length > 0) {
    try {
      await deleteBlobPaths(expiredPaths)
    } catch (error) {
      console.error("Unable to remove expired queued community images:", error)
      cleanupWarning =
        "Your image was submitted, but an older queued image could not be removed."
    }
  }

  const counts = await sql`
    SELECT submission_count
    FROM gallery_daily_counts
    WHERE submission_date = ${submission.submission_date}::DATE
      AND submitter_hash = ${input.submitterHash}
  `
  return {
    remainingToday: Math.max(
      0,
      dailySubmissionLimit - Number(counts[0]?.submission_count ?? 0),
    ),
    cleanupWarning,
  }
}

export async function getCloudQueuedGalleryImages(): Promise<CloudGalleryImage[]> {
  const sql = await getReadySql()
  const rows = await sql`
    SELECT id::TEXT, blob_path, caption, username, submitted_at
    FROM gallery_submissions
    WHERE status = 'pending'
    ORDER BY submitted_at ASC, id ASC
  `
  return rows.map(mapCloudImage)
}

export async function getCloudApprovedGalleryImages(): Promise<CloudGalleryImage[]> {
  const sql = await getReadySql()
  const rows = await sql`
    SELECT id::TEXT, blob_path, caption, username, submitted_at, approved_at
    FROM gallery_submissions
    WHERE status = 'approved'
    ORDER BY approved_at DESC, id DESC
  `
  return rows.map(mapCloudImage)
}

export async function moderateCloudGalleryImage(input: {
  id: string
  action: "approve" | "reject"
  caption?: string
  username?: string
}): Promise<{ warning?: string }> {
  const sql = await getReadySql()
  const rows = await sql`
    SELECT blob_path, status
    FROM gallery_submissions
    WHERE id = ${input.id}::UUID
  `
  const submission = rows[0]
  if (!submission || submission.status !== "pending") {
    throw new Error("SUBMISSION_NOT_FOUND")
  }

  if (input.action === "approve") {
    const updated = await sql`
      UPDATE gallery_submissions
      SET status = 'approved',
          caption = ${input.caption ?? ""},
          username = ${input.username?.trim() ?? ""},
          approved_at = NOW()
      WHERE id = ${input.id}::UUID AND status = 'pending'
      RETURNING id
    `
    if (updated.length === 0) {
      throw new Error("SUBMISSION_NOT_FOUND")
    }
    return {}
  }

  const removed = await sql`
    DELETE FROM gallery_submissions
    WHERE id = ${input.id}::UUID AND status = 'pending'
    RETURNING id
  `
  if (removed.length === 0) {
    throw new Error("SUBMISSION_NOT_FOUND")
  }
  try {
    await deleteBlobPaths([submission.blob_path])
    return {}
  } catch (error) {
    console.error("Unable to delete rejected community image from Blob storage:", error)
    return {
      warning: "The image was rejected, but its Blob file could not be deleted.",
    }
  }
}

export async function deleteCloudApprovedGalleryImage(
  id: string,
): Promise<{ warning?: string }> {
  const sql = await getReadySql()
  const removed = await sql`
    DELETE FROM gallery_submissions
    WHERE id = ${id}::UUID AND status = 'approved'
    RETURNING blob_path
  `
  if (removed.length === 0) {
    throw new Error("APPROVED_IMAGE_NOT_FOUND")
  }

  try {
    await deleteBlobPaths([removed[0].blob_path])
    return {}
  } catch (error) {
    console.error("Unable to delete approved community image from Blob storage:", error)
    return {
      warning: "The image was removed from the gallery, but its Blob file could not be deleted.",
    }
  }
}

export async function getCloudGalleryBlobPath(
  id: string,
  status: "pending" | "approved",
): Promise<string | null> {
  const sql = await getReadySql()
  const rows = await sql`
    SELECT blob_path
    FROM gallery_submissions
    WHERE id = ${id}::UUID AND status = ${status}
  `
  return rows[0]?.blob_path ?? null
}

export async function createCloudGalleryReadUrl(pathname: string): Promise<string> {
  assertBlobConfiguration()
  const validUntil = Date.now() + 15 * 60 * 1000
  const signedToken = await issueSignedToken({
    pathname,
    operations: ["get"],
    validUntil,
  })
  const { presignedUrl } = await presignUrl(signedToken, {
    access: privateBlobAccess,
    operation: "get",
    pathname,
    validUntil,
  })
  return presignedUrl
}

export async function createCloudUploadToken(body: unknown, request: Request) {
  assertBlobConfiguration()
  await getReadySql()
  const bodySchema = z
    .object({
      type: z.literal("blob.generate-client-token"),
      payload: z
        .object({
          pathname: z.string().max(200),
          multipart: z.boolean(),
          clientPayload: z.string().max(512).nullable(),
        })
        .strict(),
    })
    .strict()
  const parsedBody = bodySchema.safeParse(body)
  if (!parsedBody.success) {
    throw new Error("The Blob upload authorization request is invalid.")
  }

  return handleUpload({
    body: parsedBody.data,
    request,
    onBeforeGenerateToken: async (pathname, clientPayload) => {
      let metadata: unknown
      try {
        metadata = JSON.parse(clientPayload ?? "")
      } catch {
        throw new Error("Submission details are missing or invalid.")
      }

      const validated = validateClientUploadMetadata(metadata, pathname)
      const address =
        request.headers.get("x-real-ip")?.trim() ||
        request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
        "unknown"
      const submitterHash = hashGallerySubmitterAddress(address)
      await reserveCloudGalleryUpload({
        metadata: validated,
        submitterHash,
      })

      return {
        allowedContentTypes: [validated.contentType],
        maximumSizeInBytes: maximumImageSize - 1,
        validUntil: Date.now() + 10 * 60 * 1000,
        tokenPayload: JSON.stringify({
          id: validated.id,
          submitterHash,
        }),
      }
    },
  })
}

export function hashGallerySubmitterAddress(address: string): string {
  return createHash("sha256").update(address.trim().toLowerCase()).digest("hex")
}

export async function cancelCloudGalleryUploadForRequest(
  id: string,
  address: string,
): Promise<void> {
  await cancelCloudGalleryUpload(id, hashGallerySubmitterAddress(address))
}

export async function completeCloudGalleryUploadForRequest(
  id: string,
  address: string,
): Promise<{ remainingToday: number; cleanupWarning?: string }> {
  return completeCloudGalleryUpload({
    id,
    submitterHash: hashGallerySubmitterAddress(address),
  })
}
