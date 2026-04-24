import {
  Activity,
  Bot,
  CheckCircle2,
  Database,
  KeyRound,
  Layers3,
  ListChecks,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Workflow
} from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { DEFAULT_AGENT_SYSTEM_PROMPT } from "@agentic/core";

type Session = {
  user: { id: string; email: string };
  workspaceId: string;
  role: string;
  permissions: string[];
};

type Agent = {
  id: string;
  name: string;
  description: string;
  status: string;
  updated_at: string;
};

type Run = {
  id: string;
  agent_id: string;
  agent_name?: string;
  trigger: string;
  status: string;
  input_summary: string;
  output_summary?: string;
  error_message?: string;
  created_at: string;
};

const nav = [
  ["overview", Activity],
  ["agents", Bot],
  ["runs", Workflow],
  ["approvals", CheckCircle2],
  ["skills", Sparkles],
  ["memory", Database],
  ["messaging", MessageSquare],
  ["usage", Layers3],
  ["security", ShieldCheck],
  ["settings", Settings]
] as const;

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [active, setActive] = useState<(typeof nav)[number][0]>("overview");
  const [overview, setOverview] = useState<Record<string, number>>({});
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [skills, setSkills] = useState<Record<string, unknown>[]>([]);
  const [memory, setMemory] = useState<Record<string, unknown>[]>([]);
  const [approvals, setApprovals] = useState<Record<string, unknown>[]>([]);
  const [messages, setMessages] = useState<Record<string, unknown>[]>([]);
  const [usage, setUsage] = useState<Record<string, unknown>[]>([]);
  const [error, setError] = useState<string | null>(null);
  const workspaceId = session?.workspaceId;

  async function refresh() {
    try {
      setError(null);
      const nextSession = await getJson<Session>("/api/auth/session");
      setSession(nextSession);
      const id = nextSession.workspaceId;
      const [overviewData, agentData, runData, skillData, memoryData, approvalData, messageData, usageData] = await Promise.all([
        getJson<{ agents: number; runs: number; failedRuns: number; installedSkills: number; messages: number; pendingApprovals: number }>(`/api/workspaces/${id}/overview`),
        getJson<{ agents: Agent[] }>(`/api/workspaces/${id}/agents`),
        getJson<{ runs: Run[] }>(`/api/workspaces/${id}/runs`),
        getJson<{ skills: Record<string, unknown>[] }>(`/api/workspaces/${id}/skills`),
        getJson<{ memory: Record<string, unknown>[] }>(`/api/workspaces/${id}/memory`),
        getJson<{ approvals: Record<string, unknown>[] }>(`/api/workspaces/${id}/approvals`),
        getJson<{ messages: Record<string, unknown>[] }>(`/api/workspaces/${id}/messages`),
        getJson<{ usage: Record<string, unknown>[] }>(`/api/workspaces/${id}/usage`)
      ]);
      setOverview(overviewData);
      setAgents(agentData.agents);
      setRuns(runData.runs);
      setSkills(skillData.skills);
      setMemory(memoryData.memory);
      setApprovals(approvalData.approvals);
      setMessages(messageData.messages);
      setUsage(usageData.usage);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(interval);
  }, []);

  const selectedRun = runs[0];

  return (
    <main className="min-h-screen">
      <header className="border-b border-border bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md bg-foreground text-background">
              <Bot size={18} />
            </div>
            <div>
              <h1 className="text-base font-semibold">Agentic Control Center</h1>
              <p className="text-sm text-slate-500">{session?.user.email ?? "Loading session"}</p>
            </div>
          </div>
          <button className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-white px-3 text-sm" onClick={() => void refresh()}>
            <RefreshCw size={15} />
            Refresh
          </button>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl grid-cols-[220px_1fr] gap-6 px-6 py-6 max-lg:grid-cols-1">
        <aside className="space-y-1">
          {nav.map(([item, Icon]) => (
            <button
              key={item}
              className={`flex h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm capitalize ${active === item ? "bg-foreground text-background" : "text-slate-600 hover:bg-muted"}`}
              onClick={() => setActive(item)}
            >
              <Icon size={16} />
              {item}
            </button>
          ))}
        </aside>

        <section className="space-y-6">
          {error ? <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
          {active === "overview" ? <Overview overview={overview} runs={runs} /> : null}
          {active === "agents" && workspaceId ? <Agents workspaceId={workspaceId} agents={agents} onChanged={refresh} /> : null}
          {active === "runs" && workspaceId ? <Runs workspaceId={workspaceId} runs={runs} selectedRun={selectedRun} onChanged={refresh} /> : null}
          {active === "approvals" && workspaceId ? <RecordList title="Human Approvals" rows={approvals} actions={["approve", "deny"]} workspaceId={workspaceId} onChanged={refresh} /> : null}
          {active === "skills" && workspaceId ? <Skills workspaceId={workspaceId} skills={skills} onChanged={refresh} /> : null}
          {active === "memory" ? <RecordList title="Memory Viewer" rows={memory} /> : null}
          {active === "messaging" ? <RecordList title="Messaging Activity" rows={messages} /> : null}
          {active === "usage" ? <RecordList title="Usage And Cost Analytics" rows={usage} /> : null}
          {active === "security" ? <PolicyPanel /> : null}
          {active === "settings" ? <SettingsPanel /> : null}
        </section>
      </div>
    </main>
  );
}

