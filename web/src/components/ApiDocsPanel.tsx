import { useState } from 'react';
import type { Device, SettingsPublic } from '../types';

interface ApiDocsPanelProps {
  devices: Device[];
  settings: SettingsPublic | null;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

type DocsSection = 'auth' | 'send' | 'bulk' | 'devices' | 'webhooks' | 'events';
type LangTab = 'curl' | 'js' | 'php' | 'json';

export function ApiDocsPanel({ devices, settings, notify }: ApiDocsPanelProps) {
  const [section, setSection] = useState<DocsSection>('auth');
  const [lang, setLang] = useState<LangTab>('curl');
  const [sampleKey, setSampleKey] = useState('');
  const [sampleDevice, setSampleDevice] = useState(
    devices[0]?.id || settings?.gowa_default_device_id || 'wa-utama',
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:16969';
  const effectiveKey = sampleKey.trim() || (settings?.has_api_key ? '<API_KEY>' : '');

  const copyText = async (text: string, label = 'Snippet') => {
    try {
      await navigator.clipboard?.writeText(text);
      notify('success', `${label} disalin ke clipboard`);
    } catch {
      notify('info', 'Salin manual snippet di editor');
    }
  };

  const authHeaderCurl = effectiveKey ? `  -H "X-API-Key: ${effectiveKey}" \\\n` : '';
  const authHeaderJs = effectiveKey ? `\n    'X-API-Key': '${effectiveKey}',` : '';
  const authHeaderPhp = effectiveKey ? `\n    "X-API-Key: ${effectiveKey}",` : '';

  const singleSnippets: Record<LangTab, string> = {
    curl: `curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
${authHeaderCurl}  -d '{
    "phone": "081234567890",
    "message": "{Halo|Hai} {{name}}, kode OTP Anda: {{otp}}",
    "message_type": "text",
    "variables": { "name": "Andi", "otp": "482910" },
    "device_id": "${sampleDevice}",
    "auto_failover": false,
    "priority": 10,
    "idempotency_key": "otp-andi-482910"
  }'`,
    js: `const resp = await fetch('${origin}/api/messages', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',${authHeaderJs}
  },
  body: JSON.stringify({
    phone: '081234567890',
    message: '{Halo|Hai} {{name}}, kode OTP Anda: {{otp}}',
    message_type: 'text',
    variables: { name: 'Andi', otp: '482910' },
    device_id: '${sampleDevice}',
    auto_failover: false,
    priority: 10,
    idempotency_key: 'otp-andi-482910',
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
    'phone' => '081234567890',
    'message' => '{Halo|Hai} {{name}}, kode OTP Anda: {{otp}}',
    'variables' => ['name' => 'Andi', 'otp' => '482910'],
    'device_id' => '${sampleDevice}',
    'auto_failover' => false,
    'priority' => 10,
    'idempotency_key' => 'otp-andi-482910',
  ]),
]);
$res = json_decode(curl_exec($ch), true);`,
    json: `{
  "id": 42,
  "uuid": "5b726f3c-...",
  "recipient": "6281234567890",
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
    "campaign_name": "Promo Akhir Bulan",
    "template_text": "{Halo|Selamat pagi} {{name}}, tagihan {{inv}} jatuh tempo.",
    "message_type": "text",
    "device_id": "${sampleDevice}",
    "auto_failover": true,
    "priority": 0,
    "recipients": [
      { "phone": "081234567890", "variables": { "name": "Budi", "inv": "#101" } },
      { "phone": "081298765432", "variables": { "name": "Siti", "inv": "#102" } }
    ]
  }'`,
    js: `const resp = await fetch('${origin}/api/messages/bulk', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',${authHeaderJs}
  },
  body: JSON.stringify({
    campaign_name: 'Promo Akhir Bulan',
    template_text: '{Halo|Selamat pagi} {{name}}, tagihan {{inv}} jatuh tempo.',
    message_type: 'text',
    device_id: '${sampleDevice}',
    auto_failover: true,
    priority: 0,
    recipients: [
      { phone: '081234567890', variables: { name: 'Budi', inv: '#101' } },
      { phone: '081298765432', variables: { name: 'Siti', inv: '#102' } },
    ],
  }),
});`,
    php: `<?php
$payload = [
  'campaign_name' => 'Promo Akhir Bulan',
  'template_text' => '{Halo|Selamat pagi} {{name}}, tagihan {{inv}} jatuh tempo.',
  'device_id' => '${sampleDevice}',
  'auto_failover' => true,
  'recipients' => [
    ['phone' => '081234567890', 'variables' => ['name' => 'Budi', 'inv' => '#101']],
  ],
];`,
    json: `{
  "campaign": {
    "id": "e1d84f2a-...",
    "name": "Promo Akhir Bulan",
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

// Baca raw body untuk verifikasi signature HMAC-SHA256
app.post('/webhook/whatsapp', express.raw({ type: 'application/json' }), (req, res) => {
  // 1. Opsional: cek Webhook API Key / Bearer Token
  if (WEBHOOK_API_KEY && req.header('x-webhook-api-key') !== WEBHOOK_API_KEY) {
    return res.status(401).json({ error: 'Invalid API key' });
  }

  // 2. Wajib direkomendasikan: verifikasi HMAC-SHA256
  if (WEBHOOK_SECRET) {
    const sig = req.header('x-webhook-signature-256') || '';
    const expected = 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(req.body).digest('hex');
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
  }

  const payload = JSON.parse(req.body.toString('utf8'));
  console.log('Pesan masuk dari', payload.message.sender_phone, ':', payload.message.text);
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
// Proses $data['device_id'], $data['message']['sender_phone'], $data['message']['text']
http_response_code(200);
echo json_encode(['ok' => true]);`;

  const webhookPayloadJson = `{
  "event": "message.received",
  "device_id": "${sampleDevice}",
  "device_phone": "628111222333",
  "device_label": "WA Utama",
  "timestamp": "2026-11-29T12:15:00.123456Z",
  "message": {
    "id": "3EB0A1B2C3D4E5F6",
    "chat_jid": "6281234567890@s.whatsapp.net",
    "sender_jid": "6281234567890@s.whatsapp.net",
    "sender_phone": "6281234567890",
    "push_name": "Budi Santoso",
    "is_group": false,
    "is_from_me": false,
    "is_offline": false,
    "type": "text",
    "text": "Halo admin, pesanan saya bagaimana ya?",
    "caption": null,
    "timestamp": "2026-11-29T12:14:58Z"
  }
}`;

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Dokumentasi REST API &amp; Webhook</h1>
          <p className="page-subtitle">
            Panduan lengkap integrasi aplikasi eksternal dengan Pure-Rust WhatsApp Gateway <span className="mono">{origin}</span>
          </p>
        </div>
        <span className="status-pill coral">OpenAPI-Style Reference · v1</span>
      </div>

      <section className="card">
        <div className="form-grid">
          <div className="field">
            <label htmlFor="docs-dev-select">Target Device untuk Contoh Snippet</label>
            <select
              id="docs-dev-select"
              value={sampleDevice}
              onChange={(e) => setSampleDevice(e.target.value)}
            >
              {devices.length === 0 ? (
                <option value="wa-utama">wa-utama</option>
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
            <label htmlFor="docs-key-preview">Uji Tempel API Key ke Contoh Kode (opsional)</label>
            <input
              id="docs-key-preview"
              type="text"
              className="mono"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={settings?.has_api_key ? '<API_KEY>' : 'Mode lokal terbuka'}
              value={sampleKey}
              onChange={(e) => setSampleKey(e.target.value)}
            />
          </div>
        </div>
      </section>

      <div className="api-docs-layout">
        <aside className="card" style={{ padding: '0.75rem' }}>
          <nav aria-label="Daftar topik dokumentasi" className="nav-list">
            {(
              [
                ['auth', 'Autentikasi & Scope'],
                ['send', 'Kirim Pesan & OTP'],
                ['bulk', 'Bulk & Campaign Blast'],
                ['devices', 'Manajemen & Pairing WA'],
                ['webhooks', 'Webhook Pesan Masuk'],
                ['events', 'Antrian & Live SSE'],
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
                <h2 className="card-title">Autentikasi &amp; Hak Akses (Master vs Device API Key)</h2>
                <p className="card-subtitle">
                  Setiap request ke endpoint terproteksi wajib menyertakan salah satu header berikut (atau query <code>?api_key=</code> untuk EventSource SSE):
                </p>
              </div>
              <pre className="code-block">{`X-API-Key: ${effectiveKey || '<MASTER_OR_DEVICE_API_KEY>'}\n# atau\nAuthorization: Bearer ${effectiveKey || '<MASTER_OR_DEVICE_API_KEY>'}`}</pre>

              <div className="two-col-grid">
                <div style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '0.9rem', background: 'var(--surface-alt)' }}>
                  <strong style={{ display: 'block', marginBottom: '0.3rem' }}>1. Master API Key</strong>
                  <p className="hint" style={{ margin: 0 }}>
                    Diatur saat First Setup / tab Pengaturan. Mengakses seluruh perangkat, statistik, pengaturan global, campaign, dan manajemen pairing QR.
                  </p>
                </div>
                <div style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '0.9rem', background: 'var(--surface-alt)' }}>
                  <strong style={{ display: 'block', marginBottom: '0.3rem' }}>2. Device API Key (Per Akun WA)</strong>
                  <p className="hint" style={{ margin: 0 }}>
                    Diatur per akun di tab <strong>Perangkat WA &rarr; API &amp; Webhook</strong>. Aplikasi klien otomatis terkunci hanya boleh mengirim &amp; membaca log/inbound untuk <strong>1 akun WA tersebut</strong>, dan tidak bisa pindah nomor maupun mengubah pengaturan sistem.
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
                Memasukkan 1 pesan ke antrian persisten SQLite. Secara default <strong>tetap menggunakan nomor pada <code>device_id</code></strong> (bisa berupa ID perangkat maupun nomor WA seperti <code>0812xxx</code>/<code>62812xxx</code>). Aktifkan <code>auto_failover: true</code> hanya jika boleh pindah nomor saat perangkat utama bermasalah.
              </p>

              <div className="code-block-wrap">
                <pre className="code-block">{singleSnippets[lang]}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '0.55rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(singleSnippets[lang], 'Contoh request')}
                >
                  Salin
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
                Membuat Campaign Blast hingga 10.000 penerima per request dengan support spintax <code>{'{Halo|Hai}'}</code>, variabel <code>{'{{name}}'}</code>, lampiran media URL (<code>image</code> / <code>file</code>), serta penjadwalan <code>scheduled_at</code> (RFC3339).
              </p>

              <div className="code-block-wrap">
                <pre className="code-block">{bulkSnippets[lang]}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '0.55rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(bulkSnippets[lang], 'Contoh bulk')}
                >
                  Salin
                </button>
              </div>
            </section>
          ) : null}

          {section === 'devices' ? (
            <section className="card form-stack">
              <h2 className="card-title">Endpoint Perangkat WhatsApp &amp; Pairing Native</h2>
              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ inlineSize: '95px' }}>Method</th>
                      <th style={{ inlineSize: '250px' }}>Endpoint</th>
                      <th>Fungsi</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/devices</td>
                      <td>Daftar akun WhatsApp + status koneksi + status webhook</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices</td>
                      <td>Buat akun WA baru &amp; mulai sesi koneksi QR / Pairing Code</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/devices/{'{id}'}/pairing</td>
                      <td>Ambil SVG QR Code (<code>qr_svg</code>) &amp; kode pairing 8 digit terbaru</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices/{'{id}'}/pair-code</td>
                      <td>Minta kode pairing 8 karakter untuk nomor HP (<code>{`{"phone_number":"0812..."}`}</code>)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge PATCH">PATCH</span></td>
                      <td className="mono">/api/devices/{'{id}'}</td>
                      <td>Atur batas harian, aktif/nonaktif, Webhook URL, Webhook Secret, &amp; Device API Key</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices/{'{id}'}/test-webhook</td>
                      <td>Kirim payload <code>webhook.test</code> langsung ke Webhook URL perangkat</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/devices/{'{id}'}/connect | disconnect | logout</td>
                      <td>Kontrol koneksi sesi WhatsApp perangkat secara programatik</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {section === 'webhooks' ? (
            <section className="card form-stack">
              <div>
                <h2 className="card-title">Webhook Pesan Masuk &amp; Verifikasi Keamanan</h2>
                <p className="card-subtitle">
                  Saat nomor WhatsApp menerima pesan, <code>al-blaster</code> mengirimkan HTTP <code>POST</code> JSON dengan retry otomatis (0 dtk, +2 dtk, +5 dtk). Setiap akun dapat memakai URL, API Key, dan Secret HMAC masing-masing.
                </p>
              </div>

              <div>
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>HTTP Headers yang Dikirim</strong>
                <pre className="code-block">{`Content-Type: application/json
X-Webhook-Event: message.received      # atau "webhook.test" saat uji coba
X-Webhook-Device-Id: ${sampleDevice}
X-Webhook-Timestamp: 1795954379
X-Webhook-Signature-256: sha256=<HMAC_HEX>  # jika Webhook Secret diatur
X-Webhook-API-Key: <WEBHOOK_API_KEY>        # jika Webhook API Key diatur
Authorization: Bearer <WEBHOOK_API_KEY>     # sama seperti di atas`}</pre>
              </div>

              <div className="code-block-wrap">
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Contoh Payload JSON</strong>
                <pre className="code-block">{webhookPayloadJson}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '2.1rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(webhookPayloadJson, 'Payload JSON')}
                >
                  Salin
                </button>
              </div>

              <div className="code-block-wrap">
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Verifikasi HMAC + API Key di Node.js (Express)</strong>
                <pre className="code-block">{webhookVerifyNode}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '2.1rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(webhookVerifyNode, 'Contoh Node.js')}
                >
                  Salin
                </button>
              </div>

              <div className="code-block-wrap">
                <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Verifikasi HMAC + API Key di PHP</strong>
                <pre className="code-block">{webhookVerifyPhp}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ position: 'absolute', insetBlockStart: '2.1rem', insetInlineEnd: '0.55rem' }}
                  onClick={() => void copyText(webhookVerifyPhp, 'Contoh PHP')}
                >
                  Salin
                </button>
              </div>
            </section>
          ) : null}

          {section === 'events' ? (
            <section className="card form-stack">
              <h2 className="card-title">Monitoring Antrian, Pesan Masuk &amp; Live SSE</h2>
              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ inlineSize: '95px' }}>Method</th>
                      <th style={{ inlineSize: '250px' }}>Endpoint</th>
                      <th>Keterangan</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/health</td>
                      <td>Cek status server publik &amp; jumlah perangkat terhubung (tanpa API Key)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/messages</td>
                      <td>Daftar antrian &amp; riwayat kirim (<code>status</code>, <code>search</code>, <code>limit</code>, <code>offset</code>)</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/inbound</td>
                      <td>Daftar pesan masuk + status pengiriman webhook per perangkat</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge POST">POST</span></td>
                      <td className="mono">/api/inbound/{'{id}'}/retry-webhook</td>
                      <td>Kirim ulang webhook untuk pesan masuk tertentu</td>
                    </tr>
                    <tr>
                      <td><span className="method-badge GET">GET</span></td>
                      <td className="mono">/api/events</td>
                      <td>Stream Server-Sent Events real-time (worker state, QR pairing, pesan masuk/keluar)</td>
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
