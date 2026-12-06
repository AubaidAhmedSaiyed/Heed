import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Users, Activity, Plus } from 'lucide-react';
import { api } from '../../lib/api';
import { PageHeader, EmptyState, LoadingState, Panel, Button, Modal, Input } from '../../components/ui';

export default function AgentsList() {
  const [agents, setAgents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchAgents = () => {
    setLoading(true);
    api.getAgents()
      .then(d => {
        setAgents(d);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  useEffect(() => {
    fetchAgents();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createAgent({ name: name.trim(), description: description.trim() || undefined });
      setName('');
      setDescription('');
      setModalOpen(false);
      fetchAgents();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <LoadingState message="Loading agents..." />;
  }

  return (
    <div className="p-6 sm:p-8 max-w-7xl mx-auto w-full">
      <PageHeader
        title="Registered Agents"
        subtitle="External autonomous entities integrated with the HEED SDK runtime."
        icon={Users}
        actions={
          <Button onClick={() => setModalOpen(true)} size="sm" className="gap-1.5">
            <Plus className="w-4 h-4" /> Register Agent
          </Button>
        }
      />

      {agents.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No agents registered."
          description="Register an existing agent to obtain an identity for the SDK."
          actionText="Register Agent"
          onAction={() => setModalOpen(true)}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {agents.map(agent => {
            const status = agent.status || 'ACTIVE';
            const statusCls =
              status === 'ACTIVE'
                ? 'border-allow/30 bg-allow-muted text-allow'
                : status === 'PAUSED'
                ? 'border-ask/30 bg-ask-muted text-ask'
                : 'border-block/30 bg-block-muted text-block';
            return (
              <Link key={agent.id} to={`/app/agents/${agent.id}`} className="block group">
                <Panel className="h-full hover:border-line-strong transition-colors cursor-pointer group-hover:bg-surface-2/30">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded bg-surface-2 flex items-center justify-center border border-line shrink-0">
                        <Users className="w-5 h-5 text-muted" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-medium text-fg truncate">{agent.name}</h3>
                        <p className="font-mono text-[10px] text-faint mt-0.5 truncate">{agent.id}</p>
                      </div>
                    </div>
                    <span className={`font-mono text-[10px] px-2 py-0.5 rounded border shrink-0 ${statusCls}`}>
                      {status}
                    </span>
                  </div>
                  
                  <p className="text-sm text-muted mb-6 line-clamp-2 min-h-[40px]">
                    {agent.description || "No description provided."}
                  </p>
                  
                  <div className="border-t border-line pt-4 flex items-center justify-between">
                    <span className="font-mono text-[9px] uppercase tracking-wider text-faint">
                      Total Executions
                    </span>
                    <div className="flex items-center gap-1.5 font-mono text-xs text-fg">
                      <Activity className="w-3.5 h-3.5 text-muted" />
                      {agent._count?.executions ?? 0}
                    </div>
                  </div>
                </Panel>
              </Link>
            );
          })}
        </div>
      )}

      <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} title="Register New Agent">
        <form onSubmit={handleCreate} className="space-y-4">
          {error && <div className="p-3 rounded bg-block-muted text-block text-xs font-mono">{error}</div>}
          <Input
            label="Agent Name"
            placeholder="e.g. support-triage-agent"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Input
            label="Description (Optional)"
            placeholder="e.g. Triages PostgreSQL support tickets via Ollama"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>{submitting ? 'Registering...' : 'Register Agent'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
