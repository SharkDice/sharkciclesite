import { GallerySubmissionsManager } from "@/components/gallery-submissions-manager"

export const metadata = {
  title: "Gallery Moderation | Sharkcicle",
}

export default function GalleryAdminPage() {
  return (
    <main className="min-h-screen bg-[#1A1C1E] px-4 py-10 text-white">
      <GallerySubmissionsManager />
    </main>
  )
}
