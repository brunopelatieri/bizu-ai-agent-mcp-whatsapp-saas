import { FileText, Image as ImageIcon, Loader2, Paperclip, X } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { labels } from "@/components/ai-chat/labels";
import { type DraftFile, setFiles, useAiChatStore } from "@/components/ai-chat/store";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api/client";
import {
  AI_ATTACHMENT_TYPES,
  AI_ATTACHMENTS_MAX,
  type AiAttachment,
  type AiChatConfig,
  type AiFilePart,
  attachmentCapability,
  isAttachmentType,
} from "@/lib/schemas/ai-chat";

export const toFilePart = ({ fileId, name, mime, pages }: AiAttachment): AiFilePart => ({
  type: "file",
  fileId,
  filename: name,
  mediaType: mime,
  ...(pages !== undefined && { pages }),
});

/** De volta à caixa de texto: o que já foi enviado não precisa subir de novo. */
export const toDraftFile = ({ fileId, filename, mediaType, pages }: AiFilePart): DraftFile => ({
  key: fileId,
  name: filename,
  mime: mediaType,
  attachment: { fileId, name: filename, mime: mediaType, size: 0, ...(pages !== undefined && { pages }) },
});

/** Os tipos que o modelo desta conversa recebe. Vazio: o botão fica desligado. */
export function acceptedTypes(
  config: AiChatConfig,
  thread: { modelId: string | null } | undefined,
): string[] {
  const chosen = config.modelChoiceEnabled && config.models.find(({ id }) => id === thread?.modelId);
  const capabilities = (chosen || config.defaultModel)?.capabilities ?? [];

  return AI_ATTACHMENT_TYPES.filter((type) => capabilities.includes(attachmentCapability(type)));
}

const preview = (file: File) =>
  new Promise<string | undefined>((resolve) => {
    // `data:` e não `blob:`: é o que a CSP das imagens libera.
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });

const update = (id: string, key: string, changes: Partial<DraftFile>) =>
  setFiles(id, (files) => files.map((item) => (item.key === key ? { ...item, ...changes } : item)));

async function upload(id: string, key: string, file: File) {
  if (file.type.startsWith("image/")) update(id, key, { preview: await preview(file) });

  const form = new FormData();
  form.set("file", file);
  try {
    const { attachment } = await apiFetch<{ attachment: AiAttachment }>(
      `/api/ai/threads/${id}/attachments`,
      { method: "POST", body: form },
    );
    update(id, key, { attachment });
  } catch (error) {
    update(id, key, { error: (error as Error).message });
  }
}

/** Do botão, do arrastar e do colar: sobe cada arquivo aceito, até o limite por mensagem. */
export function addFiles(id: string, list: Iterable<File>, accepted: string[]) {
  const files = [...list];
  const usable = files.filter((file) => isAttachmentType(file.type) && accepted.includes(file.type));
  if (usable.length < files.length) toast.error(labels.attachmentRefused);

  const room = AI_ATTACHMENTS_MAX - (useAiChatStore.getState().files[id]?.length ?? 0);
  if (usable.length > room) toast.error(labels.attachmentLimit(AI_ATTACHMENTS_MAX));

  for (const file of usable.slice(0, Math.max(0, room))) {
    const key = crypto.randomUUID();
    setFiles(id, (current) => [...current, { key, name: file.name, mime: file.type }]);
    void upload(id, key, file);
  }
}

export function AttachButton({
  id,
  accepted,
  disabled,
}: {
  id: string;
  accepted: string[];
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const reason = accepted.length === 0 ? labels.attachmentUnsupported : null;

  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={accepted.join(",")}
        onChange={(event) => {
          addFiles(id, event.target.files ?? [], accepted);
          // Sem isto, escolher o mesmo arquivo de novo não dispara o evento.
          event.target.value = "";
        }}
      />
      <Button
        type="button"
        variant="ghost"
        className="size-11 md:size-9"
        aria-label={reason ? `${labels.attach}. ${reason}` : labels.attach}
        title={reason ?? labels.attach}
        disabled={disabled || Boolean(reason)}
        onClick={() => input.current?.click()}
      >
        <Paperclip aria-hidden />
      </Button>
    </>
  );
}

const Icon = ({ mime }: { mime: string }) =>
  mime === "application/pdf" ? (
    <FileText className="size-4 shrink-0" aria-hidden />
  ) : (
    <ImageIcon className="size-4 shrink-0" aria-hidden />
  );

/** O que vai junto com a próxima mensagem, com o estado de cada envio. */
export function DraftFiles({ id, accepted }: { id: string; accepted: string[] }) {
  const files = useAiChatStore((state) => state.files[id]);
  if (!files?.length) return null;

  return (
    <ul className="flex flex-wrap gap-2" aria-label={labels.attachments}>
      {files.map((file) => {
        const problem =
          file.error ?? (accepted.includes(file.mime) ? null : labels.attachmentUnsupportedFile);

        return (
          <li
            key={file.key}
            className="flex max-w-full items-center gap-2 rounded-lg border border-border py-1 pr-1 pl-2 text-xs"
          >
            {file.preview ? (
              <img src={file.preview} alt="" className="size-8 shrink-0 rounded object-cover" />
            ) : (
              <Icon mime={file.mime} />
            )}
            <span className="min-w-0">
              <span className="block max-w-40 truncate">{file.name}</span>
              {problem ? (
                <span role="alert" className="block text-destructive">
                  {problem}
                </span>
              ) : null}
            </span>
            {!file.attachment && !file.error ? (
              <span role="status">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                <span className="sr-only">{labels.attachmentSending}</span>
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="size-8 p-0"
              aria-label={labels.attachmentRemove(file.name)}
              onClick={() => setFiles(id, (current) => current.filter((item) => item.key !== file.key))}
            >
              <X aria-hidden />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** Os anexos de uma mensagem já enviada: o nome, e o próprio arquivo para baixar. */
export function MessageFiles({ threadId, files }: { threadId: string; files: AiFilePart[] }) {
  return (
    <ul className="flex flex-wrap justify-end gap-2" aria-label={labels.attachments}>
      {files.map((file) => (
        <li key={file.fileId} className="max-w-full">
          <a
            href={`/api/ai/threads/${threadId}/attachments/${file.fileId}`}
            download={file.filename}
            className="flex min-h-9 items-center gap-2 rounded-lg border border-border px-2 text-xs hover:bg-muted"
          >
            <Icon mime={file.mediaType} />
            <span className="max-w-52 truncate">{file.filename}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
