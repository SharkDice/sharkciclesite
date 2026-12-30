"use client"

import { ChangeEvent, FormEvent, useEffect, useState } from "react"
import Image from "next/image"
import Link from "next/link"
import { upload } from "@vercel/blob/client"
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

function isPublicCommunityImage(
  image: unknown,
): image is { id: string; caption: string; username: string } {
  return (
    typeof image === "object" &&
    image !== null &&
    "id" in image &&
    typeof image.id === "string" &&
    "caption" in image &&
    typeof image.caption === "string" &&
    "username" in image &&
    typeof image.username === "string"
  )
}

async function readUploadResponse<T>(response: Response): Promise<T> {
  const body = await response.text()
  let result: { error?: string } & T
  try {
    result = JSON.parse(body)
  } catch {
    if (response.status === 413) {
      throw new Error(
        "The upload service rejected this request as too large. Direct-to-Blob uploads should avoid the Vercel function limit; please try again or contact the site administrator.",
      )
    }
    const details = body.replace(/\s+/g, " ").trim().slice(0, 200)
    throw new Error(
      `The upload service returned an unexpected response (HTTP ${response.status})${details ? `: ${details}` : "."}`,
    )
  }
  if (!response.ok) {
    throw new Error(result.error ?? `Upload failed (HTTP ${response.status}).`)
  }
  return result
}

export default function GalleryClient({
  galleryImages,
  directUploadEnabled = false,
  storageConfigurationError,
}: {
  galleryImages: GalleryImage[]
  directUploadEnabled?: boolean
  storageConfigurationError?: string
}) {
  const [selectedImage, setSelectedImage] = useState<GalleryImage | null>(null)
  const [communityImages, setCommunityImages] = useState(() =>
    galleryImages.filter((image) => image.src.startsWith("/api/gallery/images/")),
  )
  const [galleryRefreshError, setGalleryRefreshError] = useState("")
  const [showSubmissionForm, setShowSubmissionForm] = useState(false)
  const [caption, setCaption] = useState("")
  const [username, setUsername] = useState("")
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  useEffect(() => {
    let disposed = false
    let refreshing = false

    async function refreshCommunityImages() {
      if (refreshing) return
      refreshing = true
      try {
        const response = await fetch("/api/gallery/public", { cache: "no-store" })
        const result: unknown = await response.json()
        if (!response.ok) {
          throw new Error("Unable to refresh community gallery images.")
        }
        if (!Array.isArray(result) || !result.every(isPublicCommunityImage)) {
          throw new Error("The community gallery returned an invalid response.")
        }
        if (!disposed) {
          setCommunityImages(
            result.map((image) => ({
              src: `/api/gallery/images/${image.id}`,
              alt: image.caption || "Community-submitted gallery image",
              caption: image.caption || undefined,
              submittedBy: image.username || undefined,
            })),
          )
          setGalleryRefreshError("")
        }
      } catch (refreshError) {
        console.error("Unable to refresh community gallery images:", refreshError)
        if (!disposed) {
          setGalleryRefreshError(
            refreshError instanceof Error
              ? refreshError.message
              : "Unable to refresh community gallery images.",
          )
        }
      } finally {
        refreshing = false
      }
    }

    function refreshWhenVisible() {
      if (document.visibilityState === "visible") {
        void refreshCommunityImages()
      }
    }

    void refreshCommunityImages()
    window.addEventListener("focus", refreshWhenVisible)
    document.addEventListener("visibilitychange", refreshWhenVisible)
    return () => {
      disposed = true
      window.removeEventListener("focus", refreshWhenVisible)
      document.removeEventListener("visibilitychange", refreshWhenVisible)
    }
  }, [])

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
    let reservedUploadId: string | undefined

    try {
      const form = event.currentTarget
      const file = new FormData(form).get("image")
      if (!(file instanceof File)) {
        setError("Choose an image to upload.")
        return
      }

      let result: { remainingToday: number; warning?: string }
      if (directUploadEnabled) {
        reservedUploadId = crypto.randomUUID()
        const extension = file.type === "image/png" ? "png" : "jpg"
        const pathname = `gallery-pending/${reservedUploadId}.${extension}`
        await upload(pathname, file, {
          access: "private",
          handleUploadUrl: "/api/gallery/upload",
          clientPayload: JSON.stringify({
            id: reservedUploadId,
            caption,
            username,
            contentType: file.type,
            size: file.size,
          }),
        })

        const completionResponse = await fetch("/api/gallery/submissions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: reservedUploadId }),
        })
        result = await readUploadResponse<{
          remainingToday: number
          warning?: string
        }>(completionResponse)
        reservedUploadId = undefined
      } else {
        const formData = new FormData()
        formData.set("image", file)
        formData.set("caption", caption)
        formData.set("username", username)
        const response = await fetch("/api/gallery/submissions", {
          method: "POST",
          body: formData,
        })
        result = await readUploadResponse<{
          remainingToday: number
          warning?: string
        }>(response)
      }

      form.reset()
      setCaption("")
      setUsername("")
      setShowSubmissionForm(false)
      setNotice(
        `Thanks! Your image was submitted for approval. You can submit ${result.remainingToday ?? 0} more today.`,
      )
      if (result.warning) {
        setNotice((current) => `${current} ${result.warning}`)
      }
    } catch (uploadError) {
      if (reservedUploadId) {
        try {
          await fetch("/api/gallery/upload", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: reservedUploadId }),
          })
        } catch (cleanupError) {
          console.error(
            "Unable to release the failed gallery upload reservation:",
            cleanupError,
          )
        }
      }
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
        {storageConfigurationError && (
          <p role="alert" className="mb-6 text-sm text-amber-300">
            {storageConfigurationError}
          </p>
        )}
        {galleryRefreshError && (
          <p role="alert" className="mb-6 text-sm text-amber-300">
            {galleryRefreshError}
          </p>
        )}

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
          {[...communityImages, ...galleryImages.filter(
            (image) => !image.src.startsWith("/api/gallery/images/"),
          )].map((image) => (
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
