import { useApprovalCount } from "@/components/assistants/assistants-api";
import { cn } from "@/lib/utils";

/** Quantos pedidos de exclusão esperam a pessoa. Some quando não há nenhum. */
export function ApprovalsBadge({ collapsed = false }: { collapsed?: boolean }) {
  const pending = useApprovalCount().data?.pending ?? 0;
  if (pending === 0) return null;

  return (
    <>
      <span
        aria-hidden
        className={cn(
          "rounded-full bg-primary",
          collapsed
            ? "absolute -top-1 -right-1 size-2"
            : "ml-auto min-w-5 px-1.5 text-center text-xs leading-5 text-primary-foreground",
        )}
      >
        {collapsed ? null : pending}
      </span>
      <span className="sr-only">
        , {pending === 1 ? "1 exclusão espera" : `${pending} exclusões esperam`} a sua aprovação
      </span>
    </>
  );
}
