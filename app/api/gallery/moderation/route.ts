import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { moderateGalleryImage } from "@/lib/gallery"
import { authorizeNewsAdmin } from "@/lib/news-auth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const moderationSchema = z.discriminatedUnion("action", [
  z
    .object({
      id: z.string().uuid(),
      action: z.literal("approve"),
      caption: z.string().max(50).optional(),
      username: z.string().trim().min(1).max(50),
    })
    .strict(),
  z
    .object({
      id: z.string().uuid(),
      action: z.literal("reject"),
    })
    .strict(),
])

export async function POST(request: NextRequest) {
  const unauthorized = authorizeNewsAdmin(request)
  if (unauthorized) return unauthorized

  let input: unknown
  try {
    input = await request.json()
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 })
  }

  const parsed = moderationSchema.safeParse(input)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Moderation details are invalid." },
      { status: 400 },
    )
  }

  try {
    const result =
      parsed.data.action === "approve"
        ? await moderateGalleryImage({
            ...parsed.data,
            caption: parsed.data.caption?.trim(),
          })
        : await moderateGalleryImage(parsed.data)
    return NextResponse.json({ success: true, warning: result.warning })
  } catch (error) {
    if (error instanceof Error && error.message === "SUBMISSION_NOT_FOUND") {
      return NextResponse.json({ error: "Submission not found." }, { status: 404 })
    }
    console.error("Unable to moderate gallery submission:", error)
    return NextResponse.json(
      { error: "Unable to moderate the image. Check the server logs for details." },
      { status: 500 },
    )
  }
}
