"use client"

import { FormEvent, useState } from "react"
import Image from "next/image"
import Link from "next/link"
import { ArrowLeft, Check, Loader2, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type {
  ApprovedGalleryImage,
  QueuedGalleryImage,
} from "@/lib/gallery"

type QueuedSubmission = QueuedGalleryImage & { previewUrl: string }

async function readResponse<T>(response: Response): Promise<T> {
  const result = await response.json()
  if (!response.ok) {
    throw new Error(result.error ?? "The request could not be completed.")
  }
  return result as T
}

export function GallerySubmissionsManager() {
  const [password, setPassword] = useState("")
  const [submissions, setSubmissions] = useState<QueuedSubmission[]>([])
  const [approvedImages, setApprovedImages] = useState<ApprovedGalleryImage[]>([])
  const [captions, setCaptions] = useState<Record<string, string>>({})
  const [usernames, setUsernames] = useState<Record<string, string>>({})
  const [authenticated, setAuthenticated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  async function loadSubmissions(candidatePassword: string) {
    setLoading(true)
    setError("")
    setNotice("")
    try {
      const [queueResponse, approvedResponse] = await Promise.all([
        fetch("/api/gallery/submissions", {
          headers: { "x-news-admin-password": candidatePassword },
          cache: "no-store",
        }),
        fetch("/api/gallery/approved", {
          headers: { "x-news-admin-password": candidatePassword },
          cache: "no-store",
        }),
      ])
      const [result, approvedResult] = await Promise.all([
        readResponse<QueuedSubmission[]>(queueResponse),
        readResponse<ApprovedGalleryImage[]>(approvedResponse),
      ])
      setSubmissions(result)
      setApprovedImages(approvedResult)
      setCaptions(Object.fromEntries(result.map((item) => [item.id, item.caption])))
      setUsernames(Object.fromEntries(result.map((item) => [item.id, item.username])))
      setPassword(candidatePassword)
      setAuthenticated(true)
    } catch (loadError) {
      setAuthenticated(false)
      setError(
        loadError instanceof Error ? loadError.message : "Unable to load submissions.",
      )
    } finally {
      setLoading(false)
    }
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await loadSubmissions(password)
  }

  async function moderate(submission: QueuedSubmission, action: "approve" | "reject") {
    setLoading(true)
    setError("")
    setNotice("")
    try {
      const response = await fetch("/api/gallery/moderation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-news-admin-password": password,
        },
        body: JSON.stringify({
          id: submission.id,
          action,
          ...(action === "approve"
            ? {
                caption: captions[submission.id] ?? "",
                username: usernames[submission.id] ?? "",
              }
            : {}),
        }),
      })
      const result = await readResponse<{ warning?: string }>(response)
      setSubmissions((current) => current.filter((item) => item.id !== submission.id))
      let refreshWarning: string | undefined
      if (action === "approve") {
        try {
          const approvedResponse = await fetch("/api/gallery/approved", {
            headers: { "x-news-admin-password": password },
            cache: "no-store",
          })
          setApprovedImages(
            await readResponse<ApprovedGalleryImage[]>(approvedResponse),
          )
        } catch (refreshError) {
          console.error("Unable to refresh approved gallery images:", refreshError)
          refreshWarning = "Refresh the page to update the approved image list."
        }
      }
      setNotice(
        [
          action === "approve" ? "Image approved and added to the gallery." : "Image rejected and deleted.",
          result.warning,
          refreshWarning,
        ]
          .filter(Boolean)
          .join(" "),
      )
    } catch (moderationError) {
      setError(
        moderationError instanceof Error
          ? moderationError.message
          : "Unable to moderate this image.",
      )
    } finally {
      setLoading(false)
    }
  }

  async function deleteApprovedImage(image: ApprovedGalleryImage) {
    if (!window.confirm("Delete this approved community image from the gallery?")) {
      return
    }

    setLoading(true)
    setError("")
    setNotice("")
    try {
      const response = await fetch("/api/gallery/approved", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          "x-news-admin-password": password,
        },
        body: JSON.stringify({ id: image.id }),
      })
      const result = await readResponse<{ warning?: string }>(response)
      setApprovedImages((current) => current.filter((item) => item.id !== image.id))
      setNotice(
        result.warning ??
          "Approved community image deleted from the gallery.",
      )
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : "Unable to delete this approved image.",
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <Link
        href="/admin/news"
        className="inline-flex items-center gap-2 text-sm text-gray-400 hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to admin
      </Link>
      <header className="mb-8 mt-6">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-400">
          Sharkcicle SMP
        </p>
        <h1 className="mt-2 text-3xl font-bold">Gallery submissions</h1>
        <p className="mt-2 text-gray-400">
          Review, update captions, approve, or reject community images.
        </p>
      </header>

      {!authenticated ? (
        <form
          onSubmit={handleLogin}
          className="max-w-lg rounded-lg border border-white/5 bg-[#2C2F33] p-6"
        >
          <label htmlFor="gallery-admin-password" className="mb-2 block text-sm font-medium">
            Admin password
          </label>
          <Input
            id="gallery-admin-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
            className="border-gray-600 bg-[#1A1C1E] text-white"
          />
          {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
          <Button type="submit" disabled={loading} className="mt-5">
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Sign in
          </Button>
        </form>
      ) : (
        <>
          <div className="mb-4 flex items-center justify-between gap-4">
            <p className="text-sm text-gray-300">
              {submissions.length} image{submissions.length === 1 ? "" : "s"} awaiting review
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={loading}
              onClick={() => void loadSubmissions(password)}
            >
              Refresh
            </Button>
          </div>
          {error && <p role="alert" className="mb-4 text-sm text-red-300">{error}</p>}
          {notice && <p role="status" className="mb-4 text-sm text-emerald-300">{notice}</p>}
          {submissions.length === 0 ? (
            <p className="rounded-lg bg-[#2C2F33] p-6 text-gray-400">
              There are no images waiting for review.
            </p>
          ) : (
            <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {submissions.map((submission) => (
                <li
                  key={submission.id}
                  className="overflow-hidden rounded-lg border border-white/5 bg-[#2C2F33]"
                >
                  <div className="relative aspect-square bg-[#1A1C1E]">
                    <Image
                      src={submission.previewUrl}
                      alt={submission.caption || "Submitted gallery image"}
                      fill
                      unoptimized
                      loading="lazy"
                      className="object-contain"
                    />
                  </div>
                  <div className="space-y-3 p-4">
                    <p className="text-xs text-gray-400">
                      Submitted {new Date(submission.submittedAt).toLocaleString()}
                    </p>
                    <div>
                      <label
                        htmlFor={`caption-${submission.id}`}
                        className="mb-1 block text-sm font-medium"
                      >
                        Caption
                      </label>
                      <Input
                        id={`caption-${submission.id}`}
                        value={captions[submission.id] ?? ""}
                        maxLength={50}
                        disabled={loading}
                        onChange={(event) =>
                          setCaptions((current) => ({
                            ...current,
                            [submission.id]: event.target.value,
                          }))
                        }
                        className="border-gray-600 bg-[#1A1C1E] text-white"
                      />
                      <p className="mt-1 text-right text-xs text-gray-500">
                        {(captions[submission.id] ?? "").length}/50
                      </p>
                    </div>
                    <div>
                      <label
                        htmlFor={`username-${submission.id}`}
                        className="mb-1 block text-sm font-medium"
                      >
                        Submitted by
                      </label>
                      <Input
                        id={`username-${submission.id}`}
                        value={usernames[submission.id] ?? ""}
                        maxLength={50}
                        disabled={loading}
                        onChange={(event) =>
                          setUsernames((current) => ({
                            ...current,
                            [submission.id]: event.target.value,
                          }))
                        }
                        className="border-gray-600 bg-[#1A1C1E] text-white"
                      />
                      <p className="mt-1 text-right text-xs text-gray-500">
                        {(usernames[submission.id] ?? "").length}/50
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        disabled={loading || !(usernames[submission.id] ?? "").trim()}
                        onClick={() => void moderate(submission, "approve")}
                        className="flex-1"
                      >
                        <Check className="mr-2 h-4 w-4" />
                        Approve
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={loading}
                        onClick={() => void moderate(submission, "reject")}
                        className="flex-1"
                      >
                        <X className="mr-2 h-4 w-4" />
                        Reject
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <section className="mt-10">
            <h2 className="mb-4 text-xl font-semibold">Approved community images</h2>
            {approvedImages.length === 0 ? (
              <p className="rounded-lg bg-[#2C2F33] p-6 text-gray-400">
                No community images have been approved yet.
              </p>
            ) : (
              <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {approvedImages.map((image) => (
                  <li
                    key={image.id}
                    className="overflow-hidden rounded-lg border border-white/5 bg-[#2C2F33]"
                  >
                    <div className="relative aspect-square bg-[#1A1C1E]">
                      <Image
                        src={`/api/gallery/images/${image.id}`}
                        alt={image.caption || "Approved community gallery image"}
                        fill
                        unoptimized
                        loading="lazy"
                        className="object-contain"
                      />
                    </div>
                    <div className="space-y-3 p-4">
                      <div className="text-sm text-gray-300">
                        {image.caption && <p>{image.caption}</p>}
                        {image.username && (
                          <p className="text-gray-400">
                            Image submitted by {image.username}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={loading}
                        onClick={() => void deleteApprovedImage(image)}
                        className="w-full text-red-300 hover:text-red-200"
                      >
                        <Trash2 className="mr-2 h-4 w-4" />
                        Delete approved image
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Button
            type="button"
            variant="outline"
            className="mt-6"
            onClick={() => {
              setAuthenticated(false)
              setPassword("")
              setSubmissions([])
              setApprovedImages([])
              setCaptions({})
              setUsernames({})
            }}
          >
            Sign out
          </Button>
        </>
      )}
    </div>
  )
}
