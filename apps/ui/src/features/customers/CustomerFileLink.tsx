import { buildUrl } from "@/lib/api";
import { color, metrics } from "@from-trees/ui/tokens.stylex";
import stylex from "~/lib/stylex";
import type { CustomerFile } from "./api";

export type PreviewFile = Pick<
  CustomerFile,
  "id" | "original_filename" | "content_type" | "size_bytes"
>;
const styles = stylex.create({
  attachmentLink: {
    display: "grid",
    gap: "6px",
    justifyItems: "start",
    color: color.ink,
    textDecoration: "none",
    minWidth: 0,
  },
  attachmentPreview: {
    display: "block",
    overflow: "hidden",
    border: `1px solid ${color.border}`,
    borderRadius: metrics.radius,
    backgroundColor: color.subtle,
  },
  imagePreview: {
    width: "100%",
    height: "auto",
    maxHeight: "120px",
    objectFit: "contain",
    objectPosition: "left center",
  },
  imagePreviewCompact: { maxHeight: "82px" },
  pdfPreviewContainer: {
    position: "relative",
    width: "min(100%, 204px)",
    aspectRatio: "8.5 / 11",
  },
  pdfPreviewContainerCompact: { width: "min(100%, 64px)" },
  pdfPreview: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    border: 0,
    pointerEvents: "none",
  },
  attachmentName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textDecoration: "underline",
  },
});
export function CustomerFileLink({
  file,
  compact = false,
  base = "/customer-files",
  thumbnailId,
}: {
  file: PreviewFile;
  compact?: boolean;
  base?: string;
  thumbnailId?: string;
}) {
  const inlinePreviewUrl = buildUrl(`${base}/${file.id}/preview`);
  const previewKind = customerFilePreviewKind(file, base === "/customer-files");
  const openUrl = previewKind ? inlinePreviewUrl : buildUrl(`${base}/${file.id}/blob`);
  const previewUrl =
    previewKind === "pdf" ? `${inlinePreviewUrl}#page=1&view=Fit&toolbar=0` : inlinePreviewUrl;
  return (
    <a
      className={stylex(styles.attachmentLink)}
      href={openUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open ${file.original_filename} in a new tab`}
    >
      {previewKind === "image" && (
        <img
          className={stylex(
            styles.attachmentPreview,
            styles.imagePreview,
            compact && styles.imagePreviewCompact
          )}
          src={thumbnailId ? buildUrl(`${base}/${thumbnailId}/preview`) : previewUrl}
          alt={`Preview of ${file.original_filename}`}
          loading="lazy"
        />
      )}
      {previewKind === "pdf" && (
        <span
          className={stylex(
            styles.attachmentPreview,
            styles.pdfPreviewContainer,
            compact && styles.pdfPreviewContainerCompact
          )}
        >
          <iframe
            className={stylex(styles.pdfPreview)}
            src={previewUrl}
            title={`Preview of ${file.original_filename}`}
            loading="lazy"
            tabIndex={-1}
          />
        </span>
      )}
      <b className={stylex(styles.attachmentName)}>{file.original_filename}</b>
    </a>
  );
}
function customerFilePreviewKind(file: PreviewFile, legacy: boolean): "image" | "pdf" | null {
  const contentType = file.content_type.toLowerCase();
  const filename = file.original_filename.toLowerCase();
  if (
    ["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"].includes(contentType) ||
    (legacy && /\.(avif|gif|jpe?g|png|webp)$/.test(filename))
  ) {
    return "image";
  }
  if (contentType === "application/pdf" || (legacy && filename.endsWith(".pdf"))) return "pdf";
  return null;
}
