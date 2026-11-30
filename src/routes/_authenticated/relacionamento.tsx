import { createFileRoute } from "@tanstack/react-router";
import { DashboardView } from "@/features/dashboard/components/DashboardView";

export const Route = createFileRoute("/_authenticated/relacionamento")({
  head: () => ({ meta: [{ title: "Painel Geral — Petruz Conecta" }] }),
  component: DashboardView,
});
