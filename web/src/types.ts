export interface AuthStatusResponse {
  setup_completed: boolean;
  password_required: boolean;
  authenticated: boolean;
  wa_device_name: string;
  api_keys_count: number;
}

export interface SettingsPublic {
  gowa_default_device_id: string;
  has_api_key: boolean;
  has_admin_password: boolean;
  setup_completed: boolean;
  wa_device_name: string;
  webhook_timeout_sec: number;
  default_country_code: string;
  queue_paused: boolean;
  delay_min_ms: number;
  delay_max_ms: number;
  batch_size: number;
  batch_cooldown_min_sec: number;
  batch_cooldown_max_sec: number;
  daily_limit_per_device: number;
  active_hours_enabled: boolean;
  active_hour_start: string;
  active_hour_end: string;
  timezone: string;
  high_priority_bypass_hours: boolean;
  simulate_typing: boolean;
  check_number_before_send: boolean;
  max_retries: number;
  auto_pause_error_threshold: number;
  updated_at: string;
}

export interface UpdateSettingsPayload {
  gowa_default_device_id?: string;
  wa_device_name?: string;
  webhook_timeout_sec?: number;
  default_country_code?: string;
  queue_paused?: boolean;
  delay_min_ms?: number;
  delay_max_ms?: number;
  batch_size?: number;
  batch_cooldown_min_sec?: number;
  batch_cooldown_max_sec?: number;
  daily_limit_per_device?: number;
  active_hours_enabled?: boolean;
  active_hour_start?: string;
  active_hour_end?: string;
  timezone?: string;
  high_priority_bypass_hours?: boolean;
  simulate_typing?: boolean;
  check_number_before_send?: boolean;
  max_retries?: number;
  auto_pause_error_threshold?: number;
}