function Overview({ overview, runs }: { overview: Record<string, number>; runs: Run[] }) {
  const cards = [
    ["Total agents", overview.agents ?? 0, Bot],
    ["Active runs", runs.filter(run => run.status === "running" || run.status === "queued").length, PlayCircle],
    ["Failed runs", overview.failedRuns ?? 0, PauseCircle],
    ["Installed skills", overview.installedSkills ?? 0, Sparkles],
    ["Messages", overview.messages ?? 0, MessageSquare],
    ["Pending approvals", overview.pendingApprovals ?? 0, CheckCircle2]
  ] as const;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-normal">Overview</h2>
        <p className="mt-1 text-sm text-slate-500">Operational status for agents, runs, skills, messaging, approvals, and cost signals.</p>
      </div>
      <div className="grid grid-cols-3 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        {cards.map(([label, value, Icon]) => (
          <div key={label} className="rounded-md border border-border bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-slate-500">{label}</span>
              <Icon size={16} className="text-slate-500" />
            </div>
            <div className="mt-3 text-3xl font-semibold">{value}</div>
          </div>
        ))}
      </div>
      <RunTable runs={runs.slice(0, 8)} />
    </div>
  );
}

function Agents({ workspaceId, agents, onChanged }: { workspaceId: string; agents: Agent[]; onChanged: () => Promise<void> }) {
  async function createAgent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const systemPrompt = String(form.get("systemPrompt") ?? "").trim() || DEFAULT_AGENT_SYSTEM_PROMPT;
    await postJson(`/api/workspaces/${workspaceId}/agents`, {
      name: form.get("name"),
      description: form.get("description"),
      role: form.get("role"),
      instructions: form.get("instructions"),
      systemPrompt,
      permissions: ["agent.run"]
    });
    event.currentTarget.reset();
    await onChanged();
  }

  return (
    <div className="grid grid-cols-[1fr_340px] gap-6 max-xl:grid-cols-1">
      <section className="space-y-3">
        <PanelTitle title="Agent List" subtitle="Create, pause, resume, archive, inspect, and run configured agents." />
        {agents.map(agent => (
          <div key={agent.id} className="rounded-md border border-border bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-medium">{agent.name}</h3>
                <p className="mt-1 text-sm text-slate-500">{agent.description || "No description"}</p>
              </div>
              <span className="rounded-md bg-muted px-2 py-1 text-xs">{agent.status}</span>
            </div>
            <RunAgent workspaceId={workspaceId} agentId={agent.id} onChanged={onChanged} />
          </div>
        ))}
      </section>
      <form className="space-y-3 rounded-md border border-border bg-white p-4" onSubmit={createAgent}>
        <h3 className="font-medium">Create Agent</h3>
        <Input name="name" placeholder="Research Operator" required />
        <Input name="description" placeholder="Monitors sources and prepares summaries" />
        <Input name="role" placeholder="Autonomous research assistant" />
        <textarea name="instructions" className="min-h-28 w-full rounded-md border border-border p-3 text-sm" placeholder="Instructions and operating policy" />
        <textarea name="systemPrompt" className="min-h-40 w-full rounded-md border border-border p-3 text-sm" defaultValue={DEFAULT_AGENT_SYSTEM_PROMPT} />
        <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
          <Bot size={16} />
          Create
        </button>
      </form>
    </div>
  );
}

