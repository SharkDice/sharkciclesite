import { readFile } from "fs/promises"
import { NextResponse } from "next/server"
import { getApprovedGalleryImagePath } from "@/lib/gallery"
import {
  createCloudGalleryReadUrl,
  getCloudGalleryBlobPath,
  isGalleryCloudMode,
} from "@/lib/gallery-cloud"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(
  _request: Request,
  { params }: { params: { id: string } },
) {
  try {
    if (isGalleryCloudMode()) {
      const blobPath = await getCloudGalleryBlobPath(params.id, "approved")
      if (!blobPath) {
        return NextResponse.json({ error: "Image not found." }, { status: 404 })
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

    const imagePath = await getApprovedGalleryImagePath(params.id)
    if (!imagePath) {
      return NextResponse.json({ error: "Image not found." }, { status: 404 })
    }

    const contents = await readFile(imagePath)
    const contentType = imagePath.endsWith(".png") ? "image/png" : "image/jpeg"
    return new NextResponse(contents, {
      headers: {
        "Cache-Control": "public, max-age=60, must-revalidate",
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error) {
    console.error("Unable to read approved gallery image:", error)
    return NextResponse.json(
      { error: "Unable to load this image." },
      { status: 500 },
    )
  }
}
