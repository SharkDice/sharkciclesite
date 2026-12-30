import { NextRequest, NextResponse } from "next/server"
import { authorizeNewsAdmin } from "@/lib/news-auth"
import {
  createGalleryPreviewToken,
  galleryDailySubmissionLimit,
  galleryImageMaximumSize,
  getQueuedGalleryImages,
  hashSubmitterAddress,
  submitGalleryImage,
  validateGalleryImage,
} from "@/lib/gallery"
import {
  completeCloudGalleryUploadForRequest,
  isGalleryCloudMode,
} from "@/lib/gallery-cloud"
import { z } from "zod"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const captionSchema = z.string().max(50)
const usernameSchema = z.string().trim().min(1, "Enter your name.").max(50)

export async function GET(request: NextRequest) {
  const unauthorized = authorizeNewsAdmin(request)
  if (unauthorized) return unauthorized

  try {
    const submissions = await getQueuedGalleryImages()
    return NextResponse.json(
      submissions.map((submission) => ({
        ...submission,
        previewUrl: `/api/gallery/pending/${submission.id}?token=${createGalleryPreviewToken(submission.id)}`,
      })),
      {
        headers: { "Cache-Control": "no-store" },
      },
    )
  } catch (error) {
    console.error("Unable to read queued gallery submissions:", error)
    return NextResponse.json(
      { error: "Unable to load submissions. Check the server logs for details." },
      { status: 500 },
    )
  }
}

export async function POST(request: NextRequest) {
  if (isGalleryCloudMode()) {
    let input: unknown
    try {
      input = await request.json()
    } catch {
      return NextResponse.json(
        { error: "The completed upload request must be valid JSON." },
        { status: 400 },
      )
    }

    const parsed = z.object({ id: z.string().uuid() }).strict().safeParse(input)
    if (!parsed.success) {
      return NextResponse.json({ error: "A valid upload ID is required." }, { status: 400 })
    }

    const address =
      request.headers.get("x-real-ip")?.trim() ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown"
    try {
      const result = await completeCloudGalleryUploadForRequest(
        parsed.data.id,
        address,
      )
      return NextResponse.json(
        {
          success: true,
          remainingToday: result.remainingToday,
          dailyLimit: galleryDailySubmissionLimit,
          warning: result.cleanupWarning,
        },
        { status: 201 },
      )
    } catch (error) {
      if (error instanceof Error && error.message === "DAILY_LIMIT_REACHED") {
        return NextResponse.json(
          { error: "You have reached the limit of 10 image submissions today." },
          { status: 429 },
        )
      }
      if (error instanceof Error && error.message === "UPLOAD_RESERVATION_NOT_FOUND") {
        return NextResponse.json(
          { error: "This upload authorization expired. Please select the image and try again." },
          { status: 410 },
        )
      }
      console.error("Unable to finalize community gallery upload:", error)
      return NextResponse.json(
        {
          error:
            error instanceof Error && error.message.includes("storage")
              ? error.message
              : "The image uploaded, but the server could not add it to the moderation queue. Please retry or contact the site administrator.",
        },
        { status: 500 },
      )
    }
  }

  if (process.env.VERCEL === "1") {
    return NextResponse.json(
      { error: "Persistent gallery storage is not configured for this Vercel deployment." },
      { status: 503 },
    )
  }

  const contentLengthHeader = request.headers.get("content-length")
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader)
    if (
      !Number.isFinite(contentLength) ||
      contentLength > galleryImageMaximumSize + 128 * 1024
    ) {
      return NextResponse.json(
        { error: "Image must be smaller than 25 MB." },
        { status: 413 },
      )
    }
  }

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json(
      { error: "Choose a valid PNG or JPEG image and try again." },
      { status: 400 },
    )
  }

  const image = formData.get("image")
  if (!(image instanceof File)) {
    return NextResponse.json({ error: "Choose an image to upload." }, { status: 400 })
  }
  if (image.size === 0 || image.size >= galleryImageMaximumSize) {
    return NextResponse.json(
      { error: "Image must be greater than 0 bytes and smaller than 25 MB." },
      { status: 413 },
    )
  }
  if (!["image/png", "image/jpeg"].includes(image.type)) {
    return NextResponse.json(
      { error: "Only PNG and JPEG images are supported." },
      { status: 400 },
    )
  }

  const parsedCaption = captionSchema.safeParse(formData.get("caption") ?? "")
  if (!parsedCaption.success) {
    return NextResponse.json(
      { error: "Captions must be 50 characters or fewer." },
      { status: 400 },
    )
  }

  const parsedUsername = usernameSchema.safeParse(formData.get("username") ?? "")
  if (!parsedUsername.success) {
    return NextResponse.json(
      { error: parsedUsername.error.issues[0]?.message ?? "Enter a name of 50 characters or fewer." },
      { status: 400 },
    )
  }

  const contents = Buffer.from(await image.arrayBuffer())
  const extension = validateGalleryImage(contents)
  if (
    !extension ||
    (extension === "png" && image.type !== "image/png") ||
    (extension === "jpg" && image.type !== "image/jpeg")
  ) {
    return NextResponse.json(
      { error: "The file contents must be a valid PNG or JPEG image." },
      { status: 400 },
    )
  }

  const forwardedAddress = request.headers
    .get("x-forwarded-for")
    ?.split(",")[0]
    ?.trim()
  const submitterAddress =
    request.headers.get("x-real-ip")?.trim() || forwardedAddress || "unknown"

  try {
    const result = await submitGalleryImage(
      contents,
      extension,
      parsedCaption.data.trim(),
      parsedUsername.data,
      hashSubmitterAddress(submitterAddress),
    )
    return NextResponse.json(
      {
        success: true,
        remainingToday: result.remainingToday,
        dailyLimit: galleryDailySubmissionLimit,
        warning: result.cleanupWarning,
      },
      { status: 201 },
    )
  } catch (error) {
    if (error instanceof Error && error.message === "DAILY_LIMIT_REACHED") {
      return NextResponse.json(
        { error: "You have reached the limit of 10 image submissions today." },
        { status: 429 },
      )
    }
    console.error("Unable to save gallery submission:", error)
    const errorCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined
    if (errorCode === "EROFS" || errorCode === "EACCES") {
      return NextResponse.json(
        {
          error:
            "The server cannot write uploaded images to local storage. Configure a persistent, writable image storage provider before accepting community uploads.",
        },
        { status: 503 },
      )
    }
    if (errorCode === "ENOSPC") {
      return NextResponse.json(
        { error: "The server has run out of storage space. Please contact the site administrator." },
        { status: 507 },
      )
    }
    return NextResponse.json(
      {
        error:
          "The server could not save your image. The failure was logged for the site administrator; please try again later.",
      },
      { status: 500 },
    )
  }
}
