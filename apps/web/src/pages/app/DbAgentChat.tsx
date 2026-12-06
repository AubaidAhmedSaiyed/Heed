import React, { useState, useEffect } from 'react';
import { Terminal, Send, Shield, CheckCircle, XCircle, Clock, Database, AlertTriangle } from 'lucide-react';
import { api } from '../../lib/api';
import { PageHeader, Panel, Button, Input, StatusBadge } from '../../components/ui';

interface ChatTurn {
  id: string;
  userRequest: string;
  loading?: boolean;
  response?: any;
  error?: string;
}

const EXAMPLE_PROMPTS = [
  'List database tables',
  'Show me the available customers',
  'Find orders above ₹10,000',
  'Count the number of customers',
  'Insert a new test customer named Aria with email aria@example.test',
  'Update customer #1 email to aria.new@example.test',
  'Delete old test records from customers',
];

export default function DbAgentChat() {
  const [agentUrl, setAgentUrl] = useState('http://localhost:4100');
  const [apiKey, setApiKey] = useState('');
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<any[]>([]);
  const [sending, setSending] = useState(false);

  // Poll pending approvals while a request is in flight so ASK actions can be resolved inline
  useEffect(() => {
    if (!sending) return;
    const poll = setInterval(() => {
      api.getApprovals().then((list) => {
        setPendingApprovals(list.filter((a: any) => a.status === 'PENDING'));
      }).catch(() => {});
    }, 1000);
    return () => clearInterval(poll);
  }, [sending]);

  const handleResolveInline = async (id: string, decision: 'ALLOW_ONCE' | 'BLOCK') => {
    await api.resolveApproval(id, decision);
    setPendingApprovals((prev) => prev.filter((p) => p.id !== id));
  };

  const handleSend = async (promptText?: string) => {
    const message = (promptText ?? input).trim();
    if (!message || sending) return;
    if (!promptText) setInput('');

    const turnId = `turn-${Date.now()}`;
    setTurns((prev) => [...prev, { id: turnId, userRequest: message, loading: true }]);
    setSending(true);

    try {
      const res = await fetch(`${agentUrl.replace(/\/$/, '')}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Agent returned ${res.status}`);

      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, loading: false, response: data } : t))
      );
    } catch (err: any) {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === turnId
            ? {
                ...t,
                loading: false,
                error: `${err.message}. Make sure the external DB Agent server is running (cd Multi-step-agent/db-support-agent && npm run server).`,
              }
            : t
        )
      );
    } finally {
      setSending(false);
      setPendingApprovals([]);
    }
  };

  return (
    <div className="p-6 sm:p-8 max-w-6xl mx-auto w-full space-y-6">
      <PageHeader
        title="External DB Agent Console"
        subtitle="Interact with the independent Multi-Step DB Agent (running outside HEED) and observe live HEED policy enforcement."
        icon={Terminal}
      />

      {/* Connection Settings */}
      <Panel title="External Agent Connection" subtitle="Connect to the standalone DB Agent process (Multi-step-agent/db-support-agent).">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="External DB Agent URL"
            value={agentUrl}
            onChange={(e) => setAgentUrl(e.target.value)}
            placeholder="http://localhost:4100"
          />
          <Input
            label="HEED API Key Override (Optional)"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Uses agent's configured HEED_API_KEY if blank"
          />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {EXAMPLE_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => handleSend(p)}
              disabled={sending}
              className="text-[11px] font-mono px-2.5 py-1 rounded-md border border-line bg-surface-2 hover:border-accent text-muted hover:text-fg transition-colors"
            >
              {p}
            </button>
          ))}
        </div>
      </Panel>

      {/* Inline Pending Approvals Banner */}
      {pendingApprovals.length > 0 && (
        <div className="p-4 rounded-xl border border-ask/40 bg-ask-muted space-y-3">
          <div className="flex items-center gap-2 text-ask font-mono text-xs font-semibold">
            <Clock className="w-4 h-4" />
            <span>HEED PAUSED EXECUTION — HUMAN APPROVAL REQUIRED</span>
          </div>
          {pendingApprovals.map((a) => (
            <div key={a.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface p-3 rounded-lg border border-line font-mono text-xs">
              <div>
                <div className="text-fg font-semibold">
                  {a.actionEvent?.system}.{a.actionEvent?.operation} &rarr; {a.actionEvent?.resource}
                </div>
                <div className="text-muted text-[11px] mt-0.5">{a.reason}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button size="sm" variant="danger" onClick={() => handleResolveInline(a.id, 'BLOCK')}>
                  Reject
                </Button>
                <Button size="sm" variant="solid" onClick={() => handleResolveInline(a.id, 'ALLOW_ONCE')}>
                  Approve Once
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Conversation & Execution Traces */}
      <div className="space-y-4">
        {turns.map((turn) => (
          <div key={turn.id} className="border border-line rounded-xl bg-surface overflow-hidden">
            <div className="px-5 py-3 bg-surface-2/50 border-b border-line flex items-center justify-between">
              <span className="font-sans text-sm font-medium text-fg">You: {turn.userRequest}</span>
              {turn.loading && (
                <span className="font-mono text-xs text-ask animate-pulse">Evaluating / Waiting for HEED...</span>
              )}
            </div>

            {turn.error && (
              <div className="p-4 text-xs font-mono text-block bg-block-muted/30 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{turn.error}</span>
              </div>
            )}

            {turn.response && (
              <div className="p-5 space-y-4">
                {(turn.response.traces || []).map((trace: any, i: number) => (
                  <div key={i} className="p-4 rounded-lg border border-line bg-bg space-y-3 font-mono text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Database className="w-3.5 h-3.5 text-accent" />
                        <span className="text-fg font-semibold">
                          {trace.action?.system}.{trace.action?.operation}
                        </span>
                        <span className="text-faint">&bull;</span>
                        <span className="text-muted">Resource: {trace.action?.resource}</span>
                        <span className="text-faint">&bull;</span>
                        <span className="text-muted">Capability: {trace.action?.capability}</span>
                      </div>
                      <StatusBadge status={trace.heedDecision} />
                    </div>

                    <div className="text-[11px] text-muted">
                      <span className="text-faint uppercase">HEED Reasons: </span>
                      {(trace.reasons || []).join(' | ')}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <span className="text-[10px] uppercase text-faint block mb-1">Agent-Generated Arguments</span>
                        <pre className="p-2.5 rounded bg-surface border border-line text-[11px] text-muted overflow-x-auto max-h-40">
                          {JSON.stringify(trace.action?.arguments || {}, null, 2)}
                        </pre>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase text-faint block mb-1">
                          Execution Result ({trace.executionStatus})
                        </span>
                        <pre className="p-2.5 rounded bg-surface border border-line text-[11px] text-fg overflow-x-auto max-h-40">
                          {JSON.stringify(trace.result || { error: trace.error }, null, 2)}
                        </pre>
                      </div>
                    </div>
                  </div>
                ))}

                <div className="pt-2 border-t border-line text-sm text-fg">
                  <span className="font-mono text-xs uppercase text-accent mr-2">Agent:</span>
                  {turn.response.reply}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Input Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="flex gap-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask the external DB Agent (e.g., 'Find orders above ₹10,000')..."
          className="flex-1 bg-surface border border-line rounded-lg px-4 py-2.5 text-sm text-fg placeholder:text-faint focus:outline-none focus:border-accent"
          disabled={sending}
        />
        <Button type="submit" disabled={sending || !input.trim()} className="gap-2">
          <Send className="w-4 h-4" /> Send
        </Button>
      </form>
    </div>
  );
}
