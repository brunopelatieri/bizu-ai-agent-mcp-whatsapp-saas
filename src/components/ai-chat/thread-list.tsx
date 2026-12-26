import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import { useChatArea } from "@/components/ai-chat/area";
import { labels } from "@/components/ai-chat/labels";
import { aiKeys, configQuery, threadsQuery } from "@/components/ai-chat/queries";
import { forgetThread } from "@/components/ai-chat/store";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api/client";
import { AI_THREAD_TITLE_MAX, type AiThreadItem, type UpdateAiThread } from "@/lib/schemas/ai-chat";
import { cn } from "@/lib/utils";

const titleOf = (thread: AiThreadItem) => thread.title || labels.untitled;

function RenameDialog({
  thread,
  onSave,
  onCancel,
}: {
  thread: AiThreadItem;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(thread.title);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (title.trim()) onSave(title.trim());
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{labels.renameTitle}</DialogTitle>
          </DialogHeader>
          <Input
            aria-label={labels.titleField}
            maxLength={AI_THREAD_TITLE_MAX}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              {labels.cancel}
            </Button>
            <Button type="submit" disabled={!title.trim()}>
              {labels.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Conversas da pessoa: busca, arquivadas e ações. */
export function ThreadList({
  selectedId,
  onSelect,
  onNew,
  onDeleted,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDeleted: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const area = useChatArea();
  const readOnly = useQuery(configQuery(area)).data?.readOnly ?? false;
  // No portal só se apaga: não há `PATCH`, e por isso nem conversa arquivada.
  const editable = area.kind !== "portal";
  const [status, setStatus] = useState<"active" | "archived">("active");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<AiThreadItem | null>(null);
  const [deleting, setDeleting] = useState<AiThreadItem | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useInfiniteQuery(threadsQuery(area, status, q));
  const threads = query.data?.pages.flatMap((page) => page.threads) ?? [];

  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: UpdateAiThread }) =>
      apiFetch(`${area.api}/threads/${id}`, { method: "PATCH", body: JSON.stringify(changes) }),
    onSuccess: (_data, { id }) => {
      setRenaming(null);
      void queryClient.invalidateQueries({ queryKey: aiKeys.threads(area.key) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.thread(area.key, id) });
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`${area.api}/threads/${id}`, { method: "DELETE" }),
    onSuccess: (_data, id) => {
      setDeleting(null);
      forgetThread(id);
      onDeleted(id);
      queryClient.removeQueries({ queryKey: aiKeys.thread(area.key, id) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.threads(area.key) });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <Button variant="outline" onClick={onNew} className="min-h-11 md:min-h-8">
        <Plus aria-hidden />
        {labels.newThread}
      </Button>
      <Input
        type="search"
        aria-label={labels.search}
        placeholder={labels.search}
        maxLength={100}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {editable ? (
        <div className="flex gap-1">
          {(["active", "archived"] as const).map((value) => (
            <Button
              key={value}
              variant={status === value ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
            >
              {labels[value]}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <QueryState {...query}>
          {threads.length === 0 ? <p className="p-2 text-muted-foreground">{labels.noThreads}</p> : null}
          <ul className="space-y-1">
            {threads.map((thread) => (
              <li
                key={thread.id}
                className={cn("flex items-center rounded-lg", thread.id === selectedId ? "bg-muted" : "hover:bg-muted/60")}
              >
                <button
                  type="button"
                  aria-current={thread.id === selectedId || undefined}
                  onClick={() => onSelect(thread.id)}
                  className="min-h-11 min-w-0 flex-1 px-2 py-1 text-left"
                >
                  <span className="block truncate text-foreground">{titleOf(thread)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {thread.activeTurn ? labels.responding : new Date(thread.lastMessageAt).toLocaleDateString("pt-BR")}
                  </span>
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button variant="ghost" className="size-11 md:size-8" aria-label={labels.actions(titleOf(thread))}>
                        <MoreHorizontal aria-hidden />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    {readOnly || !editable ? null : (
                      <>
                        <DropdownMenuItem onClick={() => setRenaming(thread)}>{labels.rename}</DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            update.mutate({
                              id: thread.id,
                              changes: { status: thread.status === "active" ? "archived" : "active" },
                            })
                          }
                        >
                          {thread.status === "active" ? labels.archive : labels.unarchive}
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuItem variant="destructive" onClick={() => setDeleting(thread)}>
                      {labels.delete}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
          {query.hasNextPage ? (
            <Button variant="ghost" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              {labels.loadMore}
            </Button>
          ) : null}
        </QueryState>
      </div>

      {renaming ? (
        <RenameDialog
          thread={renaming}
          onCancel={() => setRenaming(null)}
          onSave={(title) => update.mutate({ id: renaming.id, changes: { title } })}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title={labels.deleteTitle}
        description={deleting ? labels.deleteBody(titleOf(deleting)) : null}
        confirmLabel={labels.delete}
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
