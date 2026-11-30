import { createFileRoute } from "@tanstack/react-router";
import { RelationshipView } from "@/features/relationship/RelationshipView";

export const Route = createFileRoute("/_authenticated/relacionamento")({
  head: () => ({ meta: [{ title: "Relacionamento — Petruz Conecta" }] }),
  component: RelationshipView,
});
