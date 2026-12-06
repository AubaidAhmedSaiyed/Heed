import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, Users, Activity, CheckCircle, ShieldAlert, Lock, Pause, Play, Edit2 } from 'lucide-react';
import { api } from '../../lib/api';
import { PageHeader, Metric, Panel, StatusBadge, LoadingState, Button, Modal, Input } from '../../components/ui';

export default function AgentDetail() {
  const { id } = useParams();
  const [data, setData] = useState<any>(null);
  const [actions, setActions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');

  const loadData = () => {
    if (!id) return;
    Promise.all([
      api.getAgent(id),
      api.getAgentActions(id).catch(() => [])
    ])
      .then(([agentData, actionData]) => {
        setData(agentData);
        setActions(actionData);
        setEditName(agentData.name || '');
        setEditDesc(agentData.description || '');
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [id]);

  const handleStatusChange = async (status: 'ACTIVE' | 'PAUSED' | 'DEACTIVATED') => {
    if (!id) return;
    await api.updateAgent(id, { status });
    loadData();
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !editName.trim()) return;
    await api.updateAgent(id, { name: editName.trim(), description: editDesc.trim() });
    setEditOpen(false);
    loadData();
  };

  if (loading || !data) {
    return <LoadingState message="Loading agent details..." />;
  }

  const totalActions = data.metrics?.totalActions || 0;
  const allowPct = totalActions > 0 ? ((data.metrics?.allowed || 0) / totalActions * 100).toFixed(1) : '0.0';
  const blockPct = totalActions > 0 ? ((data.metrics?.blocked || 0) / totalActions * 100).toFixed(1) : '0.0';
  const status = data.status || 'ACTIVE';

  return (
    <div className="p-6 sm:p-8 max-w-7xl mx-auto w-full space-y-6">
      <div>
        <Link to="/app/agents" className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-muted hover:text-fg transition-colors">
          <ArrowLeft className="w-3 h-3" /> Back to Agents
        </Link>
      </div>

      <PageHeader
        title={data.name}
        subtitle={`Agent ID: ${data.id}${data.lastActivityAt ? ` • Last active: ${new Date(data.lastActivityAt).toLocaleString()}` : ''}`}
        icon={Users}
        actions={
          <div className="flex items-center gap-2">
            <span className={`font-mono text-[10px] tracking-wider px-2.5 py-1 rounded border font-bold ${
              status === 'ACTIVE' ? 'border-allow/30 bg-allow-muted text-allow' :
              status === 'PAUSED' ? 'border-ask/30 bg-ask-muted text-ask' :
              'border-block/30 bg-block-muted text-block'
            }`}>{status}</span>
            <Button variant="outline" size="sm" onClick={() => setEditOpen(true)} className="gap-1.5">
              <Edit2 className="w-3.5 h-3.5" /> Edit
            </Button>
            {status === 'ACTIVE' ? (
              <Button variant="outline" size="sm" onClick={() => handleStatusChange('PAUSED')} className="gap-1.5 text-ask">
                <Pause className="w-3.5 h-3.5" /> Pause
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={() => handleStatusChange('ACTIVE')} className="gap-1.5 text-allow">
                <Play className="w-3.5 h-3.5" /> Activate
              </Button>
            )}
          </div>
        }
      />

      {data.description && (
        <p className="text-sm text-muted mb-8 max-w-2xl">{data.description}</p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <Metric label="Total actions" value={data.metrics?.totalActions || 0} icon={Activity} />
        <Metric label="Allowed" value={`${allowPct}%`} color="var(--allow)" icon={CheckCircle} />
        <Metric label="Blocked" value={`${blockPct}%`} color="var(--block)" icon={ShieldAlert} />
        <Metric label="Human asks" value={data.metrics?.askCount || 0} color="var(--ask)" icon={Lock} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
        <Panel title="Capability usage">
          <div className="space-y-1">
            {Object.entries(data.metrics?.capabilityUsage || {}).sort((a: any, b: any) => b[1] - a[1]).map(([cap, count]: any) => (
              <div key={cap} className="flex justify-between items-center py-2 border-b border-line last:border-b-0">
                <span className="font-mono text-xs text-muted">{cap}</span>
                <span className="font-mono text-xs text-fg">{count}</span>
              </div>
            ))}
            {Object.keys(data.metrics?.capabilityUsage || {}).length === 0 && (
              <span className="text-xs text-faint italic font-mono">No capabilities recorded.</span>
            )}
          </div>
        </Panel>

        <Panel title="Systems accessed">
          <div className="space-y-1">
            {Object.entries(data.metrics?.systemUsage || {}).sort((a: any, b: any) => b[1] - a[1]).map(([sys, count]: any) => (
              <div key={sys} className="flex justify-between items-center py-2 border-b border-line last:border-b-0">
                <span className="font-mono text-xs text-muted">{sys}</span>
                <span className="font-mono text-xs text-fg">{count}</span>
              </div>
            ))}
            {Object.keys(data.metrics?.systemUsage || {}).length === 0 && (
              <span className="text-xs text-faint italic font-mono">No systems recorded.</span>
            )}
          </div>
        </Panel>
      </div>

      <Panel title="Recent executions" bodyClassName="p-0 overflow-x-auto">
        <table className="w-full text-left text-xs whitespace-nowrap">
          <thead>
            <tr className="border-b border-line bg-surface-2/40 font-mono text-[10px] tracking-wider uppercase text-faint">
              <th className="px-5 py-3 font-normal">ID</th>
              <th className="px-5 py-3 font-normal">Status</th>
              <th className="px-5 py-3 font-normal">Objective</th>
              <th className="px-5 py-3 font-normal">Actions</th>
            </tr>
          </thead>
          <tbody>
            {(data.executions || []).map((exec: any) => (
              <tr key={exec.id} className="border-b border-line last:border-b-0 hover:bg-surface-2/60 transition-colors">
                <td className="px-5 py-3.5 font-mono">
                  <Link to={`/app/executions/${exec.id}`} className="text-accent hover:underline">
                    {exec.id.split('-')[0]}
                  </Link>
                </td>
                <td className="px-5 py-3.5">
                  <StatusBadge status={exec.status} />
                </td>
                <td className="px-5 py-3.5 text-muted truncate max-w-xs">{exec.objective}</td>
                <td className="px-5 py-3.5 font-mono text-muted">{exec._count?.actions ?? 0}</td>
              </tr>
            ))}
            {(!data.executions || data.executions.length === 0) && (
              <tr><td colSpan={4} className="px-5 py-8 text-center font-mono text-xs text-faint">No executions found.</td></tr>
            )}
          </tbody>
        </table>
      </Panel>
      <Panel title="Recent Action History" bodyClassName="p-0 overflow-x-auto">
        <table className="w-full text-left text-xs whitespace-nowrap">
          <thead>
            <tr className="border-b border-line bg-surface-2/40 font-mono text-[10px] tracking-wider uppercase text-faint">
              <th className="px-5 py-3 font-normal">Timestamp</th>
              <th className="px-5 py-3 font-normal">Action</th>
              <th className="px-5 py-3 font-normal">Resource</th>
              <th className="px-5 py-3 font-normal">Decision</th>
              <th className="px-5 py-3 font-normal">Status</th>
            </tr>
          </thead>
          <tbody>
            {actions.slice(0, 15).map((act: any) => (
              <tr key={act.id} className="border-b border-line last:border-b-0 hover:bg-surface-2/60 transition-colors">
                <td className="px-5 py-3 font-mono text-muted">{new Date(act.timestamp).toLocaleString()}</td>
                <td className="px-5 py-3 font-mono">
                  <Link to={`/app/actions/${act.id}`} className="text-accent hover:underline">
                    {act.system}.{act.operation}
                  </Link>
                </td>
                <td className="px-5 py-3 font-mono text-muted max-w-xs truncate">{act.resource}</td>
                <td className="px-5 py-3"><StatusBadge status={act.decision?.decision || act.status} /></td>
                <td className="px-5 py-3 font-mono text-muted">{act.status}</td>
              </tr>
            ))}
            {actions.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-8 text-center font-mono text-xs text-faint">No actions recorded yet.</td></tr>
            )}
          </tbody>
        </table>
      </Panel>

      <Modal isOpen={editOpen} onClose={() => setEditOpen(false)} title="Edit Agent">
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <Input label="Agent Name" value={editName} onChange={(e) => setEditName(e.target.value)} required />
          <Input label="Description" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="submit">Save Changes</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
