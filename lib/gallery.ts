import { createHash, createHmac, randomUUID, timingSafeEqual } from "crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "fs/promises"
import path from "path"
import { z } from "zod"
import {
  deleteCloudApprovedGalleryImage,
  getCloudApprovedGalleryImages,
  getCloudQueuedGalleryImages,
  isGalleryCloudMode,
  moderateCloudGalleryImage,
} from "@/lib/gallery-cloud"

const maximumImageSize = 25 * 1024 * 1024
const dailySubmissionLimit = 10
const maximumQueuedSubmissions = 50

const queuedImageSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string().regex(/^[0-9a-f-]{36}\.(png|jpg)$/i),
    blobPath: z.string().startsWith("gallery-pending/").optional(),
    caption: z.string().max(50),
    username: z.string().max(50).default(""),
    submittedAt: z.string().datetime(),
  })
  .strict()

const approvedImageSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string().regex(/^\d+-[0-9a-f-]{36}\.(png|jpg)$/i),
    blobPath: z.string().startsWith("gallery-pending/").optional(),
    caption: z.string().max(50),
    username: z.string().max(50).default(""),
    approvedAt: z.string().datetime(),
  })
  .strict()

const galleryStoreSchema = z
  .object({
    pending: z.array(queuedImageSchema),
    approved: z.array(approvedImageSchema),
    dailyCounts: z.record(z.number().int().nonnegative()),
  })
  .strict()

export type QueuedGalleryImage = z.infer<typeof queuedImageSchema>
export type ApprovedGalleryImage = z.infer<typeof approvedImageSchema>

type GalleryStore = z.infer<typeof galleryStoreSchema>

const dataDirectory = path.join(process.cwd(), "data")
const storeFile = path.join(dataDirectory, "gallery-submissions.json")
const pendingImagesDirectory = path.join(dataDirectory, "gallery-submissions")
const approvedImagesDirectory = path.join(dataDirectory, "gallery-approved")

let storeQueue: Promise<void> = Promise.resolve()

function withStoreLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = storeQueue.then(operation, operation)
  storeQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

async function readStore(): Promise<GalleryStore> {
  let contents: string
  try {
    contents = await readFile(storeFile, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { pending: [], approved: [], dailyCounts: {} }
    }
    throw error
  }

  const parsed = galleryStoreSchema.safeParse(JSON.parse(contents))
  if (!parsed.success) {
    throw new Error(`Gallery submission data is invalid: ${parsed.error.message}`)
  }
  return parsed.data
}

async function saveStore(store: GalleryStore): Promise<void> {
  await mkdir(dataDirectory, { recursive: true })
  const temporaryFile = path.join(dataDirectory, `gallery-${randomUUID()}.tmp`)
  try {
    await writeFile(temporaryFile, `${JSON.stringify(store, null, 2)}\n`, "utf8")
    await rename(temporaryFile, storeFile)
  } catch (error) {
    await unlink(temporaryFile).catch(() => undefined)
    throw error
  }
}

function pendingImagePath(filename: string): string {
  return path.join(pendingImagesDirectory, path.basename(filename))
}

export function hashSubmitterAddress(address: string): string {
  return createHash("sha256").update(address.trim().toLowerCase()).digest("hex")
}

export async function getQueuedGalleryImages(): Promise<QueuedGalleryImage[]> {
  if (isGalleryCloudMode()) {
    return (await getCloudQueuedGalleryImages()).map((image) => ({
      id: image.id,
      filename: image.filename,
      blobPath: image.blobPath,
      caption: image.caption,
      username: image.username,
      submittedAt: image.submittedAt,
    }))
  }
  return (await readStore()).pending
}

export async function getApprovedGalleryImages(): Promise<ApprovedGalleryImage[]> {
  if (isGalleryCloudMode()) {
    return (await getCloudApprovedGalleryImages()).map((image) => {
      if (!image.approvedAt) {
        throw new Error(`Approved gallery image "${image.id}" has no approval date.`)
      }
      return {
        id: image.id,
        filename: image.filename,
        blobPath: image.blobPath,
        caption: image.caption,
        username: image.username,
        approvedAt: image.approvedAt,
      }
    })
  }
  return (await readStore()).approved
}

export async function submitGalleryImage(
  contents: Buffer,
  extension: "png" | "jpg",
  caption: string,
  username: string,
  submitterHash: string,
): Promise<{ remainingToday: number; cleanupWarning?: string }> {
  return withStoreLock(async () => {
    const store = await readStore()
    const today = new Date().toISOString().slice(0, 10)
    const dailyKey = `${today}:${submitterHash}`
    const count = store.dailyCounts[dailyKey] ?? 0
    if (count >= dailySubmissionLimit) {
      throw new Error("DAILY_LIMIT_REACHED")
    }

    await mkdir(pendingImagesDirectory, { recursive: true })
    const id = randomUUID()
    const filename = `${id}.${extension}`
    const imagePath = pendingImagePath(filename)
    await writeFile(imagePath, contents, { flag: "wx" })

    const submission: QueuedGalleryImage = {
      id,
      filename,
      caption,
      username,
      submittedAt: new Date().toISOString(),
    }
    const updatedStore: GalleryStore = {
      ...store,
      pending: [...store.pending, submission],
      dailyCounts: {
        ...Object.fromEntries(
          Object.entries(store.dailyCounts).filter(([key]) =>
            key.startsWith(`${today}:`),
          ),
        ),
        [dailyKey]: count + 1,
      },
    }
    const removedImages = updatedStore.pending.splice(
      0,
      Math.max(0, updatedStore.pending.length - maximumQueuedSubmissions),
    )

    try {
      await saveStore(updatedStore)
    } catch (error) {
      await unlink(imagePath).catch(() => undefined)
      throw error
    }

    let cleanupWarning: string | undefined
    for (const removedImage of removedImages) {
      try {
        await unlink(pendingImagePath(removedImage.filename))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.error("Unable to remove an expired gallery submission:", error)
          cleanupWarning =
            "Your submission was received, but an expired queued image could not be removed."
        }
      }
    }

    return {
      remainingToday: dailySubmissionLimit - count - 1,
      cleanupWarning,
    }
  })
}

