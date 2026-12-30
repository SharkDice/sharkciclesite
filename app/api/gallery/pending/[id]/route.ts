import { readFile } from "fs/promises"
import { NextRequest, NextResponse } from "next/server"
import {
  getPendingGalleryImagePath,
  isValidGalleryPreviewToken,
} from "@/lib/gallery"
import {
  createCloudGalleryReadUrl,
  getCloudGalleryBlobPath,
  isGalleryCloudMode,
} from "@/lib/gallery-cloud"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const { id } = params
  const token = request.nextUrl.searchParams.get("token") ?? ""
  if (!isValidGalleryPreviewToken(id, token)) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401 })
  }

  try {
    if (isGalleryCloudMode()) {
      const blobPath = await getCloudGalleryBlobPath(id, "pending")
      if (!blobPath) {
        return NextResponse.json({ error: "Submission not found." }, { status: 404 })
      }
      const signedUrl = await createCloudGalleryReadUrl(blobPath)
      return new NextResponse(null, {
        status: 307,
        headers: {
          "Cache-Control": "private, no-store",
          Location: signedUrl,
        },
      })
    }

    const imagePath = await getPendingGalleryImagePath(id)
    if (!imagePath) {
      return NextResponse.json({ error: "Submission not found." }, { status: 404 })
    }

    const contents = await readFile(imagePath)
    const contentType = imagePath.endsWith(".png") ? "image/png" : "image/jpeg"
    return new NextResponse(contents, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error) {
    console.error("Unable to read pending gallery image:", error)
    return NextResponse.json(
      { error: "Unable to load this image." },
      { status: 500 },
    )
  }
}