export interface CompleteSetupPayload {
  admin_password: string;
  wa_device_name?: string;
  default_country_code?: string;
  timezone?: string;
  initial_api_key_name?: string;
  gowa_default_device_id?: string;
  webhook_timeout_sec?: number;
  delay_min_ms?: number;
  delay_max_ms?: number;
  batch_size?: number;
  batch_cooldown_min_sec?: number;
  batch_cooldown_max_sec?: number;
  daily_limit_per_device?: number;
  active_hours_enabled?: boolean;
  active_hour_start?: string;
  active_hour_end?: string;
  simulate_typing?: boolean;
  check_number_before_send?: boolean;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  key_prefix: string;
  role: 'master' | 'scoped' | string;
  allowed_device_ids: string[];
  enabled: boolean;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatedApiKeyResponse {
  key: ApiKeyItem;
  raw_key: string;
}

export interface CompleteSetupResponse extends SettingsPublic {
  initial_api_key: CreatedApiKeyResponse | null;
}

export interface CreateApiKeyPayload {
  name: string;
  role: 'master' | 'scoped';
  allowed_device_ids: string[];
}

export interface UpdateApiKeyPayload {
  name?: string;
  role?: 'master' | 'scoped';
  allowed_device_ids?: string[];
  enabled?: boolean;
}

export interface Device {
  id: string;
  label: string;
  phone_number: string;
  jid: string;
  omit_device_header: boolean;
  enabled: boolean;
  gowa_state: string;
  daily_limit_override: number | null;
  sent_today: number;
  sent_today_date: string;
  batch_sent_count: number;
  consecutive_errors: number;
  last_sent_at: string | null;
  cooldown_until: string | null;
  cooldown_reason: string;
  timelock_until: string | null;
  last_error: string | null;
  webhook_enabled: boolean;
  webhook_url: string;
  webhook_include_from_me: boolean;
  webhook_include_groups: boolean;
  webhook_last_status: string | null;
  webhook_last_at: string | null;
  has_device_api_key: boolean;
  device_api_key_hint: string | null;
  has_webhook_api_key: boolean;
  webhook_api_key_hint: string | null;
  has_webhook_secret: boolean;
  webhook_secret_hint: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateDevicePayload {
  id?: string;
  label?: string;
  phone_number?: string;
  auto_connect?: boolean;
  device_api_key?: string;
  webhook_enabled?: boolean;
  webhook_url?: string;
  webhook_api_key?: string;
  webhook_secret?: string;
}

export interface UpdateDevicePayload {
  label?: string;
  enabled?: boolean;
  daily_limit_override?: number | null;
  clear_cooldown?: boolean;
  clear_timelock?: boolean;
  reset_errors?: boolean;
  device_api_key?: string;
  clear_device_api_key?: boolean;
  webhook_enabled?: boolean;
  webhook_url?: string;
  webhook_api_key?: string;
  clear_webhook_api_key?: boolean;
  webhook_secret?: string;
  clear_webhook_secret?: boolean;
  webhook_include_from_me?: boolean;
  webhook_include_groups?: boolean;
}

export interface PairCodePayload {
  phone_number: string;
  custom_code?: string;
}

export interface PairingSnapshot {
  device_id: string;
  status:
    | 'idle'
    | 'connecting'
    | 'qr_ready'
    | 'pair_code_ready'
    | 'connected'
    | 'expired'
    | 'logged_out'
    | 'error'
    | string;
  qr_code: string | null;
  qr_svg: string | null;
  pair_code: string | null;
  expires_at: string | null;
  error: string | null;
  updated_at: string;
}

export interface Campaign {
  id: string;
  name: string;
  media_type: 'text' | 'image' | 'file';
  priority: number;
  requested_device_id: string | null;
  auto_failover: boolean;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
  total_count: number;
  sent_count: number;
  failed_count: number;
  cancelled_count: number;
  scheduled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: number;
  uuid: string;
  campaign_id: string | null;
  idempotency_key: string | null;
  recipient: string;
  raw_recipient: string;
  message_type: 'text' | 'image' | 'file';
  priority: number;
  bypass_active_hours: boolean;
  requested_device_id: string | null;
  auto_failover: boolean;
  device_id_used: string | null;
  status: 'queued' | 'processing' | 'sent' | 'failed' | 'cancelled' | 'skipped';
  attempts: number;
  max_attempts: number;
  scheduled_at: string | null;
  next_retry_at: string | null;
  gowa_message_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

export interface ScheduledMessage {
  id: number;
  uuid: string;
  recipient: string;
  raw_recipient: string;
  message_type: 'text' | 'image' | 'file';
  message: string;
  variables: Record<string, string>;
  media_url: string;
  priority: number;
  bypass_active_hours: boolean;
  requested_device_id: string | null;
  auto_failover: boolean;
  scheduled_at: string;
  created_at: string;
  updated_at: string;
}

export interface CreateScheduledMessagePayload {
  phone: string;
  message: string;
  message_type: 'text' | 'image' | 'file';
  media_url?: string;
  variables?: Record<string, string>;
  priority?: number;
  bypass_active_hours?: boolean;
  device_id?: string;
  auto_failover?: boolean;
  scheduled_at: string;
}

export interface UpdateScheduledMessagePayload {
  phone?: string;
  message?: string;
  message_type?: 'text' | 'image' | 'file';
  media_url?: string;
  variables?: Record<string, string>;
  priority?: number;
  bypass_active_hours?: boolean;
  device_id?: string;
  clear_device_id?: boolean;
  auto_failover?: boolean;
  scheduled_at?: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export type PaginatedMessages = PaginatedResponse<Message>;

export interface WorkerSnapshot {
  state: string;
  detail: string;
  next_action_at: string | null;
  within_active_hours: boolean;
  queue_paused: boolean;
}

export interface QueueCounts {
  queued: number;
  processing: number;
  sent: number;
  failed: number;
  cancelled: number;
  skipped: number;
  sent_today: number;
}

export interface DailyStatPoint {
  date: string;
  label: string;
  sent: number;
  failed: number;
}

export interface DashboardStats {
  counts: QueueCounts;
  worker: WorkerSnapshot;
  devices_total: number;
  devices_ready: number;
  active_campaigns: number;
  webhook_forwarded_today: number;
  webhook_failed_today: number;
  daily_chart: DailyStatPoint[];
  server_time: string;
}

export interface ActivityLog {
  id: number;
  level: 'info' | 'warn' | 'error' | 'success';
  category: string;
  device_id: string | null;
  message: string;
  details_json: string | null;
  created_at: string;
}

export interface RecipientInput {
  phone: string;
  variables: Record<string, string>;
}

export interface BulkEnqueueResponse {
  campaign: Campaign;
  enqueued: number;
  rejected: Array<{ phone: string; reason: string }>;
}

export type LiveEvent =
  | { type: 'worker_state'; worker: WorkerSnapshot }
  | { type: 'message_updated'; message_id: number; status: string }
  | { type: 'queue_changed' }
  | { type: 'scheduled_changed' }
  | { type: 'devices_changed' }
  | { type: 'pairing_updated'; pairing: PairingSnapshot }
  | { type: 'activity_logged'; log: ActivityLog };

export interface ToastItem {
  id: string;
  tone: 'info' | 'success' | 'warn' | 'error';
  title: string;
  message?: string;
}

export interface UpdateStatus {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_url: string;
  update_command: string;
  checked_at: string;
  check_error: string | null;
}