function RunAgent({ workspaceId, agentId, onChanged }: { workspaceId: string; agentId: string; onChanged: () => Promise<void> }) {
  const [input, setInput] = useState("");
  async function run() {
    if (!input.trim()) return;
    await postJson(`/api/workspaces/${workspaceId}/agents/${agentId}/runs`, { input, trigger: "manual", metadata: {} });
    setInput("");
    await onChanged();
  }
  return (
    <div className="mt-4 flex gap-2 max-sm:flex-col">
      <input className="h-10 min-w-0 flex-1 rounded-md border border-border px-3 text-sm" value={input} onChange={event => setInput(event.target.value)} placeholder="Run this agent..." />
      <button className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background" onClick={() => void run()}>
        <PlayCircle size={16} />
        Run
      </button>
    </div>
  );
}

function Runs({ workspaceId, runs, selectedRun, onChanged }: { workspaceId: string; runs: Run[]; selectedRun?: Run; onChanged: () => Promise<void> }) {
  async function cancel(runId: string) {
    await postJson(`/api/workspaces/${workspaceId}/runs/${runId}/cancel`, {});
    await onChanged();
  }

  return (
    <div className="space-y-6">
      <PanelTitle title="Run Monitor" subtitle="Queued, active, completed, failed, cancelled, retried, and approval-waiting runs." />
      <RunTable runs={runs} onCancel={cancel} />
      {selectedRun ? (
        <div className="rounded-md border border-border bg-white p-4">
          <h3 className="font-medium">Latest Run Inspection</h3>
          <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-slate-950 p-4 text-xs text-slate-100">{JSON.stringify(selectedRun, null, 2)}</pre>
        </div>
      ) : null}
    </div>
  );
}

function Skills({ workspaceId, skills, onChanged }: { workspaceId: string; skills: Record<string, unknown>[]; onChanged: () => Promise<void> }) {
  async function createSkill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await postJson(`/api/workspaces/${workspaceId}/skills`, {
      name: form.get("name"),
      slug: form.get("slug"),
      description: form.get("description"),
      runtimeType: form.get("runtimeType"),
      instructions: form.get("instructions"),
      permissions: []
    });
    event.currentTarget.reset();
    await onChanged();
  }

  return (
    <div className="grid grid-cols-[1fr_340px] gap-6 max-xl:grid-cols-1">
      <RecordList title="Skills Registry" rows={skills} />
      <form className="space-y-3 rounded-md border border-border bg-white p-4" onSubmit={createSkill}>
        <h3 className="font-medium">Install Skill</h3>
        <Input name="name" placeholder="Document Summarizer" required />
        <Input name="slug" placeholder="document-summarizer" required />
        <Input name="description" placeholder="Summarizes uploaded documents" />
        <select name="runtimeType" className="h-10 w-full rounded-md border border-border px-3 text-sm" defaultValue="prompt">
          <option value="prompt">Prompt</option>
          <option value="http">HTTP</option>
          <option value="remote-mcp">Remote MCP</option>
          <option value="workflow-template">Workflow Template</option>
          <option value="task-template">Task Template</option>
          <option value="worker-function">Worker Function</option>
        </select>
        <textarea name="instructions" className="min-h-28 w-full rounded-md border border-border p-3 text-sm" placeholder="Skill instructions" />
        <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
          <Sparkles size={16} />
          Install
        </button>
      </form>
    </div>
  );
}

