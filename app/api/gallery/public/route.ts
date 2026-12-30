import { NextResponse } from "next/server"
import { unstable_noStore } from "next/cache"
import { getApprovedGalleryImages } from "@/lib/gallery"
import {
  getCloudApprovedGalleryImages,
  hasGalleryCloudConfiguration,
} from "@/lib/gallery-cloud"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  unstable_noStore()
  try {
    const images = hasGalleryCloudConfiguration()
      ? await getCloudApprovedGalleryImages()
      : await getApprovedGalleryImages()
    return NextResponse.json(
      images.map((image) => ({
        id: image.id,
        caption: image.caption,
        username: image.username,
        approvedAt: image.approvedAt,
      })),
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (error) {
    console.error("Unable to load public community gallery images:", error)
    return NextResponse.json(
      { error: "Unable to refresh community gallery images." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
