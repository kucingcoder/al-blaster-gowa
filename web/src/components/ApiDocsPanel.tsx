import { useState } from 'react';
import type { Device, SettingsPublic } from '../types';

interface ApiDocsPanelProps {
  devices: Device[];
  settings: SettingsPublic | null;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

type DocsSection = 'auth' | 'send' | 'scheduled' | 'bulk' | 'devices' | 'webhooks' | 'events';
type LangTab = 'curl' | 'js' | 'php' | 'json';

export function ApiDocsPanel({ devices, settings, notify }: ApiDocsPanelProps) {
  const [section, setSection] = useState<DocsSection>('auth');
  const [lang, setLang] = useState<LangTab>('curl');
  const [sampleKey, setSampleKey] = useState('');
  const [sampleDevice, setSampleDevice] = useState(
    devices[0]?.id || settings?.gowa_default_device_id || 'wa-primary',
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:16969';
  const effectiveKey = sampleKey.trim() || '<API_KEY>';

  const copyText = async (text: string, label = 'Snippet') => {
    try {
      await navigator.clipboard?.writeText(text);
      notify('success', `${label} copied to clipboard`);
    } catch {
      notify('info', 'Copy snippet manually from editor');
    }
  };

  const authHeaderCurl = effectiveKey ? `  -H "X-API-Key: ${effectiveKey}" \\\n` : '';
  const authHeaderJs = effectiveKey ? `\n    'X-API-Key': '${effectiveKey}',` : '';
  const authHeaderPhp = effectiveKey ? `\n    "X-API-Key: ${effectiveKey}",` : '';

  const scheduledSnippets: Record<LangTab, string> = {
    curl: `# Create scheduled message
curl -X POST ${origin}/api/scheduled-messages \\
${authHeaderCurl}  -H "Content-Type: application/json" \\
  -d '{
    "phone": "081234567890",
    "message": "Halo {{name}}, pengingat jadwal Anda hari ini.",
    "variables": { "name": "Budi" },
    "device_id": "${sampleDevice}",
    "scheduled_at": "2027-01-15T09:00:00Z"
  }'

# Edit before send
curl -X PATCH ${origin}/api/scheduled-messages/1 \\
${authHeaderCurl}  -H "Content-Type: application/json" \\
  -d '{
    "message": "Halo {{name}}, jadwal diperbarui ke pukul 10:00 UTC.",
    "scheduled_at": "2027-01-15T10:00:00Z"
  }'

# Delete before send
curl -X DELETE ${origin}/api/scheduled-messages/1 \\
${authHeaderCurl.trimEnd()}`,
    js: `// Create scheduled message
const created = await fetch('${origin}/api/scheduled-messages', {
  method: 'POST',
  headers: {${authHeaderJs}
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    phone: '081234567890',
    message: 'Halo {{name}}, pengingat jadwal Anda hari ini.',
    variables: { name: 'Budi' },
    device_id: '${sampleDevice}',
    scheduled_at: '2027-01-15T09:00:00Z',
  }),
}).then((r) => r.json());

// Edit before send
await fetch(\`${origin}/api/scheduled-messages/\${created.id}\`, {
  method: 'PATCH',
  headers: {${authHeaderJs}
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    message: 'Halo {{name}}, jadwal diperbarui ke pukul 10:00 UTC.',
    scheduled_at: '2027-01-15T10:00:00Z',
  }),
});

// Delete before send
await fetch(\`${origin}/api/scheduled-messages/\${created.id}\`, {
  method: 'DELETE',
  headers: {${authHeaderJs}
  },
});`,
    php: `<?php
// Create scheduled message
$ch = curl_init('${origin}/api/scheduled-messages');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [${authHeaderPhp}
    "Content-Type: application/json",
  ],
  CURLOPT_POSTFIELDS => json_encode([
    "phone" => "081234567890",
    "message" => "Halo {{name}}, pengingat jadwal Anda hari ini.",
    "variables" => ["name" => "Budi"],
    "device_id" => "${sampleDevice}",
    "scheduled_at" => "2027-01-15T09:00:00Z",
  ]),
]);
$res = curl_exec($ch);
curl_close($ch);`,
    json: `{
  "phone": "081234567890",
  "message": "Halo {{name}}, pengingat jadwal Anda hari ini.",
  "message_type": "text",
  "media_url": "",
  "variables": { "name": "Budi" },
  "priority": 0,
  "bypass_active_hours": false,
  "device_id": "${sampleDevice}",
  "auto_failover": false,
  "scheduled_at": "2027-01-15T09:00:00Z"
}`,
  };

  const singleSnippets: Record<LangTab, string> = {
    curl: `curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
${authHeaderCurl}  -d '{
    "phone": "15550101234",
    "message": "{Hello|Hi} {{name}}, your OTP code is: {{otp}}",
    "message_type": "text",
    "variables": { "name": "Alice", "otp": "482910" },
    "device_id": "${sampleDevice}",
    "auto_failover": false,
    "priority": 10,
    "idempotency_key": "otp-alice-482910"
  }'`,
    js: `const resp = await fetch('${origin}/api/messages', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',${authHeaderJs}
  },
  body: JSON.stringify({
    phone: '15550101234',
    message: '{Hello|Hi} {{name}}, your OTP code is: {{otp}}',
    message_type: 'text',
    variables: { name: 'Alice', otp: '482910' },
    device_id: '${sampleDevice}',
    auto_failover: false,
    priority: 10,
    idempotency_key: 'otp-alice-482910',
  }),
});
const data = await resp.json();`,
    php: `<?php
$ch = curl_init('${origin}/api/messages');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    'Content-Type: application/json',${authHeaderPhp}
  ],
  CURLOPT_POSTFIELDS => json_encode([
    'phone' => '15550101234',
    'message' => '{Hello|Hi} {{name}}, your OTP code is: {{otp}}',
    'variables' => ['name' => 'Alice', 'otp' => '482910'],
    'device_id' => '${sampleDevice}',
    'auto_failover' => false,
    'priority' => 10,
    'idempotency_key' => 'otp-alice-482910',
  ]),
]);
$res = json_decode(curl_exec($ch), true);`,
    json: `{
  "id": 42,
  "uuid": "5b726f3c-...",
  "recipient": "15550101234",
  "status": "queued",
  "requested_device_id": "${sampleDevice}",
  "auto_failover": false,
  "priority": 10,
  "created_at": "2026-11-29T12:15:00Z"
}`,
  };

  const bulkSnippets: Record<LangTab, string> = {
    curl: `curl -X POST ${origin}/api/messages/bulk \\
  -H "Content-Type: application/json" \\
${authHeaderCurl}  -d '{
    "campaign_name": "End of Month Promo",
    "template_text": "{Hello|Good morning} {{name}}, invoice {{inv}} is due soon.",
    "message_type": "text",
    "device_id": "${sampleDevice}",
    "auto_failover": true,
    "priority": 0,
    "recipients": [
      { "phone": "15550101234", "variables": { "name": "Alice", "inv": "#101" } },
      { "phone": "15550105678", "variables": { "name": "Bob", "inv": "#102" } }
    ]
  }'`,
    js: `const resp = await fetch('${origin}/api/messages/bulk', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',${authHeaderJs}
  },
  body: JSON.stringify({
    campaign_name: 'End of Month Promo',
    template_text: '{Hello|Good morning} {{name}}, invoice {{inv}} is due soon.',
    message_type: 'text',
    device_id: '${sampleDevice}',
    auto_failover: true,
    priority: 0,
    recipients: [
      { phone: '15550101234', variables: { name: 'Alice', inv: '#101' } },
      { phone: '15550105678', variables: { name: 'Bob', inv: '#102' } },
    ],
  }),
});`,
    php: `<?php
$payload = [
  'campaign_name' => 'End of Month Promo',
  'template_text' => '{Hello|Good morning} {{name}}, invoice {{inv}} is due soon.',
  'device_id' => '${sampleDevice}',
  'auto_failover' => true,
  'recipients' => [
    ['phone' => '15550101234', 'variables' => ['name' => 'Alice', 'inv' => '#101']],
  ],
];`,
    json: `{
  "campaign": {
    "id": "e1d84f2a-...",
    "name": "End of Month Promo",
    "status": "running",
    "total_count": 2
  },
  "enqueued": 2,
  "rejected": []
}`,
  };

  const webhookVerifyNode = `import crypto from 'node:crypto';
import express from 'express';

const app = express();
const WEBHOOK_SECRET = process.env.WA_WEBHOOK_SECRET;
const WEBHOOK_API_KEY = process.env.WA_WEBHOOK_API_KEY;

// Read raw body for HMAC-SHA256 signature verification
app.post('/webhook/whatsapp', express.raw({ type: 'application/json' }), (req, res) => {
  // 1. Optional: verify Webhook API Key / Bearer Token
  if (WEBHOOK_API_KEY && req.header('x-webhook-api-key') !== WEBHOOK_API_KEY) {
    return res.status(401).json({ error: 'Invalid API key' });
  }

  // 2. Strongly recommended: verify HMAC-SHA256 signature
  if (WEBHOOK_SECRET) {
    const sig = req.header('x-webhook-signature-256') || '';
    const expected = 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(req.body).digest('hex');
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
  }

  const payload = JSON.parse(req.body.toString('utf8'));
  console.log('Inbound message from', payload.message.sender_phone, ':', payload.message.text);
  res.json({ received: true });
});`;

  const webhookVerifyPhp = `<?php
$rawBody = file_get_contents('php://input');
$secret = getenv('WA_WEBHOOK_SECRET');
$apiKey = getenv('WA_WEBHOOK_API_KEY');

if ($apiKey && ($_SERVER['HTTP_X_WEBHOOK_API_KEY'] ?? '') !== $apiKey) {
    http_response_code(401);
    exit('Invalid API Key');
}

if ($secret) {
    $expected = 'sha256=' . hash_hmac('sha256', $rawBody, $secret);
    $actual = $_SERVER['HTTP_X_WEBHOOK_SIGNATURE_256'] ?? '';
    if (!hash_equals($expected, $actual)) {
        http_response_code(401);
        exit('Invalid Signature');
    }
}

$data = json_decode($rawBody, true);
// Handle $data['device_id'], $data['message']['sender_phone'], $data['message']['text']
http_response_code(200);
echo json_encode(['ok' => true]);`;

  const webhookPayloadJson = `{
  "event": "message.received",
  "device_id": "${sampleDevice}",
  "device_phone": "15550109999",
  "device_label": "Primary WA",
  "timestamp": "2026-11-29T12:15:00.123456Z",
  "message": {
    "id": "3EB0A1B2C3D4E5F6",
    "chat_jid": "15550101234@s.whatsapp.net",
    "sender_jid": "15550101234@s.whatsapp.net",
    "sender_phone": "15550101234",
    "push_name": "Alice Smith",
    "is_group": false,
    "is_from_me": false,
    "is_offline": false,
    "type": "text",
    "text": "Hi support, what is the status of my order?",
    "caption": null,
    "timestamp": "2026-11-29T12:14:58Z"
  }
}`;

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">API Reference</h1>
          <p className="page-subtitle">
            Base URL: <span className="mono">{origin}</span>
          </p>
        </div>
      </div>

      <section className="card">
        <div className="form-grid">
          <div className="field">
            <label htmlFor="docs-dev-select">Target Device for Code Snippets</label>
            <select
              id="docs-dev-select"
              value={sampleDevice}
              onChange={(e) => setSampleDevice(e.target.value)}
            >
              {devices.length === 0 ? (
                <option value="wa-primary">wa-primary</option>
              ) : (
                devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label || d.id} ({d.phone_number || d.id})
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="field">
            <label htmlFor="docs-key-preview">Inject API Key into Code Samples (optional)</label>
            <input
              id="docs-key-preview"
              type="text"
              className="mono"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Paste alb_... token from API Keys"
              value={sampleKey}
              onChange={(e) => setSampleKey(e.target.value)}
            />
          </div>
        </div>
      </section>

      <div className="api-docs-layout">
        <aside className="card" style={{ padding: '0.75rem' }}>
          <nav aria-label="Documentation topics" className="nav-list">
            {(
              [
                ['auth', 'Auth & Scopes'],
                ['send', 'Send Message & OTP'],
                ['scheduled', 'Scheduled Messages'],
                ['bulk', 'Bulk & Campaign Blast'],
                ['devices', 'WA Devices & Pairing'],
                ['webhooks', 'Inbound Webhooks'],
                ['events', 'Queue & Live SSE'],
              ] as Array<[DocsSection, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="nav-tab"
                aria-selected={section === k}
                onClick={() => setSection(k)}
              >
                <span className="nav-tab-inner">{label}</span>
              </button>
            ))}
          </nav>
        </aside>

        <div className="form-stack">
          {section === 'auth' ? (
            <section className="card form-stack">
              <div>
                <h2 className="card-title">Authentication</h2>
                <p className="card-subtitle">
                  Pass an API key created in <strong>API Keys</strong> via either header:
                </p>
              </div>
              <pre className="code-block">{`X-API-Key: ${effectiveKey}\n# or\nAuthorization: Bearer ${effectiveKey}`}</pre>

              <div className="two-col-grid">
                <div style={{ border: '1px solid var(--border)', borderRadius: '14px', padding: '0.9rem', background: 'var(--surface-alt)' }}>
                  <strong style={{ display: 'block', marginBottom: '0.3rem' }}>Full Access Key</strong>
                  <p className="hint" style={{ margin: 0 }}>
                    Accesses all devices, campaigns, pairing, and stats.
                  </p>
                </div>
                <div style={{ border: '1px solid var(--border)', borderRadius: '14px', padding: '0.9rem', background: 'var(--surface-alt)' }}>
                  <strong style={{ display: 'block', marginBottom: '0.3rem' }}>Scoped Key</strong>
                  <p className="hint" style={{ margin: 0 }}>
                    Restricted to selected WhatsApp devices only.
                  </p>
                </div>
              </div>
            </section>
          ) : null}

          {section === 'send' ? (
            <section className="card form-stack">
              <div className="card-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <span className="method-badge POST">POST</span>
                  <code className="mono">/api/messages</code>
                </div>
                <div className="filter-pills">
                  {(['curl', 'js', 'php', 'json'] as LangTab[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`btn btn-sm ${lang === t ? 'btn-primary' : ''}`}
                      onClick={() => setLang(t)}
                    >
                      {t.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <p className="card-subtitle">
                Enqueues a single message into the persistent SQLite queue. By default, sending is <strong>pinned to <code>device_id</code></strong> (accepts device ID or WA phone number). Set <code>auto_failover: true</code> only if automatic fallback to another healthy device is desired.
              </p>

              <div className="code-block-wrap">
                <pre className="code-block">{singleSnippets[lang]}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '0.55rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(singleSnippets[lang], 'Request example')}
                >
                  Copy
                </button>
              </div>
            </section>
          ) : null}

          {section === 'scheduled' ? (
            <section className="card form-stack">
              <div className="card-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <span className="method-badge POST">CRUD</span>
                  <code className="mono">/api/scheduled-messages</code>
                </div>
                <div className="filter-pills">
                  {(['curl', 'js', 'php', 'json'] as LangTab[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`btn btn-sm ${lang === t ? 'btn-primary' : ''}`}
                      onClick={() => setLang(t)}
                    >
                      {t.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <p className="card-subtitle">
                Standalone one-time scheduled messages. While a message has not been sent yet, you can list, read, edit (<code>PATCH</code>), or delete (<code>DELETE</code>) it. Once <code>scheduled_at</code> arrives, the worker moves it into the send queue and deletes it automatically after delivery.
              </p>

              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ inlineSize: '95px' }}>Method</th>
                      <th style={{ inlineSize: '260px' }}>Endpoint</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/scheduled-messages</td>
                      <td>List pending scheduled messages (supports <code>device_id</code>, <code>priority</code>, <code>search</code>, <code>sort_by</code>, <code>sort_dir</code>, <code>limit</code>, <code>offset</code>)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/scheduled-messages</td>
                      <td>Create a one-time scheduled message (requires RFC3339 <code>scheduled_at</code>)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/scheduled-messages/&#123;id&#125;</td>
                      <td>Fetch a pending scheduled message with full editable content</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge PATCH">PATCH</span></td>
                      <td className="mono">/api/scheduled-messages/&#123;id&#125;</td>
                      <td>Edit recipient, message body, media, variables, priority, sender device (<code>clear_device_id</code>), or <code>scheduled_at</code> before send</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge DELETE">DELETE</span></td>
                      <td className="mono">/api/scheduled-messages/&#123;id&#125;</td>
                      <td>Delete a scheduled message before send (returns <code>204 No Content</code>)</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="code-block-wrap">
                <pre className="code-block">{scheduledSnippets[lang]}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '0.55rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(scheduledSnippets[lang], 'Scheduled example')}
                >
                  Copy
                </button>
              </div>
            </section>
          ) : null}

          {section === 'bulk' ? (
            <section className="card form-stack">
              <div className="card-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <span className="method-badge POST">POST</span>
                  <code className="mono">/api/messages/bulk</code>
                </div>
                <div className="filter-pills">
                  {(['curl', 'js', 'php', 'json'] as LangTab[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`btn btn-sm ${lang === t ? 'btn-primary' : ''}`}
                      onClick={() => setLang(t)}
                    >
                      {t.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <p className="card-subtitle">
                Creates a Blast Campaign for up to 10,000 recipients per request with spintax <code>{'{Hello|Hi}'}</code>, variables <code>{'{{name}}'}</code>, media URL attachments (<code>image</code> / <code>file</code>), and optional <code>scheduled_at</code> (RFC3339).
              </p>

              <div className="code-block-wrap">
                <pre className="code-block">{bulkSnippets[lang]}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '0.55rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(bulkSnippets[lang], 'Bulk example')}
                >
                  Copy
                </button>
              </div>
            </section>
          ) : null}

          {section === 'devices' ? (
            <section className="card form-stack">
              <h2 className="card-title">WhatsApp Devices &amp; Native Pairing Endpoints</h2>
              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ inlineSize: '95px' }}>Method</th>
                      <th style={{ inlineSize: '250px' }}>Endpoint</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/devices</td>
                      <td>List WhatsApp accounts + connection state + webhook status</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices</td>
                      <td>Create a new WA device &amp; start QR / Pairing Code session</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/devices/{'{id}'}/pairing</td>
                      <td>Get latest QR Code SVG (<code>qr_svg</code>) &amp; 8-digit pairing code</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices/{'{id}'}/pair-code</td>
                      <td>Request an 8-character pairing code for a phone number (<code>{`{"phone_number":"1555..."}`}</code>)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge PATCH">PATCH</span></td>
                      <td className="mono">/api/devices/{'{id}'}</td>
                      <td>Configure daily limits, enable/disable, Webhook URL, Webhook Secret, &amp; Device API Key</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices/{'{id}'}/test-webhook</td>
                      <td>Send a <code>webhook.test</code> payload directly to the device&apos;s Webhook URL</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices/{'{id}'}/connect | disconnect | logout</td>
                      <td>Programmatically control the device&apos;s WhatsApp session connection</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {section === 'webhooks' ? (
            <section className="card form-stack">
              <div>
                <h2 className="card-title">Direct Webhook Forwarding (Zero Chat Retention)</h2>
                <p className="card-subtitle">
                  When a WhatsApp number receives a message and its webhook is enabled, <code>al-blaster</code> forwards the JSON HTTP <code>POST</code> directly from memory (retries at 0s, +2s, +5s) without saving messages or chat history to the database. Each account uses its own URL, API Key, and HMAC Secret.
                </p>
              </div>

              <div>
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Outgoing HTTP Headers</strong>
                <pre className="code-block">{`Content-Type: application/json
X-Webhook-Event: message.received      # or "webhook.test" when testing
X-Webhook-Device-Id: ${sampleDevice}
X-Webhook-Timestamp: 1795954379
X-Webhook-Signature-256: sha256=<HMAC_HEX>  # if Webhook Secret is set
X-Webhook-API-Key: <WEBHOOK_API_KEY>        # if Webhook API Key is set
Authorization: Bearer <WEBHOOK_API_KEY>     # same as above`}</pre>
              </div>

              <div className="code-block-wrap">
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Sample JSON Payload</strong>
                <pre className="code-block">{webhookPayloadJson}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '2.1rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(webhookPayloadJson, 'JSON Payload')}
                >
                  Copy
                </button>
              </div>

              <div className="code-block-wrap">
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Verify HMAC + API Key in Node.js (Express)</strong>
                <pre className="code-block">{webhookVerifyNode}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '2.1rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(webhookVerifyNode, 'Node.js example')}
                >
                  Copy
                </button>
              </div>

              <div className="code-block-wrap">
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Verify HMAC + API Key in PHP</strong>
                <pre className="code-block">{webhookVerifyPhp}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '2.1rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(webhookVerifyPhp, 'PHP example')}
                >
                  Copy
                </button>
              </div>
            </section>
          ) : null}

          {section === 'events' ? (
            <section className="card form-stack">
              <h2 className="card-title">Active Queue Monitoring &amp; Live SSE</h2>
              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ inlineSize: '95px' }}>Method</th>
                      <th style={{ inlineSize: '250px' }}>Endpoint</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/health</td>
                      <td>Public health check &amp; connected device count (no API Key required)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/messages</td>
                      <td>Active queue waiting for anti-ban delay (finished items deleted automatically; zero message body stored)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/events</td>
                      <td>Real-time Server-Sent Events stream (worker state, QR pairing, queue status updates)</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