function RunTable({ runs, onCancel }: { runs: Run[]; onCancel?: (runId: string) => Promise<void> }) {
  return (
    <div className="overflow-hidden rounded-md border border-border bg-white">
      <div className="table-grid border-b border-border bg-muted px-4 py-2 text-xs font-medium uppercase text-slate-500">
        <div>Run</div>
        <div>Status</div>
        <div>Trigger</div>
        <div>Action</div>
      </div>
      {runs.length === 0 ? <div className="p-4 text-sm text-slate-500">No runs yet.</div> : null}
      {runs.map(run => (
        <div key={run.id} className="table-grid items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0">
          <div className="min-w-0">
            <div className="truncate font-medium">{run.agent_name ?? run.agent_id}</div>
            <div className="truncate text-slate-500">{run.input_summary}</div>
          </div>
          <div><Status value={run.status} /></div>
          <div className="text-slate-500">{run.trigger}</div>
          <div>
            {onCancel && ["queued", "running", "approval_waiting"].includes(run.status) ? (
              <button className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs" onClick={() => void onCancel(run.id)}>
                <PauseCircle size={14} />
                Cancel
              </button>
            ) : <span className="text-xs text-slate-400">Inspect</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function RecordList({ title, rows, actions, workspaceId, onChanged }: { title: string; rows: Record<string, unknown>[]; actions?: string[]; workspaceId?: string; onChanged?: () => Promise<void> }) {
  async function decide(row: Record<string, unknown>, action: "approve" | "deny") {
    if (!workspaceId || !onChanged || typeof row.id !== "string") return;
    await postJson(`/api/workspaces/${workspaceId}/approvals/${row.id}/${action}`, {});
    await onChanged();
  }

  return (
    <div className="space-y-3">
      <PanelTitle title={title} subtitle={`${rows.length} records`} />
      <div className="space-y-2">
        {rows.length === 0 ? <div className="rounded-md border border-border bg-white p-4 text-sm text-slate-500">No records yet.</div> : null}
        {rows.map((row, index) => (
          <div key={String(row.id ?? index)} className="rounded-md border border-border bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs text-slate-700">{JSON.stringify(row, null, 2)}</pre>
              {actions ? (
                <div className="flex shrink-0 gap-2">
                  <button className="rounded-md bg-foreground px-2 py-1 text-xs text-background" onClick={() => void decide(row, "approve")}>Approve</button>
                  <button className="rounded-md border border-border px-2 py-1 text-xs" onClick={() => void decide(row, "deny")}>Deny</button>
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function PolicyPanel() {
  const policies = [
    "Cloudflare Access protects the admin interface.",
    "Workspace RBAC gates every API action.",
    "Tools, skills, channels, domains, providers, memory, budget, and runtime scopes are explicit.",
    "Approval gates pause sensitive actions before execution.",
    "External memory and retrieved documents enter prompts as untrusted context."
  ];
  return <StaticPanel title="Security And Permissions" icon={ShieldCheck} items={policies} />;
}

function SettingsPanel() {
  const settings = [
    "Default model provider and per-agent overrides.",
    "Rate limits per workspace, user, agent, skill, tool, route, and platform.",
    "Retention policies for memory, traces, messages, logs, files, and artifacts.",
    "Provider credentials via Wrangler secrets or Cloudflare Secrets Store.",
    "D1 export and R2 lifecycle policies for backup and recovery."
  ];
  return <StaticPanel title="System Settings" icon={Settings} items={settings} />;
}

function StaticPanel({ title, icon: Icon, items }: { title: string; icon: typeof Settings; items: string[] }) {
  return (
    <div className="rounded-md border border-border bg-white p-5">
      <div className="flex items-center gap-2">
        <Icon size={18} />
        <h2 className="text-lg font-semibold">{title}</h2>
      </div>
      <div className="mt-4 grid gap-2">
        {items.map(item => <div key={item} className="rounded-md bg-muted p-3 text-sm text-slate-700">{item}</div>)}
      </div>
    </div>
  );
}

function PanelTitle({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
      </div>
      <div className="hidden h-9 items-center gap-2 rounded-md border border-border bg-white px-3 text-sm text-slate-500 sm:flex">
        <Search size={15} />
        Filter
      </div>
    </div>
  );
}

function Status({ value }: { value: string }) {
  const className = useMemo(() => {
    if (value === "completed") return "bg-emerald-50 text-emerald-700 border-emerald-200";
    if (value === "failed") return "bg-red-50 text-red-700 border-red-200";
    if (value === "running") return "bg-blue-50 text-blue-700 border-blue-200";
    if (value === "approval_waiting") return "bg-amber-50 text-amber-700 border-amber-200";
    return "bg-slate-50 text-slate-700 border-slate-200";
  }, [value]);
  return <span className={`inline-flex rounded-md border px-2 py-1 text-xs ${className}`}>{value}</span>;
}

function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className="h-10 w-full rounded-md border border-border px-3 text-sm" />;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(apiUrl(url));
  return readJson<T>(response, url);
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(apiUrl(url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return readJson<T>(response, url);
}

function apiUrl(path: string): string {
  const base = import.meta.env.VITE_API_BASE_URL as string | undefined;
  if (!base) return path;
  return `${base.replace(/\/$/, "")}${path}`;
}

async function readJson<T>(response: Response, url: string): Promise<T> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok) {
    const body = contentType.includes("application/json") ? await response.text() : await response.text();
    throw new Error(`${url} failed with ${response.status}${body ? `: ${body.slice(0, 240)}` : ""}`);
  }
  if (!contentType.includes("application/json")) {
    const text = await response.text();
    if (text.trimStart().startsWith("<!doctype") || text.includes("<html")) {
      throw new Error(
        `API request ${url} returned HTML instead of JSON. The admin build is likely missing a correct VITE_API_BASE_URL and is calling the Pages origin.`,
      );
    }
    throw new Error(`API request ${url} returned ${contentType || "unknown content type"} instead of JSON.`);
  }
  return response.json() as Promise<T>;
}
