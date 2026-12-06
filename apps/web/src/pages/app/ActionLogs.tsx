import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Search, Filter, ArrowUpRight, ChevronLeft, ChevronRight, AlertCircle } from 'lucide-react';
import { api } from '../../lib/api';
import {
  PageHeader,
  StatusBadge,
  EmptyState,
  LoadingState,
  Panel,
  Button,
} from '../../components/ui';

export default function ActionLogs() {
  const [data, setData] = useState<{ items: any[]; total: number; page: number; totalPages: number }>({
    items: [],
    total: 0,
    page: 1,
    totalPages: 1,
  });
  const [agents, setAgents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [decision, setDecision] = useState('');
  const [agentId, setAgentId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    api.getAgents().then(setAgents).catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    api
      .getActions({
        search: search || undefined,
        decision: decision || undefined,
        agentId: agentId || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        page,
        limit: 20,
      })
      .then((res) => {
        setData(res);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [search, decision, agentId, fromDate, toDate, page]);

  const clearFilters = () => {
    setSearch('');
    setDecision('');
    setAgentId('');
    setFromDate('');
    setToDate('');
    setPage(1);
  };

  return (
    <div className="p-6 sm:p-8 max-w-7xl mx-auto w-full space-y-6">
      <PageHeader
        title="Action Logs & Observability"
        subtitle="Inspect every intercepted agent action, matched policy, decision, duration, and execution outcome."
        icon={Activity}
      />

      {/* Filter Bar */}
      <div className="bg-surface border border-line rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
        <div className="lg:col-span-2">
          <label className="block text-[10px] font-mono uppercase tracking-wider text-faint mb-1">Search</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
            <input
              type="text"
              placeholder="Operation, resource, capability..."
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              className="w-full bg-bg border border-line pl-8 pr-3 py-1.5 rounded-md text-xs font-mono text-fg placeholder:text-faint focus:outline-none focus:border-accent"
            />
          </div>
        </div>

        <div>
          <label className="block text-[10px] font-mono uppercase tracking-wider text-faint mb-1">Decision</label>
          <select
            value={decision}
            onChange={(e) => { setDecision(e.target.value); setPage(1); }}
            className="w-full bg-bg border border-line px-2.5 py-1.5 rounded-md text-xs font-mono text-fg focus:outline-none focus:border-accent"
          >
            <option value="">All Decisions</option>
            <option value="ALLOW">ALLOW</option>
            <option value="BLOCK">BLOCK</option>
            <option value="ASK">ASK</option>
            <option value="BOUND_APPROVAL">BOUND_APPROVAL</option>
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-mono uppercase tracking-wider text-faint mb-1">Agent</label>
          <select
            value={agentId}
            onChange={(e) => { setAgentId(e.target.value); setPage(1); }}
            className="w-full bg-bg border border-line px-2.5 py-1.5 rounded-md text-xs font-mono text-fg focus:outline-none focus:border-accent"
          >
            <option value="">All Agents</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-mono uppercase tracking-wider text-faint mb-1">From Date</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => { setFromDate(e.target.value); setPage(1); }}
            className="w-full bg-bg border border-line px-2.5 py-1.5 rounded-md text-xs font-mono text-fg focus:outline-none focus:border-accent"
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1">
            <label className="block text-[10px] font-mono uppercase tracking-wider text-faint mb-1">To Date</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => { setToDate(e.target.value); setPage(1); }}
              className="w-full bg-bg border border-line px-2.5 py-1.5 rounded-md text-xs font-mono text-fg focus:outline-none focus:border-accent"
            />
          </div>
          {(search || decision || agentId || fromDate || toDate) && (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="mt-4 text-xs">
              Reset
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <LoadingState message="Loading action logs..." className="py-20" />
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={Activity}
          title="No action logs found."
          description="Try clearing your filters or run an agent action through the HEED SDK."
          actionText="View SDK Quickstart"
          actionHref="/docs/quickstart"
          className="my-12"
        />
      ) : (
        <>
          <Panel bodyClassName="p-0 overflow-x-auto">
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead>
                <tr className="border-b border-line bg-surface-2/40 font-mono text-[10px] tracking-wider uppercase text-faint">
                  <th className="px-4 py-3 font-normal">Timestamp</th>
                  <th className="px-4 py-3 font-normal">Agent</th>
                  <th className="px-4 py-3 font-normal">Action / Connector</th>
                  <th className="px-4 py-3 font-normal">Resource</th>
                  <th className="px-4 py-3 font-normal">Decision</th>
                  <th className="px-4 py-3 font-normal">Status</th>
                  <th className="px-4 py-3 font-normal">Duration</th>
                  <th className="px-4 py-3 font-normal text-right">Detail</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => {
                  const matched = Array.isArray(item.decision?.matchedPolicies) ? item.decision.matchedPolicies : [];
                  return (
                    <tr key={item.id} className="border-b border-line last:border-b-0 hover:bg-surface-2/50 transition-colors">
                      <td className="px-4 py-3 font-mono text-muted">
                        {new Date(item.timestamp).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 font-medium text-fg">
                        {item.execution?.agent?.name || 'Unknown'}
                      </td>
                      <td className="px-4 py-3 font-mono">
                        <div className="text-fg font-medium">{item.system}.{item.operation}</div>
                        <div className="text-[10px] text-faint">
                          {item.capability || 'no-capability'}
                          {matched.length > 0 && ` • ${matched[0]}`}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-muted max-w-[200px] truncate" title={item.resource}>
                        {item.resource}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={item.decision?.decision || item.status} />
                      </td>
                      <td className="px-4 py-3 font-mono">
                        <div className="flex items-center gap-1.5">
                          <span className={item.status === 'FAILED' ? 'text-block font-semibold' : 'text-muted'}>
                            {item.status}
                          </span>
                          {item.errorMessage && (
                            <span title={item.errorMessage}>
                              <AlertCircle className="w-3.5 h-3.5 text-block" />
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-muted">
                        {item.durationMs !== null && item.durationMs !== undefined ? `${item.durationMs}ms` : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          to={`/app/actions/${item.id}`}
                          className="inline-flex items-center gap-1 text-accent hover:underline font-mono text-xs"
                        >
                          Inspect <ArrowUpRight className="w-3 h-3" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>

          {/* Pagination */}
          <div className="flex items-center justify-between text-xs font-mono text-muted">
            <span>
              Showing page {data.page} of {data.totalPages} ({data.total} total actions)
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                className="gap-1"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
