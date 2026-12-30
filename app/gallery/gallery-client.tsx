"use client"

import { ChangeEvent, FormEvent, useState } from "react"
import Image from "next/image"
import Link from "next/link"
import { ImageModal } from "@/components/image-modal"
import { Button } from "@/components/ui/button"
import { Home, ImagePlus, Loader2 } from "lucide-react"
import { Navigation } from "@/components/navigation"

type GalleryImage = {
  src: string
  alt: string
  caption?: string
  submittedBy?: string
}

const maximumImageSize = 25 * 1024 * 1024

export default function GalleryClient({
  galleryImages,
}: {
  galleryImages: GalleryImage[]
}) {
  const [selectedImage, setSelectedImage] = useState<GalleryImage | null>(null)
  const [showSubmissionForm, setShowSubmissionForm] = useState(false)
  const [caption, setCaption] = useState("")
  const [username, setUsername] = useState("")
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  function validateSelectedFile(event: ChangeEvent<HTMLInputElement>) {
    setError("")
    const file = event.target.files?.[0]
    if (!file) return

    if (file.size === 0 || file.size >= maximumImageSize) {
      setError("Choose an image smaller than 25 MB.")
      event.target.value = ""
      return
    }
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setError("Choose a PNG or JPEG image.")
      event.target.value = ""
    }
  }

  async function submitImage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setUploading(true)
    setError("")
    setNotice("")

    try {
      const form = event.currentTarget
      const file = new FormData(form).get("image")
      if (!(file instanceof File)) {
        setError("Choose an image to upload.")
        return
      }

      const formData = new FormData()
      formData.set("image", file)
      formData.set("caption", caption)
      formData.set("username", username)
      const response = await fetch("/api/gallery/submissions", {
        method: "POST",
        body: formData,
      })
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error ?? "Unable to submit your image.")
      }

      form.reset()
      setCaption("")
      setUsername("")
      setShowSubmissionForm(false)
      setNotice(
        `Thanks! Your image was submitted for approval. You can submit ${result.remainingToday} more today.`,
      )
      if (result.warning) {
        setNotice((current) => `${current} ${result.warning}`)
      }
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "Unable to submit your image.",
      )
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#1A1C1E] text-white">
      <header className="container mx-auto py-6 px-4">
        <Link href="/">
          <Button variant="ghost" className="text-white hover:bg-[#34373C]">
            <Home className="h-4 w-4 mr-2" />
            Back to Home
          </Button>
        </Link>
        <h1 className="text-4xl font-bold text-center mt-4">Server Gallery</h1>
      </header>

      <Navigation />

      <main className="container mx-auto px-4 py-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-gray-300">
            Share an image from the server with the community! All submissions are reviewed before being displayed in the gallery. 
          </p>
          <Button
            type="button"
            onClick={() => {
              setShowSubmissionForm((current) => !current)
              setError("")
            }}
          >
            <ImagePlus className="mr-2 h-4 w-4" />
            Contribute your own image to SharkcicleSmp
          </Button>
        </div>

        {showSubmissionForm && (
          <form
            onSubmit={submitImage}
            className="mb-8 max-w-2xl space-y-4 rounded-lg border border-white/10 bg-[#2C2F33] p-5"
          >
            <div>
              <label htmlFor="gallery-image" className="mb-2 block text-sm font-medium">
                Image
              </label>
              <input
                id="gallery-image"
                name="image"
                type="file"
                accept="image/png,image/jpeg"
                required
                disabled={uploading}
                onChange={validateSelectedFile}
                className="block w-full text-sm text-gray-300 file:mr-4 file:rounded-md file:border-0 file:bg-[#1A1C1E] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-[#34373C]"
              />
              <p className="mt-2 text-xs text-gray-400">
                PNG or JPEG only. Maximum size is 25 MB.
              </p>
            </div>
            <div>
              <label htmlFor="gallery-username" className="mb-2 block text-sm font-medium">
                Your name
              </label>
              <input
                id="gallery-username"
                name="username"
                type="text"
                value={username}
                maxLength={50}
                required
                disabled={uploading}
                onChange={(event) => setUsername(event.target.value)}
                className="h-10 w-full rounded-md border border-gray-600 bg-[#1A1C1E] px-3 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
              />
              <p className="mt-1 text-right text-xs text-gray-500">
                {username.length}/50
              </p>
            </div>
            <div>
              <label htmlFor="gallery-caption" className="mb-2 block text-sm font-medium">
                Caption <span className="text-gray-400">(optional)</span>
              </label>
              <input
                id="gallery-caption"
                type="text"
                value={caption}
                maxLength={50}
                disabled={uploading}
                onChange={(event) => setCaption(event.target.value)}
                className="h-10 w-full rounded-md border border-gray-600 bg-[#1A1C1E] px-3 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
              />
              <p className="mt-1 text-right text-xs text-gray-500">
                {caption.length}/50
              </p>
            </div>
            {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            <Button type="submit" disabled={uploading}>
              {uploading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Submit for approval
            </Button>
          </form>
        )}
        {notice && <p role="status" className="mb-6 text-sm text-emerald-300">{notice}</p>}
        {!showSubmissionForm && error && (
          <p role="alert" className="mb-6 text-sm text-red-300">{error}</p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {galleryImages.map((image) => (
            <div
              key={image.src}
              className="overflow-hidden rounded-lg"
            >
              <button
                type="button"
                className="relative block aspect-square w-full cursor-pointer transition-opacity hover:opacity-90"
                onClick={() => setSelectedImage(image)}
                aria-label={`View image: ${image.alt}`}
              >
                <Image
                  src={image.src}
                  alt={image.alt}
                  fill
                  className="object-cover"
                  sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                />
              </button>
              {image.caption && (
                <p className="bg-[#2C2F33] px-3 py-2 text-sm text-gray-200">
                  {image.caption}
                </p>
              )}
              {image.submittedBy && (
                <p className="bg-[#2C2F33] px-3 pb-2 text-sm text-gray-400">
                  Image submitted by {image.submittedBy}
                </p>
              )}
            </div>
          ))}
        </div>
      </main>

      {selectedImage && (
        <ImageModal
          isOpen={true}
          onClose={() => setSelectedImage(null)}
          src={selectedImage.src}
          alt={selectedImage.alt}
        />
      )}
    </div>
  )
}
