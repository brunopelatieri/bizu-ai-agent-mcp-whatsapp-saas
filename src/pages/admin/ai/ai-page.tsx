import { useSearchParams } from "react-router";
import { useIsPlatformOwner } from "@/components/admin/admin-api";
import { PageTitle } from "@/components/admin/query-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ModelsTab } from "@/pages/admin/ai/models-tab";
import { ProvidersTab } from "@/pages/admin/ai/providers-tab";
import { UsageTab } from "@/pages/admin/ai/usage-tab";

/** `/admin/ia`. O suporte vê só uso e custo; a API recusa o resto por conta própria. */
export function AdminAiPage() {
  const isOwner = useIsPlatformOwner();
  const [params, setParams] = useSearchParams();
  const wanted = params.get("tab");
  const tab = wanted === "modelos" || wanted === "uso" ? wanted : "provedores";

  return (
    <div className="max-w-6xl space-y-6">
      <PageTitle
        title="IA"
        description="Provedores, catálogo de modelos e custo do assistente de IA."
      />

      {isOwner ? (
        <Tabs
          value={tab}
          onValueChange={(next) => setParams({ tab: String(next) }, { replace: true })}
        >
          <TabsList>
            <TabsTrigger value="provedores">Provedores</TabsTrigger>
            <TabsTrigger value="modelos">Modelos</TabsTrigger>
            <TabsTrigger value="uso">Uso e custo</TabsTrigger>
          </TabsList>
          <TabsContent value="provedores" className="pt-4">
            <ProvidersTab />
          </TabsContent>
          <TabsContent value="modelos" className="pt-4">
            <ModelsTab />
          </TabsContent>
          <TabsContent value="uso" className="pt-4">
            <UsageTab />
          </TabsContent>
        </Tabs>
      ) : (
        <UsageTab />
      )}
    </div>
  );
}
