import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";

interface TimelineChartProps {
  data: Array<{
    date: string;
    Enviadas: number;
    Respondidas: number;
    ComprasNovas?: number;
  }>;
  showRecurrence?: boolean;
}

export function TimelineChart({ data, showRecurrence = false }: TimelineChartProps) {
  return (
    <Card className="shadow-sm border-border/60">
      <CardHeader className="pb-2">
        <CardTitle className="text-base font-semibold">
          {showRecurrence
            ? "Volume Diário de Envios, Respostas e Compras Novas (Últimos 15 Dias)"
            : "Volume Diário de Envios e Respostas (Últimos 15 Dias)"}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-[300px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="colorEnviadas" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#70275D" stopOpacity={0.38} />
                  <stop offset="95%" stopColor="#70275D" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="colorRespondidas" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#79A630" stopOpacity={0.38} />
                  <stop offset="95%" stopColor="#79A630" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="colorComprasNovas" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#B51C78" stopOpacity={0.38} />
                  <stop offset="95%" stopColor="#B51C78" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
              <XAxis dataKey="date" stroke="#888888" fontSize={12} tickLine={false} />
              <YAxis stroke="#888888" fontSize={12} tickLine={false} allowDecimals={false} />
              <Tooltip
                contentStyle={{
                  backgroundColor: "var(--card)",
                  color: "var(--card-foreground)",
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                }}
              />
              <Legend verticalAlign="top" height={36} iconType="circle" />
              <Area
                type="monotone"
                dataKey="Enviadas"
                stroke="#70275D"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#colorEnviadas)"
              />
              <Area
                type="monotone"
                dataKey="Respondidas"
                stroke="#79A630"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#colorRespondidas)"
              />
              {showRecurrence && (
                <Area
                  type="monotone"
                  dataKey="ComprasNovas"
                  name="Compras Novas (Recorrência)"
                  stroke="#B51C78"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#colorComprasNovas)"
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </CardContent>
    </Card>
  );
}
