import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, Activity, Shield, CheckCircle, XCircle, Clock, AlertTriangle } from 'lucide-react';
import { api } from '../../lib/api';
import { PageHeader, Panel, StatusBadge, LoadingState } from '../../components/ui';

const DEFAULT_STAGES = [
  'REQUEST',
  'VALIDATION',
  'POLICY_EVALUATION',
  'DECISION',
  'APPROVAL',
  'EXECUTION',
  'RESULT',
];

export default function ActionDetail() {
  const { id } = useParams();
  const [action, setAction] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    api
      .getAction(id)
      .then(setAction)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) return <LoadingState message="Loading action lifecycle..." />;
  if (error || !action) {
    return (
      <div className="p-8 max-w-4xl mx-auto">
        <Link to="/app/actions" className="inline-flex items-center gap-2 font-mono text-xs text-muted hover:text-fg mb-4">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Action Logs
        </Link>
        <div className="p-6 border border-block/30 bg-block-muted rounded-xl text-block font-mono text-sm">
          {error || 'Action not found'}
        </div>
      </div>
    );
  }

  const lifecycle: Array<{ stage: string; status: string; timestamp?: string; detail?: string }> =
    Array.isArray(action.lifecycle) && action.lifecycle.length > 0
      ? action.lifecycle
      : [
          { stage: 'REQUEST', status: 'COMPLETED', timestamp: action.timestamp, detail: `${action.system}.${action.operation}` },
          { stage: 'VALIDATION', status: 'COMPLETED', timestamp: action.timestamp },
          { stage: 'POLICY_EVALUATION', status: 'COMPLETED', timestamp: action.timestamp },
          { stage: 'DECISION', status: action.decision?.decision || action.status, timestamp: action.timestamp, detail: action.decision?.reasons?.[0] },
          ...(action.intervention
            ? [{ stage: 'APPROVAL', status: action.intervention.humanDecision || action.intervention.status, timestamp: action.intervention.resolvedAt || action.intervention.createdAt }]
            : []),
          { stage: 'RESULT', status: action.status, timestamp: action.timestamp, detail: action.errorMessage || undefined },
        ];

  const matchedPolicies = Array.isArray(action.decision?.matchedPolicies) ? action.decision.matchedPolicies : [];

  return (
    <div className="p-6 sm:p-8 max-w-6xl mx-auto w-full space-y-6">
      <div>
        <Link to="/app/actions" className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-muted hover:text-fg">
          <ArrowLeft className="w-3 h-3" /> Back to Action Logs
        </Link>
      </div>

      <PageHeader
        title={`${action.system}.${action.operation}`}
        subtitle={`Action ID: ${action.id} • Resource: ${action.resource}`}
        icon={Activity}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={action.decision?.decision || action.status} />
            <span className="font-mono text-xs px-2.5 py-1 rounded border border-line bg-surface-2 text-muted">
              {action.status}
            </span>
          </div>
        }
      />

      {/* Lifecycle Pipeline */}
      <Panel title="Execution Lifecycle">
        <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3 overflow-x-auto py-2">
          {lifecycle.map((step, idx) => {
            const isBad = step.status === 'BLOCK' || step.status === 'FAILED' || step.status === 'EXPIRED' || step.status === 'REJECTED';
            const isAsk = step.status === 'ASK' || step.status === 'PENDING' || step.status === 'BOUND_APPROVAL';
            return (
              <React.Fragment key={`${step.stage}-${idx}`}>
                <div
                  className={`flex-1 min-w-[140px] p-3 rounded-lg border font-mono text-xs ${
                    isBad
                      ? 'border-block/40 bg-block-muted/40'
                      : isAsk
                      ? 'border-ask/40 bg-ask-muted/40'
                      : 'border-line bg-surface-2/50'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] uppercase tracking-wider text-faint">{step.stage}</span>
                    {isBad ? (
                      <XCircle className="w-3.5 h-3.5 text-block" />
                    ) : isAsk ? (
                      <Clock className="w-3.5 h-3.5 text-ask" />
                    ) : (
                      <CheckCircle className="w-3.5 h-3.5 text-allow" />
                    )}
                  </div>
                  <div className="font-semibold text-fg">{step.status}</div>
                  {step.detail && <div className="text-[10px] text-muted mt-1 truncate" title={step.detail}>{step.detail}</div>}
                </div>
                {idx < lifecycle.length - 1 && (
                  <span className="hidden md:inline text-faint font-mono">&rarr;</span>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </Panel>

      {/* Metadata & Decision */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel title="Action & Agent Context">
          <div className="space-y-3 font-mono text-xs">
            <div className="flex justify-between py-1.5 border-b border-line">
              <span className="text-faint">Agent</span>
              <Link to={`/app/agents/${action.execution?.agent?.id}`} className="text-accent hover:underline">
                {action.execution?.agent?.name || 'Unknown'}
              </Link>
            </div>
            <div className="flex justify-between py-1.5 border-b border-line">
              <span className="text-faint">Execution</span>
              <Link to={`/app/executions/${action.executionId}`} className="text-accent hover:underline">
                {action.executionId}
              </Link>
            </div>
            <div className="flex justify-between py-1.5 border-b border-line">
              <span className="text-faint">Capability</span>
              <span className="text-fg">{action.capability || 'N/A'}</span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-line">
              <span className="text-faint">Sensitivity / Impact</span>
              <span className="text-fg">{action.sensitivity} / {action.impact}</span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-line">
              <span className="text-faint">Duration</span>
              <span className="text-fg">{action.durationMs !== null && action.durationMs !== undefined ? `${action.durationMs}ms` : 'N/A'}</span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-faint">Timestamp</span>
              <span className="text-muted">{new Date(action.timestamp).toISOString()}</span>
            </div>
          </div>
        </Panel>

        <Panel title="Policy Evaluation & Reasons">
          <div className="space-y-4 font-mono text-xs">
            <div>
              <span className="text-[10px] uppercase text-faint block mb-1">Matched Policies</span>
              {matchedPolicies.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {matchedPolicies.map((p: string, i: number) => (
                    <span key={i} className="px-2 py-0.5 rounded bg-surface-2 border border-line text-fg">
                      {p}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="text-muted">Default contract & baseline evaluation</span>
              )}
            </div>

            <div>
              <span className="text-[10px] uppercase text-faint block mb-1">Evaluation Reasons</span>
              <ul className="space-y-1.5">
                {(action.decision?.reasons || ['No reasons recorded.']).map((r: string, idx: number) => (
                  <li key={idx} className="p-2.5 rounded bg-surface-2/60 border border-line text-fg">
                    {r}
                  </li>
                ))}
              </ul>
            </div>

            {action.errorMessage && (
              <div className="p-3 rounded-lg border border-block/30 bg-block-muted/40 text-block">
                <div className="flex items-center gap-1.5 font-semibold mb-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> Connector Error (Sanitized)
                </div>
                <p className="text-xs break-all">{action.errorMessage}</p>
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* Sanitized Arguments & Result */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel title="Sanitized Action Arguments">
          <pre className="bg-bg border border-line rounded-lg p-4 text-xs font-mono text-muted overflow-x-auto">
            {JSON.stringify(action.payloadMetadata || {}, null, 2)}
          </pre>
        </Panel>

        <Panel title="Execution Result Metadata">
          <pre className="bg-bg border border-line rounded-lg p-4 text-xs font-mono text-muted overflow-x-auto">
            {JSON.stringify(action.resultMetadata || { status: action.status }, null, 2)}
          </pre>
        </Panel>
      </div>
    </div>
  );
}
