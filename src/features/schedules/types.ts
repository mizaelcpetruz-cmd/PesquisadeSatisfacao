import type {
  OneOffCampaignPreviewResult,
  ScheduleExecutionSummary,
} from "@/server/services/relationship-processor.service";

export type { OneOffCampaignPreviewResult, ScheduleExecutionSummary };

export interface ScheduleItem {
  id: string;
  name: string;
  period: string;
  template_id: string;
  run_time: string;
  enabled: boolean;
  last_run_at: string | null;
  last_run_status?: string | null;
  last_execution_summary?: ScheduleExecutionSummary | null;
  max_dispatches_per_run?: number | null;
  audience_card_codes?: string[];
  created_at: string;
  message_templates?: {
    id: string;
    name: string;
  } | null;
}
