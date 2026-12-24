import type {
  ActivityLog,
  ApiKeyItem,
  AuthStatusResponse,
  BulkEnqueueResponse,
  Campaign,
  CompleteSetupPayload,
  CompleteSetupResponse,
  CreateApiKeyPayload,
  CreateDevicePayload,
  CreateScheduledMessagePayload,
  CreatedApiKeyResponse,
  DashboardStats,
  Device,
  LiveEvent,
  Message,
  PaginatedMessages,
  PaginatedResponse,
  PairCodePayload,
  PairingSnapshot,
  RecipientInput,
  ScheduledMessage,
  SettingsPublic,
  UpdateApiKeyPayload,
  UpdateDevicePayload,
  UpdateScheduledMessagePayload,
  UpdateSettingsPayload,
  UpdateStatus,
} from './types';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  if (resp.status === 204) {
    return undefined as T;
  }

  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const code = data?.error?.code ?? 'HTTP_ERROR';
    const message = data?.error?.message ?? `Request failed (${resp.status})`;
    throw new ApiError(resp.status, code, message);
  }
  return data as T;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === 'all') continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export const api = {
  authStatus: () => request<AuthStatusResponse>('/auth/status'),

  login: (password: string) =>
    request<{ ok: boolean }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  changePassword: (payload: { current_password?: string; new_password: string }) =>
    request<{ ok: boolean }>('/auth/password', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getSetup: () =>
    request<{ setup_completed: boolean; defaults: SettingsPublic }>('/setup'),

  checkUpdate: (force = false) =>
    request<UpdateStatus>(`/system/update${force ? '?force=true' : ''}`),

  completeSetup: (payload: CompleteSetupPayload) =>
    request<CompleteSetupResponse>('/setup/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listApiKeys: () => request<ApiKeyItem[]>('/keys'),

  listApiKeysPage: (params: {
    role?: string;
    enabled?: 'all' | 'true' | 'false';
    search?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) =>
    request<PaginatedResponse<ApiKeyItem>>(
      `/keys${buildQuery({
        ...params,
        enabled: params.enabled && params.enabled !== 'all' ? params.enabled : undefined,
        paginated: true,
      })}`,
    ),

  createApiKey: (payload: CreateApiKeyPayload) =>
    request<CreatedApiKeyResponse>('/keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateApiKey: (id: string, payload: UpdateApiKeyPayload) =>
    request<ApiKeyItem>(`/keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteApiKey: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getStats: () => request<DashboardStats>('/stats'),

  getSettings: () => request<SettingsPublic>('/settings'),

  updateSettings: (payload: UpdateSettingsPayload) =>
    request<SettingsPublic>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listDevices: () => request<Device[]>('/devices'),

  createDevice: (payload: CreateDevicePayload) =>
    request<Device>('/devices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncDevices: () => request<Device[]>('/devices/sync', { method: 'POST' }),

  connectDevice: (id: string) =>
    request<PairingSnapshot>(`/devices/${encodeURIComponent(id)}/connect`, { method: 'POST' }),

  disconnectDevice: (id: string) =>
    request<{ disconnected: boolean; id: string }>(
      `/devices/${encodeURIComponent(id)}/disconnect`,
      { method: 'POST' },
    ),

  logoutDevice: (id: string) =>
    request<{ logged_out: boolean; id: string }>(
      `/devices/${encodeURIComponent(id)}/logout`,
      { method: 'POST' },
    ),

  deleteDevice: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  pairCodeDevice: (id: string, payload: PairCodePayload) =>
    request<{ device_id: string; pairing_code: string; pairing: PairingSnapshot | null }>(
      `/devices/${encodeURIComponent(id)}/pair-code`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getDevicePairing: (id: string) =>
    request<PairingSnapshot>(`/devices/${encodeURIComponent(id)}/pairing`),

  updateDevice: (id: string, payload: UpdateDevicePayload) =>
    request<Device>(`/devices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  testDeviceWebhook: (id: string) =>
    request<{ ok: boolean; http_status: number | null; detail: string }>(
      `/devices/${encodeURIComponent(id)}/test-webhook`,
      { method: 'POST' },
    ),

  listMessages: (params: {
    status?: string;
    campaign_id?: string;
    device_id?: string;
    priority?: string | number;
    search?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) => request<PaginatedMessages>(`/messages${buildQuery(params)}`),

  enqueueMessage: (payload: {
    phone: string;
    message: string;
    message_type: 'text' | 'image' | 'file';
    media_url?: string;
    variables?: Record<string, string>;
    priority?: number;
    bypass_active_hours?: boolean;
    device_id?: string;
    auto_failover?: boolean;
    scheduled_at?: string;
    idempotency_key?: string;
  }) =>
    request<Message>('/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  bulkEnqueue: (payload: {
    campaign_name: string;
    template_text: string;
    message_type: 'text' | 'image' | 'file';
    media_url?: string;
    priority: number;
    device_id?: string;
    auto_failover?: boolean;
    scheduled_at?: string;
    recipients: RecipientInput[];
  }) =>
    request<BulkEnqueueResponse>('/messages/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  retryMessage: (id: number) =>
    request<Message>(`/messages/${id}/retry`, { method: 'POST' }),

  cancelMessage: (id: number) =>
    request<Message>(`/messages/${id}/cancel`, { method: 'POST' }),

  deleteMessage: (id: number) =>
    request<void>(`/messages/${id}`, { method: 'DELETE' }),

  listScheduledMessages: (params: {
    device_id?: string;
    priority?: string | number;
    search?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) => request<PaginatedResponse<ScheduledMessage>>(`/scheduled-messages${buildQuery(params)}`),

  getScheduledMessage: (id: number) =>
    request<ScheduledMessage>(`/scheduled-messages/${id}`),

  createScheduledMessage: (payload: CreateScheduledMessagePayload) =>
    request<ScheduledMessage>('/scheduled-messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateScheduledMessage: (id: number, payload: UpdateScheduledMessagePayload) =>
    request<ScheduledMessage>(`/scheduled-messages/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteScheduledMessage: (id: number) =>
    request<void>(`/scheduled-messages/${id}`, { method: 'DELETE' }),

  pauseQueue: () => request<{ queue_paused: boolean }>('/queue/pause', { method: 'POST' }),
  resumeQueue: () => request<{ queue_paused: boolean }>('/queue/resume', { method: 'POST' }),
  retryFailed: () => request<{ requeued: number }>('/queue/retry-failed', { method: 'POST' }),
  clearFinished: () => request<{ deleted: number }>('/queue/finished', { method: 'DELETE' }),

  listCampaigns: () => request<Campaign[]>('/campaigns'),

  listCampaignsPage: (params: {
    status?: string;
    search?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) =>
    request<PaginatedResponse<Campaign>>(
      `/campaigns${buildQuery({ ...params, paginated: true })}`,
    ),

  pauseCampaign: (id: string) =>
    request<Campaign>(`/campaigns/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeCampaign: (id: string) =>
    request<Campaign>(`/campaigns/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  cancelCampaign: (id: string) =>
    request<Campaign>(`/campaigns/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteCampaign: (id: string) =>
    request<void>(`/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listLogs: () => request<ActivityLog[]>('/logs'),

  listLogsPage: (params: {
    level?: string;
    category?: string;
    device_id?: string;
    search?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) =>
    request<PaginatedResponse<ActivityLog>>(
      `/logs${buildQuery({ ...params, paginated: true })}`,
    ),
};

export function subscribeEvents(onEvent: (ev: LiveEvent) => void): () => void {
  const es = new EventSource('/api/events');

  es.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as LiveEvent;
      onEvent(parsed);
    } catch {
      // ignore heartbeat/invalid event
    }
  };

  return () => {
    es.close();
  };
}
