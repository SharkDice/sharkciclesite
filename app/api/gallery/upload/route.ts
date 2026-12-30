import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import {
  cancelCloudGalleryUploadForRequest,
  createCloudUploadToken,
  isGalleryCloudMode,
} from "@/lib/gallery-cloud"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function submitterAddress(request: NextRequest): string {
  return (
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  )
}

function errorResponse(error: unknown): NextResponse {
  const message =
    error instanceof Error ? error.message : "Unable to prepare the image upload."
  if (message === "DAILY_LIMIT_REACHED") {
    return NextResponse.json(
      { error: "You have reached the limit of 10 image submissions today." },
      { status: 429 },
    )
  }
  if (/missing (the )?(Neon|Vercel Blob)|connection string|read\/write token/i.test(message)) {
    return NextResponse.json({ error: message }, { status: 503 })
  }
  if (/invalid|match|characters|size|image|submission details/i.test(message)) {
    return NextResponse.json({ error: message }, { status: 400 })
  }

  console.error("Unable to prepare a community gallery upload:", error)
  return NextResponse.json(
    { error: "The server could not prepare this upload. Please try again later." },
    { status: 500 },
  )
}

export async function POST(request: NextRequest) {
  if (!isGalleryCloudMode()) {
    return NextResponse.json(
      { error: "Direct Blob uploads are not configured for this environment." },
      { status: 503 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { error: "The Blob upload authorization request must be valid JSON." },
      { status: 400 },
    )
  }

  try {
    return NextResponse.json(await createCloudUploadToken(body, request))
  } catch (error) {
    return errorResponse(error)
  }
}

export async function DELETE(request: NextRequest) {
  if (!isGalleryCloudMode()) {
    return NextResponse.json({ success: true })
  }

  let input: unknown
  try {
    input = await request.json()
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 })
  }

  const parsed = z.object({ id: z.string().uuid() }).strict().safeParse(input)
  if (!parsed.success) {
    return NextResponse.json({ error: "A valid upload ID is required." }, { status: 400 })
  }

  try {
    await cancelCloudGalleryUploadForRequest(
      parsed.data.id,
      submitterAddress(request),
    )
    return NextResponse.json({ success: true })
  } catch (error) {
    return errorResponse(error)
  }
}