export async function moderateGalleryImage(input: {
  id: string
  action: "approve" | "reject"
  caption?: string
  username?: string
}): Promise<{ warning?: string }> {
  if (isGalleryCloudMode()) {
    return moderateCloudGalleryImage(input)
  }
  return withStoreLock(async () => {
    const store = await readStore()
    const index = store.pending.findIndex((image) => image.id === input.id)
    if (index < 0) {
      throw new Error("SUBMISSION_NOT_FOUND")
    }

    const submission = store.pending[index]
    const pendingPath = pendingImagePath(submission.filename)
    const pending = store.pending.filter((image) => image.id !== input.id)

    if (input.action === "approve") {
      const approved: ApprovedGalleryImage = {
        id: submission.id,
        filename: `${Date.now()}-${submission.id}.${path.extname(submission.filename).slice(1)}`,
        caption: input.caption ?? submission.caption,
        username: input.username?.trim() || submission.username,
        approvedAt: new Date().toISOString(),
      }
      await mkdir(approvedImagesDirectory, { recursive: true })
      const approvedPath = path.join(approvedImagesDirectory, approved.filename)
      await rename(pendingPath, approvedPath)
      try {
        await saveStore({
          ...store,
          pending,
          approved: [...store.approved, approved],
        })
      } catch (error) {
        await rename(approvedPath, pendingPath).catch((rollbackError) => {
          console.error("Unable to roll back gallery image approval:", rollbackError)
        })
        throw error
      }
      return {}
    }

    const discardedPath = `${pendingPath}.${randomUUID()}.deleting`
    await rename(pendingPath, discardedPath)
    try {
      await saveStore({ ...store, pending })
    } catch (error) {
      await rename(discardedPath, pendingPath).catch((rollbackError) => {
        console.error("Unable to roll back gallery image rejection:", rollbackError)
      })
      throw error
    }

    try {
      await unlink(discardedPath)
      return {}
    } catch (error) {
      console.error("Unable to remove rejected gallery image:", error)
      return { warning: "The submission was rejected, but its image file could not be removed." }
    }
  })
}

export async function deleteApprovedGalleryImage(
  id: string,
): Promise<{ warning?: string }> {
  if (isGalleryCloudMode()) {
    return deleteCloudApprovedGalleryImage(id)
  }
  return withStoreLock(async () => {
    const store = await readStore()
    const image = store.approved.find((approved) => approved.id === id)
    if (!image) {
      throw new Error("APPROVED_IMAGE_NOT_FOUND")
    }

    const imagePath = path.join(approvedImagesDirectory, path.basename(image.filename))
    const discardedPath = `${imagePath}.${randomUUID()}.deleting`
    await rename(imagePath, discardedPath)
    try {
      await saveStore({
        ...store,
        approved: store.approved.filter((approved) => approved.id !== id),
      })
    } catch (error) {
      await rename(discardedPath, imagePath).catch((rollbackError) => {
        console.error("Unable to roll back approved gallery image deletion:", rollbackError)
      })
      throw error
    }

    try {
      await unlink(discardedPath)
      return {}
    } catch (error) {
      console.error("Unable to remove deleted approved gallery image:", error)
      return { warning: "The image was removed from the gallery, but its file could not be deleted." }
    }
  })
}

export function createGalleryPreviewToken(id: string): string {
  const expiresAt = Date.now() + 15 * 60 * 1000
  const secret = process.env.NEWS_ADMIN_PASSWORD
  if (!secret) {
    throw new Error("Gallery moderation is not configured.")
  }
  const signature = createHmac("sha256", secret)
    .update(`${id}:${expiresAt}`)
    .digest("hex")
  return `${expiresAt}.${signature}`
}

export function isValidGalleryPreviewToken(id: string, token: string): boolean {
  const [expiresAtText, signature] = token.split(".")
  const expiresAt = Number(expiresAtText)
  const secret = process.env.NEWS_ADMIN_PASSWORD
  if (
    !secret ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt < Date.now() ||
    !/^[0-9a-f]{64}$/i.test(signature ?? "")
  ) {
    return false
  }

  const expected = createHmac("sha256", secret)
    .update(`${id}:${expiresAt}`)
    .digest()
  const provided = Buffer.from(signature, "hex")
  return expected.length === provided.length && timingSafeEqual(expected, provided)
}

export async function getPendingGalleryImagePath(id: string): Promise<string | null> {
  const submission = (await readStore()).pending.find((image) => image.id === id)
  return submission ? pendingImagePath(submission.filename) : null
}

export async function getApprovedGalleryImagePath(id: string): Promise<string | null> {
  const image = (await readStore()).approved.find((approved) => approved.id === id)
  return image ? path.join(approvedImagesDirectory, path.basename(image.filename)) : null
}

export function validateGalleryImage(
  contents: Buffer,
): "png" | "jpg" | null {
  if (
    contents.length >= 8 &&
    contents.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return "png"
  }

  if (
    contents.length >= 3 &&
    contents[0] === 0xff &&
    contents[1] === 0xd8 &&
    contents[2] === 0xff
  ) {
    return "jpg"
  }

  return null
}

export const galleryImageMaximumSize = maximumImageSize
export const galleryDailySubmissionLimit = dailySubmissionLimit
