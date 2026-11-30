export interface AppSettingsData {
  thank_you_promoter: string | null;
  thank_you_detractor: string | null;
  retry_interval_hours: number;
  max_retry_attempts: number;
  blocked_subgroups: string[];
  custom_subgroups?: Array<{
    Code: string;
    Name: string;
    Group?: string;
    groupCode: string;
    groupName: string;
    subgroup: string;
  }>;
  email_template_subject: string;
  email_template_body: string;
  current_environment: "test" | "production";
  winback_enabled: boolean;
  inactivity_days_threshold: number;
  winback_cooldown_days: number;
  winback_min_historical_orders: number;
  company_anniversary_field: string;
  auto_dispatch_paused: boolean;
  max_dispatches_per_run: number;
  retry_window_birthday_same_day: boolean;
  retry_window_winback_hours: number;
  retry_window_campaigns_hours: number;
  pending_stale_minutes: number;
}

export interface SystemLogEntry {
  id: string;
  created_at: string;
  level: string;
  category: string;
  message: string;
  details: string | null;
  user_id: string | null;
  user_email: string | null;
}
