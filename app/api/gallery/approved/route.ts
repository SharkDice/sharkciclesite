import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import {
  deleteApprovedGalleryImage,
  getApprovedGalleryImages,
} from "@/lib/gallery"
import { authorizeNewsAdmin } from "@/lib/news-auth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const deleteInputSchema = z.object({ id: z.string().uuid() }).strict()

export async function GET(request: NextRequest) {
  const unauthorized = authorizeNewsAdmin(request)
  if (unauthorized) return unauthorized

  try {
    return NextResponse.json(await getApprovedGalleryImages(), {
      headers: { "Cache-Control": "no-store" },
    })
  } catch (error) {
    console.error("Unable to read approved gallery images:", error)
    return NextResponse.json(
      { error: "Unable to load approved images. Check the server logs for details." },
      { status: 500 },
    )
  }
}

export async function DELETE(request: NextRequest) {
  const unauthorized = authorizeNewsAdmin(request)
  if (unauthorized) return unauthorized

  let input: unknown
  try {
    input = await request.json()
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 })
  }

  const parsed = deleteInputSchema.safeParse(input)
  if (!parsed.success) {
    return NextResponse.json({ error: "A valid image ID is required." }, { status: 400 })
  }

  try {
    const result = await deleteApprovedGalleryImage(parsed.data.id)
    return NextResponse.json({ success: true, warning: result.warning })
  } catch (error) {
    if (error instanceof Error && error.message === "APPROVED_IMAGE_NOT_FOUND") {
      return NextResponse.json({ error: "Approved image not found." }, { status: 404 })
    }
    console.error("Unable to delete approved gallery image:", error)
    return NextResponse.json(
      { error: "Unable to delete the image. Check the server logs for details." },
      { status: 500 },
    )
  }
}
