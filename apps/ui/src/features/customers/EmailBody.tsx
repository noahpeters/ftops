import type { CustomerFile } from "./api";

// Email text is untrusted. Never interpret sender markup or load remote URLs.
export function EmailBody({
  text,
  files,
  preview,
}: {
  text: string;
  files: CustomerFile[];
  preview: (id: string) => string;
}) {
  return (
    <>
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text}</p>
      {files
        .filter(
          (file) =>
            file.content_id &&
            !file.deprecated_at &&
            /^image\/(png|gif|jpeg|webp|avif)$/i.test(file.content_type)
        )
        .map((file) => (
          <img
            key={file.id}
            alt={file.original_filename}
            loading="lazy"
            src={preview(file.id)}
            style={{ maxWidth: "100%", height: "auto" }}
          />
        ))}
    </>
  );
}
