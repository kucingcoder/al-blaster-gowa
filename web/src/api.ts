import type {
  ActivityLog,
  BulkEnqueueResponse,
  Campaign,
  DashboardStats,
  Device,
  GowaHealthResult,
  LiveEvent,
  Message,
  PaginatedMessages,
  RecipientInput,
  SettingsPublic,
  UpdateSettingsPayload,
} from './types';

const API_KEY_STORAGE = 'al_blaster_api_key';

export function getStoredApiKey(): string {
  try {
    return localStorage.getItem(API_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function setStoredApiKey(key: string): void {
  try {
    if (key.trim()) {
      localStorage.setItem(API_KEY_STORAGE, key.trim());
    } else {
      localStorage.removeItem(API_KEY_STORAGE);
    }
  } catch {
    // ignore storage errors
  }
}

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
  const apiKey = getStoredApiKey();
  if (apiKey) {
    headers.set('X-API-Key', apiKey);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(`/api${path}`, { ...init, headers });
  if (resp.status === 204) {
    return undefined as T;
  }

  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const code = data?.error?.code ?? 'HTTP_ERROR';
    const message = data?.error?.message ?? `Request gagal (${resp.status})`;
    throw new ApiError(resp.status, code, message);
  }
  return data as T;
}

export const api = {
  authStatus: () =>
    request<{ auth_required: boolean; authorized: boolean }>('/auth/status'),

  getStats: () => request<DashboardStats>('/stats'),

  getSettings: () => request<SettingsPublic>('/settings'),

  updateSettings: (payload: UpdateSettingsPayload) =>
    request<SettingsPublic>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testGowa: () => request<GowaHealthResult>('/settings/test-gowa', { method: 'POST' }),

  listDevices: () => request<Device[]>('/devices'),

  syncDevices: () => request<Device[]>('/devices/sync', { method: 'POST' }),

  updateDevice: (
    id: string,
    payload: {
      label?: string;
      enabled?: boolean;
      daily_limit_override?: number | null;
      clear_cooldown?: boolean;
      clear_timelock?: boolean;
      reset_errors?: boolean;
    },
  ) =>
    request<Device>(`/devices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  listMessages: (params: {
    status?: string;
    campaign_id?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.status && params.status !== 'all') sp.set('status', params.status);
    if (params.campaign_id) sp.set('campaign_id', params.campaign_id);
    if (params.search) sp.set('search', params.search);
    if (params.limit != null) sp.set('limit', String(params.limit));
    if (params.offset != null) sp.set('offset', String(params.offset));
    const qs = sp.toString();
    return request<PaginatedMessages>(`/messages${qs ? `?${qs}` : ''}`);
  },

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

  pauseQueue: () => request<{ queue_paused: boolean }>('/queue/pause', { method: 'POST' }),
  resumeQueue: () => request<{ queue_paused: boolean }>('/queue/resume', { method: 'POST' }),
  retryFailed: () => request<{ requeued: number }>('/queue/retry-failed', { method: 'POST' }),
  clearFinished: () => request<{ deleted: number }>('/queue/finished', { method: 'DELETE' }),

  listCampaigns: () => request<Campaign[]>('/campaigns'),
  pauseCampaign: (id: string) =>
    request<Campaign>(`/campaigns/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeCampaign: (id: string) =>
    request<Campaign>(`/campaigns/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  cancelCampaign: (id: string) =>
    request<Campaign>(`/campaigns/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteCampaign: (id: string) =>
    request<void>(`/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listLogs: () => request<ActivityLog[]>('/logs'),
};

export function subscribeEvents(
  onEvent: (ev: LiveEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
): () => void {
  const key = getStoredApiKey();
  const url = key ? `/api/events?api_key=${encodeURIComponent(key)}` : '/api/events';
  const es = new EventSource(url);

  es.onopen = () => onConnectionChange?.(true);
  es.onerror = () => onConnectionChange?.(false);
  es.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as LiveEvent;
      onEvent(parsed);
    } catch {
      // ignore malformed keepalive
    }
  };

  return () => {
    es.close();
    onConnectionChange?.(false);
  };
}
