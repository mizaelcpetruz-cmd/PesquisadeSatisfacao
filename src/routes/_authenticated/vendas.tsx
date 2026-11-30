import { createFileRoute } from "@tanstack/react-router";
import { SalesView } from "@/features/sales";

export const Route = createFileRoute("/_authenticated/vendas")({
  head: () => ({ meta: [{ title: "Envio manual — Petruz Conecta" }] }),
  component: SalesView,
});
