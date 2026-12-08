import React, { useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  Globe,
  KeyRound,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  buildAndroidMarkdown,
  buildExternalMarkdown,
  buildIntegrationSnippets,
  GATEWAY_ORIGIN,
} from './guideSnippets';

export type DocSection = 'android' | 'external';

interface IntegrationDocsPanelProps {
  activeDoc: DocSection;
  onSelectDoc: (doc: DocSection) => void;
  issuedPairingToken?: string | null;
  issuedIntegrationCreds?: { apiKey: string; webhookSecret: string } | null;
}

function CodeBlock({
  label,
  code,
  id,
  copiedId,
  onCopy,
}: {
  label: string;
  code: string;
  id: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-700">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copiedId === id ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedId === id ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-lg p-3.5 overflow-x-auto leading-relaxed">
        {code}
      </pre>
    </div>
  );
}

export function IntegrationDocsPanel({
  activeDoc,
  onSelectDoc,
  issuedPairingToken,
  issuedIntegrationCreds,
}: IntegrationDocsPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showDeveloperCode, setShowDeveloperCode] = useState<boolean>(false);

  const pairingTokenValue = issuedPairingToken || 'plpair_YOUR_PAIRING_TOKEN';
  const apiKeyValue = issuedIntegrationCreds?.apiKey || 'pl_live_YOUR_API_KEY';
  const webhookSecretValue = issuedIntegrationCreds?.webhookSecret || 'whsec_YOUR_WEBHOOK_SECRET';

  const snippets = buildIntegrationSnippets(
    pairingTokenValue,
    apiKeyValue,
    webhookSecretValue
  );

  async function handleCopy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  function handleDownloadMarkdown() {
    const filename =
      activeDoc === 'android' ? 'ANDROID_PAIRING_GUIDE.md' : 'WEBSITE_INTEGRATION_GUIDE.md';
    const content =
      activeDoc === 'android'
        ? buildAndroidMarkdown(pairingTokenValue)
        : buildExternalMarkdown(apiKeyValue, webhookSecretValue);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <section
      id="developer-integration-docs"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <BookOpen className="w-4 h-4" />
          <span>Website &amp; Android Setup Guide</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => onSelectDoc('external')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeDoc === 'external'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Website Integration Guide</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectDoc('android')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeDoc === 'android'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Android Phone Setup</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download .md</span>
          </button>
        </div>
      </div>

      {activeDoc === 'android' ? (
        <div className="p-5 space-y-6">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Android Pairing Documentation</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              ফোনের সাথে PayLedger সংযুক্ত করতে নিচের ৫টি ধাপ অনুসরণ করুন। পেয়ারিং কোড ডিলিট না করা পর্যন্ত কার্যকর থাকে।
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">০১. কোড তৈরি করুন</div>
              <p className="text-slate-600 leading-relaxed">
                উপরে <span className="font-mono">plpair_</span> পেয়ারিং কোড তৈরি করুন (ডিলিট না করা পর্যন্ত বৈধ থাকে)।
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">০২. ফোন রেজিস্ট্রেশন</div>
              <p className="text-slate-600 leading-relaxed">
                অ্যাপ থেকে <span className="font-mono">/api/v1/devices/enroll</span> কল করে <span className="font-mono">hmacSecret</span> সেভ করুন।
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">০৩. অ্যাপ্রুভ করুন</div>
              <p className="text-slate-600 leading-relaxed">
                ড্যাশবোর্ডের Paired Phones তালিকা থেকে ফোনে Approve চাপুন।
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">০৪. অনলাইন হার্টবিট</div>
              <p className="text-slate-600 leading-relaxed">
                প্রতি ৬০ সেকেন্ডে <span className="font-mono">/heartbeat</span> পাঠালে ফোনটি Online দেখাবে ও নম্বর অটো চালু থাকবে।
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">০৫. অটো SMS ম্যাচ</div>
              <p className="text-slate-600 leading-relaxed">
                টাকা আসার SMS সার্ভারে পৌঁছালেই অটোমেটিক কাস্টমারের পেমেন্ট Paid হয়ে যাবে।
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="android-enroll"
              label="Step 2A — Initial Registration (POST /api/v1/devices/enroll)"
              code={snippets.androidEnrollSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="android-enroll-res"
              label="Step 2B — Expected Registration Response (201 Created)"
              code={snippets.androidEnrollResponse}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="android-heartbeat"
              label="Step 4A — Heartbeat Transmission (POST /api/v1/devices/heartbeat)"
              code={snippets.androidHeartbeatSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="android-heartbeat-res"
              label="Step 4B — Expected Heartbeat Response (200 OK)"
              code={snippets.androidHeartbeatResponse}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="android-hmac"
              label="HMAC-SHA256 Canonical Signing Format"
              code={snippets.androidHmacSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="android-sms"
              label="Step 5 — Batch / Delayed SMS Ingestion (POST /api/v1/sms/events/batch)"
              code={snippets.androidSmsSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3.5 font-medium">Method &amp; Endpoint</th>
                  <th className="py-2 px-3.5 font-medium">Authentication</th>
                  <th className="py-2 px-3.5 font-medium">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/devices/enroll</td>
                  <td className="py-2 px-3.5 text-slate-600">One-time <span className="font-mono">pairingToken</span></td>
                  <td className="py-2 px-3.5 text-slate-600">Initial registration; returns <span className="font-mono">deviceId</span> and one-time <span className="font-mono">hmacSecret</span></td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/devices/status</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (allows <span className="font-mono">PENDING_APPROVAL</span>)</td>
                  <td className="py-2 px-3.5 text-slate-600">Poll administrator approval or revocation status</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/devices/config</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Download assigned receiving accounts, SIM slot mappings, and provider SMS rules</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/devices/heartbeat</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Report battery, network, pending queue depth, reboot timestamp, and clear offline alerts</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/sms/events</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Ingest single SMS event with <span className="font-mono">clientEventId</span> idempotency</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/sms/events/batch</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Flush 1–100 queued/delayed SMS events after outage or device reboot</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="p-5 space-y-6">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <div className="text-sm font-semibold text-slate-900">
                সহজ গাইড: আপনার ওয়েবসাইটে কীভাবে অটো-পেমেন্ট যুক্ত করবেন?
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                আপনি কোড না জানলেও খুব সহজেই বুঝতে পারবেন। নিচের ৪টি ধাপ অনুসরণ করে আপনার ওয়েবসাইটটি PayLedger-এর সাথে যুক্ত করলে কাস্টমার টাকা পাঠানোর সাথে সাথেই অর্ডার নিজে থেকে কনফার্ম হয়ে যাবে।
              </p>
            </div>
            <div className="text-xs bg-white border border-slate-200 rounded-lg px-3.5 py-2 space-y-0.5 shrink-0">
              <div className="text-slate-500">Gateway Server Address</div>
              <div className="font-mono font-semibold text-slate-900">{GATEWAY_ORIGIN}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-slate-400">STEP 01</span>
                <KeyRound className="w-4 h-4 text-slate-700" />
              </div>
              <div className="text-sm font-semibold text-slate-900">API চাবি তৈরি করুন</div>
              <p className="text-slate-600 leading-relaxed">
                উপরের <span className="font-medium text-slate-800">Connect Website or App</span> বক্সে আপনার ওয়েবসাইটের নাম লিখলে একটি <span className="font-medium text-slate-800">API Key</span> পাবেন। এটিই ওয়েবসাইটের সংযোগ চাবি।
              </p>
            </div>

            <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-slate-400">STEP 02</span>
                <Globe className="w-4 h-4 text-slate-700" />
              </div>
              <div className="text-sm font-semibold text-slate-900">কাস্টমার পেমেন্ট পেজ দেখবে</div>
              <p className="text-slate-600 leading-relaxed">
                কাস্টমার আপনার সাইটে <span className="font-medium text-slate-800">Pay Now</span> চাপলে PayLedger-এর পেমেন্ট পেজ ওপেন হবে এবং আপনার <span className="font-medium text-emerald-700">Online থাকা ফোনের</span> নম্বর দেখাবে।
              </p>
            </div>

            <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-slate-400">STEP 03</span>
                <Smartphone className="w-4 h-4 text-slate-700" />
              </div>
              <div className="text-sm font-semibold text-slate-900">টাকা ও TrxID যাচাই হবে</div>
              <p className="text-slate-600 leading-relaxed">
                কাস্টমার টাকা পাঠিয়ে TrxID দিলে আপনার ফোনে আসা আসল SMS-এর সাথে মিলিয়ে দেখা হবে। <span className="font-medium text-slate-800">১টি TrxID শুধু ১ বারই</span> ব্যবহার করা যায়।
              </p>
            </div>

            <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-slate-400">STEP 04</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              </div>
              <div className="text-sm font-semibold text-slate-900">অর্ডার নিজেই Paid হবে</div>
              <p className="text-slate-600 leading-relaxed">
                SMS মিলে গেলেই PayLedger আপনার ওয়েবসাইটে সিগন্যাল (Webhook) পাঠিয়ে অর্ডারটি সাথে সাথে <span className="font-medium text-emerald-700">Confirmed</span> করে দেবে।
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
            <div className="lg:col-span-6 border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3 bg-white">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>সহজ কথায় শব্দগুলোর মানে কী?</span>
              </div>
              <div className="divide-y divide-slate-100">
                <div className="py-2.5 first:pt-0">
                  <div className="font-semibold text-slate-900">
                    API Key (<span className="font-mono text-slate-700">pl_live_...</span>)
                  </div>
                  <p className="text-slate-600 mt-0.5 leading-relaxed">
                    আপনার ওয়েবসাইট থেকে PayLedger-এ নতুন অর্ডার পাঠানোর গোপন পাসওয়ার্ড। এটি কাউকে দেবেন না, শুধু ওয়েবসাইট সেটিংস বা ডেভেলপারকে দিন।
                  </p>
                </div>
                <div className="py-2.5">
                  <div className="font-semibold text-slate-900">Webhook URL</div>
                  <p className="text-slate-600 mt-0.5 leading-relaxed">
                    কাস্টমারের টাকা ঠিকভাবে পাওয়া গেলে PayLedger আপনার ওয়েবসাইটের যে ঠিকানায় &quot;পেমেন্ট সফল হয়েছে&quot; খবর পাঠাবে।
                  </p>
                </div>
                <div className="py-2.5">
                  <div className="font-semibold text-slate-900">
                    Webhook Secret (<span className="font-mono text-slate-700">whsec_...</span>)
                  </div>
                  <p className="text-slate-600 mt-0.5 leading-relaxed">
                    খবরটি সত্যিই আপনার PayLedger থেকেই এসেছে কি না তা যাচাই করার নিরাপত্তা সিল — যাতে কেউ নকল মেসেজ পাঠিয়ে অর্ডার ফ্রি না নিতে পারে।
                  </p>
                </div>
                <div className="py-2.5 last:pb-0">
                  <div className="font-semibold text-slate-900">টাকা কোথায় জমা হয়?</div>
                  <p className="text-slate-600 mt-0.5 leading-relaxed">
                    টাকা সরাসরি আপনার নিজের bKash, Nagad, Rocket, Upay বা ব্যাংক অ্যাকাউন্টেই আসে — কোনো মধ্যবর্তী ওয়ালেট বা ফি নেই।
                  </p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3 bg-slate-50/70 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-sm font-semibold text-slate-900">
                    আপনি কোড না বুঝলে ডেভেলপারকে কী পাঠাবেন?
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('dev-handoff', snippets.developerHandoffMessage)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === 'dev-handoff' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-300" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedId === 'dev-handoff' ? 'Copied Message' : 'Copy Message for Developer'}</span>
                  </button>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  উপরের ফর্মে API Key বানিয়ে নিচের মেসেজটি কপি করে আপনার ওয়েবসাইট ডেভেলপারকে WhatsApp বা ইমেইলে পাঠিয়ে দিন — তিনি ৫ মিনিটেই যুক্ত করে দেবেন।
                </p>
              </div>
              <pre className="text-xs font-mono bg-white border border-slate-200 text-slate-800 rounded-lg p-3.5 overflow-x-auto leading-relaxed whitespace-pre-wrap">
                {snippets.developerHandoffMessage}
              </pre>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
              <div className="text-xs font-semibold text-slate-900">
                পেমেন্টের ফলাফল কীভাবে দেখায়? (সহজ চার্ট)
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-white border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">অবস্থা (Status)</th>
                    <th className="py-2.5 px-4 font-medium">মানে কী?</th>
                    <th className="py-2.5 px-4 font-medium">এরপর কী হয়?</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2.5 px-4 font-mono font-semibold text-emerald-700">PAID</td>
                    <td className="py-2.5 px-4 text-slate-700">ফোনের SMS ও TrxID শতভাগ মিলে গেছে।</td>
                    <td className="py-2.5 px-4 text-slate-600">ওয়েবসাইটে অর্ডার অটোমেটিক কনফার্ম হয়।</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-mono font-semibold text-amber-700">AUTO_VERIFICATION_PENDING</td>
                    <td className="py-2.5 px-4 text-slate-700">কাস্টমার TrxID দিয়েছে, ফোনের SMS আসার অপেক্ষা চলছে।</td>
                    <td className="py-2.5 px-4 text-slate-600">SMS ঢোকামাত্র অটো Paid হয়ে যাবে।</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-800">MANUAL_VERIFICATION_PENDING</td>
                    <td className="py-2.5 px-4 text-slate-700">TrxID ছাড়া জমা দিয়েছে বা টাকার পরিমাণ কম/বেশি।</td>
                    <td className="py-2.5 px-4 text-slate-600">অ্যাডমিন বাম দিকের Review Payment মেনু থেকে দেখে কনফার্ম করবেন।</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-mono font-semibold text-red-700">REJECTED_REPLAY_TXID</td>
                    <td className="py-2.5 px-4 text-slate-700">এই Transaction ID আগে আরেকটি পেমেন্টে ব্যবহার হয়ে গেছে।</td>
                    <td className="py-2.5 px-4 text-slate-600">সিস্টেম সাথে সাথে আটকে দেয় ও Security Alert তৈরি করে।</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowDeveloperCode((prev) => !prev)}
              className="w-full px-4 py-3.5 bg-slate-50 hover:bg-slate-100/70 flex items-center justify-between gap-4 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <Code2 className="w-4 h-4 text-slate-700" />
                <div>
                  <div className="text-xs font-semibold text-slate-900">
                    ডেভেলপার কোড ও API রেফারেন্স (Developer Code &amp; Endpoints)
                  </div>
                  <div className="text-[11px] text-slate-500">
                    ওয়েবসাইট প্রোগ্রামারের জন্য cURL কমান্ড, Webhook ভেরিফিকেশন কোড ও এন্ডপয়েন্ট তালিকা।
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
                <span>{showDeveloperCode ? 'Hide Code' : 'Show Code'}</span>
                {showDeveloperCode ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </span>
            </button>

            {showDeveloperCode && (
              <div className="p-4 sm:p-5 space-y-6 border-t border-slate-200 bg-white">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <CodeBlock
                    id="ext-invoice"
                    label="Step A — Create Invoice (POST /api/v1/integrations/ext/invoices)"
                    code={snippets.extInvoiceSnippet}
                    copiedId={copiedId}
                    onCopy={handleCopy}
                  />
                  <CodeBlock
                    id="ext-attempt"
                    label="Step B — Submit Payment Proof (POST /api/v1/integrations/ext/invoices/:ref/attempts)"
                    code={snippets.extAttemptSnippet}
                    copiedId={copiedId}
                    onCopy={handleCopy}
                  />
                </div>

                <CodeBlock
                  id="ext-webhook"
                  label="Step C — Verify Outbound Webhook Signature (Node.js / TypeScript)"
                  code={snippets.extWebhookSnippet}
                  copiedId={copiedId}
                  onCopy={handleCopy}
                />

                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                        <th className="py-2 px-3.5 font-medium">Method &amp; Endpoint</th>
                        <th className="py-2 px-3.5 font-medium">Purpose</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/integrations/ext/invoices/:invoiceRef/status</td>
                        <td className="py-2 px-3.5 text-slate-600">Check authoritative workflow <span className="font-mono">status</span> and canonical <span className="font-mono">payment_status</span></td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/integrations/ext/transactions/:txId</td>
                        <td className="py-2 px-3.5 text-slate-600">Inspect verified transaction details scoped to the authenticated business</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3.5 font-mono text-slate-900">PUT /api/v1/integrations/ext/webhook</td>
                        <td className="py-2 px-3.5 text-slate-600">Configure SSRF-validated HTTPS callback URL and event filters</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/integrations/ext/webhook/rotate-secret</td>
                        <td className="py-2 px-3.5 text-slate-600">Rotate <span className="font-mono">whsec_</span> signing secret without downtime</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
