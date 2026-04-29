import {
  Activity,
  Bot,
  CheckCircle2,
  CalendarClock,
  Database,
  Bell,
  KeyRound,
  Layers3,
  ListChecks,
  Link2,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink2,
  Wrench,
  Workflow,
} from "lucide-react";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AGENT_MODEL_NAME_OPTIONS,
  DEFAULT_AGENT_MODEL_NAME,
  DEFAULT_AGENT_MODEL_PROVIDER,
  DEFAULT_AGENT_SYSTEM_PROMPT,
  DEFAULT_PROJECT_TIMEZONE,
} from "@agentic/core";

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
  model_name?: string;
  model_provider?: string;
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

type TaskItem = {
  id: string;
  title: string;
  status: string;
  due_at?: string;
  priority?: number;
  agent_id?: string;
  agent_name?: string;
  run_id?: string;
  payload?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

type ScheduleItem = {
  id: string;
  name: string;
  cron: string;
  timezone: string;
  enabled: number;
  next_run_at?: string;
  agent_id?: string;
  agent_name?: string;
  payload?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

type ToolItem = {
  id: string;
  slug: string;
  name: string;
  type: "http" | "remote-mcp" | "web-search";
  config: Record<string, unknown>;
  permissions: string[];
  updated_at: string;
};

type AgentToolItem = {
  binding_id: string;
  enabled: number;
  tool_id: string;
  slug: string;
  name: string;
  type: "http" | "remote-mcp" | "web-search";
  config: Record<string, unknown>;
  toolPermissions: string[];
  bindingPermissions: string[];
};

type Toast = {
  id: string;
  message: string;
};

const nav = [
  ["overview", Activity],
  ["agents", Bot],
  ["runs", Workflow],
  ["tasks", Bell],
  ["schedules", CalendarClock],
  ["approvals", CheckCircle2],
  ["skills", Sparkles],
  ["tools", Wrench],
  ["memory", Database],
  ["messaging", MessageSquare],
  ["usage", Layers3],
  ["security", ShieldCheck],
  ["settings", Settings],
] as const;

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [active, setActive] = useState<(typeof nav)[number][0]>("overview");
  const [overview, setOverview] = useState<Record<string, number>>({});
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [skills, setSkills] = useState<Record<string, unknown>[]>([]);
  const [memory, setMemory] = useState<Record<string, unknown>[]>([]);
  const [approvals, setApprovals] = useState<Record<string, unknown>[]>([]);
  const [messages, setMessages] = useState<Record<string, unknown>[]>([]);
  const [usage, setUsage] = useState<Record<string, unknown>[]>([]);
  const [deadLetter, setDeadLetter] = useState<Record<string, unknown>[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastTimers = useRef<number[]>([]);
  const workspaceId = session?.workspaceId;

  useEffect(
    () => () => {
      for (const timer of toastTimers.current) {
        window.clearTimeout(timer);
      }
      toastTimers.current = [];
    },
    [],
  );

  async function refresh(): Promise<boolean> {
    try {
      setError(null);
      const nextSession = await getJson<Session>("/api/auth/session");
      setSession(nextSession);
      const id = nextSession.workspaceId;
      const [
        overviewData,
        agentData,
        runData,
        taskData,
        scheduleData,
        skillData,
        memoryData,
        approvalData,
        messageData,
        usageData,
        deadLetterData,
      ] = await Promise.all([
        getJson<{
          agents: number;
          runs: number;
          failedRuns: number;
          installedSkills: number;
          messages: number;
          pendingApprovals: number;
          tasks: number;
          schedules: number;
        }>(`/api/workspaces/${id}/overview`),
        getJson<{ agents: Agent[] }>(`/api/workspaces/${id}/agents`),
        getJson<{ runs: Run[] }>(`/api/workspaces/${id}/runs`),
        getJson<{ tasks: TaskItem[] }>(`/api/workspaces/${id}/tasks`),
        getJson<{ schedules: ScheduleItem[] }>(
          `/api/workspaces/${id}/schedules`,
        ),
        getJson<{ skills: Record<string, unknown>[] }>(
          `/api/workspaces/${id}/skills`,
        ),
        getJson<{ memory: Record<string, unknown>[] }>(
          `/api/workspaces/${id}/memory`,
        ),
        getJson<{ approvals: Record<string, unknown>[] }>(
          `/api/workspaces/${id}/approvals`,
        ),
        getJson<{ messages: Record<string, unknown>[] }>(
          `/api/workspaces/${id}/messages`,
        ),
        getJson<{ usage: Record<string, unknown>[] }>(
          `/api/workspaces/${id}/usage`,
        ),
        getJson<{ queueJobs: Record<string, unknown>[] }>(
          `/api/workspaces/${id}/queue/dead-letter`,
        ),
      ]);
      setOverview(overviewData);
      setAgents(agentData.agents);
      setRuns(runData.runs);
      setTasks(taskData.tasks);
      setSchedules(scheduleData.schedules);
      setSkills(skillData.skills);
      setMemory(memoryData.memory);
      setApprovals(approvalData.approvals);
      setMessages(messageData.messages);
      setUsage(usageData.usage);
      setDeadLetter(deadLetterData.queueJobs);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  function notifySuccess(message: string) {
    const id = crypto.randomUUID();
    setToasts((current) => [...current, { id, message }].slice(-3));
    const timer = window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
      toastTimers.current = toastTimers.current.filter((value) => value !== timer);
    }, 2800);
    toastTimers.current.push(timer);
  }

  async function refreshWithToast(message: string) {
    const refreshed = await refresh();
    if (refreshed) {
      notifySuccess(message);
    }
  }

  useEffect(() => {
    void refresh();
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
              <h1 className="text-base font-semibold">Flare Control Center</h1>
              <p className="text-sm text-slate-500">
                {session?.user.email ?? "Loading session"}
              </p>
            </div>
          </div>
          <button
            className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-white px-3 text-sm"
            onClick={() => void refresh()}
          >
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

        <section className="min-w-0 space-y-6">
          {error ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          ) : null}
          {active === "overview" ? (
            <Overview overview={overview} runs={runs} />
          ) : null}
          {active === "agents" && workspaceId ? (
            <Agents
              workspaceId={workspaceId}
              agents={agents}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "runs" && workspaceId ? (
            <Runs
              workspaceId={workspaceId}
              runs={runs}
              selectedRun={selectedRun}
              deadLetter={deadLetter}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "tasks" && workspaceId ? (
            <TasksPanel
              workspaceId={workspaceId}
              tasks={tasks}
              agents={agents}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "schedules" && workspaceId ? (
            <SchedulesPanel
              workspaceId={workspaceId}
              schedules={schedules}
              agents={agents}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "approvals" && workspaceId ? (
            <RecordList
              title="Human Approvals"
              rows={approvals}
              actions={["approve", "deny"]}
              workspaceId={workspaceId}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "skills" && workspaceId ? (
            <Skills
              workspaceId={workspaceId}
              skills={skills}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "tools" && workspaceId ? (
            <Tools
              workspaceId={workspaceId}
              agents={agents}
              onMutated={refreshWithToast}
              onChanged={refresh}
            />
          ) : null}
          {active === "memory" ? (
            <RecordList title="Memory Viewer" rows={memory} />
          ) : null}
          {active === "messaging" ? (
            <RecordList title="Messaging Activity" rows={messages} />
          ) : null}
          {active === "usage" ? (
            <RecordList title="Usage And Cost Analytics" rows={usage} />
          ) : null}
          {active === "security" ? <PolicyPanel /> : null}
          {active === "settings" ? <SettingsPanel /> : null}
        </section>
      </div>

      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 top-4 z-50 flex w-[320px] max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 shadow-lg shadow-emerald-100/60"
          >
            <div className="flex items-start gap-2">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
              <span>{toast.message}</span>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}

function Overview({
  overview,
  runs,
}: {
  overview: Record<string, number>;
  runs: Run[];
}) {
  const cards = [
    ["Total agents", overview.agents ?? 0, Bot],
    [
      "Active runs",
      runs.filter((run) => run.status === "running" || run.status === "queued")
        .length,
      PlayCircle,
    ],
    ["Failed runs", overview.failedRuns ?? 0, PauseCircle],
    ["Installed skills", overview.installedSkills ?? 0, Sparkles],
    ["Tasks", overview.tasks ?? 0, Bell],
    ["Schedules", overview.schedules ?? 0, CalendarClock],
    ["Messages", overview.messages ?? 0, MessageSquare],
    ["Pending approvals", overview.pendingApprovals ?? 0, CheckCircle2],
  ] as const;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-normal">Overview</h2>
        <p className="mt-1 text-sm text-slate-500">
          Operational status for agents, runs, skills, messaging, approvals, and
          cost signals.
        </p>
      </div>
      <div className="grid grid-cols-3 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        {cards.map(([label, value, Icon]) => (
          <div
            key={label}
            className="rounded-md border border-border bg-white p-4"
          >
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

function Agents({
  workspaceId,
  agents,
  onMutated,
  onChanged,
}: {
  workspaceId: string;
  agents: Agent[];
  onMutated: (message: string) => Promise<void>;
  onChanged: () => Promise<boolean>;
}) {
  async function createAgent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const systemPrompt =
      String(form.get("systemPrompt") ?? "").trim() ||
      DEFAULT_AGENT_SYSTEM_PROMPT;
    await postJson(`/api/workspaces/${workspaceId}/agents`, {
      name: form.get("name"),
      description: form.get("description"),
      role: form.get("role"),
      instructions: form.get("instructions"),
      systemPrompt,
      modelProvider: form.get("modelProvider"),
      modelName: form.get("modelName"),
      permissions: ["agent.run"],
    });
    event.currentTarget.reset();
    await onMutated("Agent created");
  }

  async function updateAgentModel(agentId: string, modelName: string) {
    await patchJson(`/api/workspaces/${workspaceId}/agents/${agentId}`, {
      modelName,
    });
    await onMutated("Agent updated");
  }

  async function clearAgentMemory(agent: Agent) {
    if (
      !window.confirm(
        `Clear stored memory for ${agent.name}? This will reset the agent's accumulated memory only. Model, prompt, tools, runs, and messages will not be changed.`,
      )
    ) {
      return;
    }
    await postJson(`/api/workspaces/${workspaceId}/agents/${agent.id}/memory/clear`, {});
    await onMutated("Agent memory cleared");
  }

  return (
    <div className="grid grid-cols-[1fr_340px] gap-6 max-xl:grid-cols-1">
      <section className="space-y-3">
        <PanelTitle
          title="Agent List"
          subtitle="Create, pause, resume, archive, inspect, and run configured agents."
        />
        {agents.map((agent) => (
          <div
            key={agent.id}
            className="rounded-md border border-border bg-white p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-medium">{agent.name}</h3>
                <p className="mt-1 text-sm text-slate-500">
                  {agent.description || "No description"}
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  Model: {agent.model_name ?? DEFAULT_AGENT_MODEL_NAME}
                </p>
              </div>
              <span className="rounded-md bg-muted px-2 py-1 text-xs">
                {agent.status}
              </span>
            </div>
            <div className="mt-4 max-w-md">
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Agent Model</span>
                <select
                  className="h-10 w-full rounded-md border border-border px-3 text-sm"
                  value={agent.model_name ?? DEFAULT_AGENT_MODEL_NAME}
                  onChange={(event) =>
                    void updateAgentModel(agent.id, event.target.value)
                  }
                >
                  {AGENT_MODEL_NAME_OPTIONS.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                className="inline-flex h-9 items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 text-sm text-red-700 hover:bg-red-100"
                onClick={() => void clearAgentMemory(agent)}
                type="button"
              >
                <Trash2 size={15} />
                Clear Memory
              </button>
            </div>
            <RunAgent
              workspaceId={workspaceId}
              agentId={agent.id}
              onMutated={onMutated}
            />
          </div>
        ))}
      </section>
      <form
        className="space-y-3 rounded-md border border-border bg-white p-4"
        onSubmit={createAgent}
      >
        <h3 className="font-medium">Create Agent</h3>
        <label className="block space-y-1 text-sm">
          <span className="text-slate-600">Name</span>
          <Input name="name" placeholder="Research Operator" required />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-slate-600">Description</span>
          <Input
            name="description"
            placeholder="Monitors sources and prepares summaries"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-slate-600">Role</span>
          <Input name="role" placeholder="Autonomous research assistant" />
        </label>
        <div className="space-y-3">
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Model Provider</span>
            <select
              name="modelProvider"
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              defaultValue={DEFAULT_AGENT_MODEL_PROVIDER}
            >
              <option value="workers-ai-gateway">
                Workers AI via AI Gateway
              </option>
              <option value="workers-ai">Direct Workers AI</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Model</span>
            <select
              name="modelName"
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              defaultValue={DEFAULT_AGENT_MODEL_NAME}
            >
              {AGENT_MODEL_NAME_OPTIONS.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block space-y-1 text-sm">
          <span className="text-slate-600">Instructions</span>
          <textarea
            name="instructions"
            className="min-h-28 w-full rounded-md border border-border p-3 text-sm"
            placeholder="Instructions and operating policy"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-slate-600">System Prompt</span>
          <textarea
            name="systemPrompt"
            className="min-h-40 w-full rounded-md border border-border p-3 text-sm"
            defaultValue={DEFAULT_AGENT_SYSTEM_PROMPT}
          />
        </label>
        <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
          <Bot size={16} />
          Create
        </button>
      </form>
    </div>
  );
}

function RunAgent({
  workspaceId,
  agentId,
  onMutated,
}: {
  workspaceId: string;
  agentId: string;
  onMutated: (message: string) => Promise<void>;
}) {
  const [input, setInput] = useState("");
  async function run() {
    if (!input.trim()) return;
    await postJson(`/api/workspaces/${workspaceId}/agents/${agentId}/runs`, {
      input,
      trigger: "manual",
      metadata: {},
    });
    setInput("");
    await onMutated("Run queued");
  }
  return (
    <div className="mt-4 flex gap-2 max-sm:flex-col">
      <input
        className="h-10 min-w-0 flex-1 rounded-md border border-border px-3 text-sm"
        value={input}
        onChange={(event) => setInput(event.target.value)}
        placeholder="Run this agent..."
      />
      <button
        className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background"
        onClick={() => void run()}
      >
        <PlayCircle size={16} />
        Run
      </button>
    </div>
  );
}

function Runs({
  workspaceId,
  runs,
  selectedRun,
  deadLetter,
  onMutated,
  onChanged,
}: {
  workspaceId: string;
  runs: Run[];
  selectedRun?: Run;
  deadLetter: Record<string, unknown>[];
  onMutated: (message: string) => Promise<void>;
  onChanged: () => Promise<boolean>;
}) {
  const [trace, setTrace] = useState<Record<string, unknown> | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);

  async function cancel(runId: string) {
    await postJson(`/api/workspaces/${workspaceId}/runs/${runId}/cancel`, {});
    await onMutated("Run cancelled");
  }

  async function retry(runId: string) {
    await postJson(`/api/workspaces/${workspaceId}/runs/${runId}/retry`, {});
    await onMutated("Run retried");
  }

  async function replay(runId: string) {
    await postJson(`/api/workspaces/${workspaceId}/runs/${runId}/replay`, {});
    await onMutated("Run replay queued");
  }

  async function inspectTrace(runId: string) {
    try {
      setTraceError(null);
      const result = await getJson<{ trace: Record<string, unknown> }>(
        `/api/workspaces/${workspaceId}/runs/${runId}/trace`,
      );
      setTrace(result.trace);
    } catch (err) {
      setTrace(null);
      setTraceError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="space-y-6">
      <PanelTitle
        title="Run Monitor"
        subtitle="Queued, active, completed, failed, cancelled, retried, and approval-waiting runs."
      />
      <RunTable
        runs={runs}
        onCancel={cancel}
        onRetry={retry}
        onReplay={replay}
        onInspectTrace={inspectTrace}
      />
      {selectedRun ? (
        <div className="rounded-md border border-border bg-white p-4">
          <h3 className="font-medium">Latest Run Inspection</h3>
          <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-slate-950 p-4 text-xs text-slate-100">
            {JSON.stringify(selectedRun, null, 2)}
          </pre>
        </div>
      ) : null}
      {traceError ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {traceError}
        </div>
      ) : null}
      {trace ? (
        <div className="rounded-md border border-border bg-white p-4">
          <h3 className="font-medium">Run Trace</h3>
          <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-slate-950 p-4 text-xs text-slate-100">
            {JSON.stringify(trace, null, 2)}
          </pre>
        </div>
      ) : null}
      <RecordList title="Dead Letter Queue" rows={deadLetter} />
    </div>
  );
}

function Skills({
  workspaceId,
  skills,
  onMutated,
  onChanged,
}: {
  workspaceId: string;
  skills: Record<string, unknown>[];
  onMutated: (message: string) => Promise<void>;
  onChanged: () => Promise<boolean>;
}) {
  async function createSkill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await postJson(`/api/workspaces/${workspaceId}/skills`, {
      name: form.get("name"),
      slug: form.get("slug"),
      description: form.get("description"),
      runtimeType: form.get("runtimeType"),
      instructions: form.get("instructions"),
      permissions: [],
    });
    event.currentTarget.reset();
    await onMutated("Skill installed");
  }

  return (
    <div className="grid grid-cols-[1fr_340px] gap-6 max-xl:grid-cols-1">
      <RecordList title="Skills Registry" rows={skills} />
      <form
        className="space-y-3 rounded-md border border-border bg-white p-4"
        onSubmit={createSkill}
      >
        <h3 className="font-medium">Install Skill</h3>
        <Input name="name" placeholder="Document Summarizer" required />
        <Input name="slug" placeholder="document-summarizer" required />
        <Input name="description" placeholder="Summarizes uploaded documents" />
        <select
          name="runtimeType"
          className="h-10 w-full rounded-md border border-border px-3 text-sm"
          defaultValue="prompt"
        >
          <option value="prompt">Prompt</option>
          <option value="http">HTTP</option>
          <option value="remote-mcp">Remote MCP</option>
          <option value="workflow-template">Workflow Template</option>
          <option value="task-template">Task Template</option>
          <option value="worker-function">Worker Function</option>
        </select>
        <textarea
          name="instructions"
          className="min-h-28 w-full rounded-md border border-border p-3 text-sm"
          placeholder="Skill instructions"
        />
        <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
          <Sparkles size={16} />
          Install
        </button>
      </form>
    </div>
  );
}

function Tools({
  workspaceId,
  agents,
  onMutated,
  onChanged,
}: {
  workspaceId: string;
  agents: Agent[];
  onMutated: (message: string) => Promise<void>;
  onChanged: () => Promise<boolean>;
}) {
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [toolType, setToolType] = useState<
    "http" | "remote-mcp" | "web-search"
  >("http");
  const [tools, setTools] = useState<ToolItem[]>([]);
  const [agentTools, setAgentTools] = useState<AgentToolItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedAgentId && agents[0]?.id) {
      setSelectedAgentId(agents[0].id);
    }
  }, [agents, selectedAgentId]);

  useEffect(() => {
    const agentId = selectedAgentId || agents[0]?.id;
    if (!agentId) return;
    void load(agentId);
  }, [workspaceId, selectedAgentId, agents]);

  async function load(agentId: string) {
    if (!agentId) return;
    setLoading(true);
    try {
      setPanelError(null);
      const [toolData, bindingData] = await Promise.all([
        getJson<{ tools: ToolItem[] }>(`/api/workspaces/${workspaceId}/tools`),
        getJson<{ agentTools: AgentToolItem[] }>(
          `/api/workspaces/${workspaceId}/agents/${agentId}/tools`,
        ),
      ]);
      setTools(toolData.tools);
      setAgentTools(bindingData.agentTools);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function createTool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const type = String(form.get("type") ?? "http") as
      | "http"
      | "remote-mcp"
      | "web-search";
    const description = String(form.get("description") ?? "").trim();
    const timeoutMs =
      Number(
        form.get("timeoutMs") ?? (type === "web-search" ? 10000 : 15000),
      ) || (type === "web-search" ? 10000 : 15000);
    const config: Record<string, unknown> = { description, timeoutMs };

    if (type === "web-search") {
      config.maxResults = Number(form.get("maxResults") ?? 5) || 5;
    } else {
      config.endpoint = String(form.get("endpoint") ?? "").trim();
      config.method = String(form.get("method") ?? "POST").trim() || "POST";
      config.remoteToolName = String(form.get("remoteToolName") ?? "").trim();
      config.headers = parseJsonInput(
        String(form.get("headersJson") ?? ""),
        {},
      );
      config.allowedDomains = parseCommaList(
        String(form.get("allowedDomains") ?? ""),
      );
      config.requiresApproval = form.get("requiresApproval") === "on";
      config.approvalRisk = String(form.get("approvalRisk") ?? "medium");
    }

    await postJson(`/api/workspaces/${workspaceId}/tools`, {
      name: form.get("name"),
      slug: form.get("slug"),
      type,
      config,
      permissions: parseCommaList(String(form.get("permissions") ?? "")),
    });
    event.currentTarget.reset();
    setToolType("http");
    await onMutated("Tool created");
    await load(selectedAgentId || agents[0]?.id || "");
  }

  async function bindTool(toolId: string, enabled = true) {
    const agentId = selectedAgentId || agents[0]?.id;
    if (!agentId) return;
    await postJson(`/api/workspaces/${workspaceId}/agents/${agentId}/tools`, {
      toolId,
      enabled,
      permissions: [],
    });
    await onMutated(enabled ? "Tool bound" : "Tool binding updated");
    await load(agentId);
  }

  async function unbindTool(toolId: string) {
    const agentId = selectedAgentId || agents[0]?.id;
    if (!agentId) return;
    await deleteJson(
      `/api/workspaces/${workspaceId}/agents/${agentId}/tools/${toolId}`,
    );
    await onMutated("Tool unbound");
    await load(agentId);
  }

  async function deleteTool(toolId: string) {
    await deleteJson(`/api/workspaces/${workspaceId}/tools/${toolId}`);
    await onMutated("Tool deleted");
    await load(selectedAgentId || agents[0]?.id || "");
  }

  const boundToolIds = useMemo(
    () => new Set(agentTools.map((item) => item.tool_id)),
    [agentTools],
  );

  return (
    <div className="space-y-6">
      <PanelTitle
        title="Tools And Integrations"
        subtitle="Create HTTP, remote MCP, and web-search tools, then bind them to an agent for fresh information."
      />
      {panelError ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {panelError}
        </div>
      ) : null}
      <div className="grid grid-cols-[360px_1fr] gap-6 max-xl:grid-cols-1">
        <form
          className="space-y-3 rounded-md border border-border bg-white p-4"
          onSubmit={createTool}
        >
          <h3 className="font-medium">Create Tool</h3>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Name</span>
            <Input name="name" placeholder="Latest News Fetcher" required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Slug</span>
            <Input name="slug" placeholder="latest-news-fetcher" required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Description</span>
            <textarea
              name="description"
              className="min-h-20 w-full rounded-md border border-border p-3 text-sm"
              placeholder="Short description shown to the agent and admins"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Tool Type</span>
            <select
              name="type"
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              value={toolType}
              onChange={(event) =>
                setToolType(
                  event.target.value as "http" | "remote-mcp" | "web-search",
                )
              }
            >
              <option value="http">HTTP</option>
              <option value="remote-mcp">Remote MCP</option>
              <option value="web-search">Web Search</option>
            </select>
          </label>
          {toolType === "web-search" ? (
            <>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Max Results</span>
                <Input name="maxResults" placeholder="5" defaultValue="5" />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Timeout (ms)</span>
                <Input
                  name="timeoutMs"
                  placeholder="10000"
                  defaultValue="10000"
                />
              </label>
              <div className="rounded-md border border-border bg-slate-50 px-3 py-2 text-xs text-slate-600">
                DuckDuckGo HTML search is built in. No endpoint or approval
                config is needed for this preset.
              </div>
            </>
          ) : (
            <>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Endpoint</span>
                <Input
                  name="endpoint"
                  placeholder="https://api.example.com/tool"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Method</span>
                <Input name="method" placeholder="POST" defaultValue="POST" />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Remote MCP Tool Name</span>
                <Input
                  name="remoteToolName"
                  placeholder="Remote tool name (MCP only)"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Timeout (ms)</span>
                <Input
                  name="timeoutMs"
                  placeholder="15000"
                  defaultValue="15000"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Allowed Domains</span>
                <Input
                  name="allowedDomains"
                  placeholder="api.example.com, news.example.com"
                />
              </label>
              <label className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
                <input type="checkbox" name="requiresApproval" />
                Requires approval before execution
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Approval Risk</span>
                <select
                  name="approvalRisk"
                  className="h-10 w-full rounded-md border border-border px-3 text-sm"
                  defaultValue="medium"
                >
                  <option value="low">Low risk</option>
                  <option value="medium">Medium risk</option>
                  <option value="high">High risk</option>
                </select>
              </label>
              <label className="block space-y-1 text-sm">
                <span className="text-slate-600">Headers JSON</span>
                <textarea
                  name="headersJson"
                  className="min-h-24 w-full rounded-md border border-border p-3 text-sm"
                  placeholder='{"Authorization":"Bearer ..."}'
                />
              </label>
            </>
          )}
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Permissions</span>
            <Input
              name="permissions"
              placeholder="comma,separated,permissions"
            />
          </label>
          <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
            <Wrench size={16} />
            Create Tool
          </button>
        </form>

        <section className="space-y-3">
          <div className="rounded-md border border-border bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-medium">Agent Bindings</h3>
                <p className="mt-1 text-sm text-slate-500">
                  Choose an agent, then bind the tools it should be able to
                  call.
                </p>
              </div>
              <select
                className="h-10 rounded-md border border-border px-3 text-sm"
                value={selectedAgentId}
                onChange={(event) => setSelectedAgentId(event.target.value)}
              >
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            {loading ? (
              <div className="rounded-md border border-border bg-white p-4 text-sm text-slate-500">
                Loading tools...
              </div>
            ) : null}
            {tools.length === 0 ? (
              <div className="rounded-md border border-border bg-white p-4 text-sm text-slate-500">
                No tools created yet.
              </div>
            ) : null}
            {tools.map((tool) => {
              const bound = boundToolIds.has(tool.id);
              return (
                <div
                  key={tool.id}
                  className="rounded-md border border-border bg-white p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h4 className="font-medium">{tool.name}</h4>
                      <p className="mt-1 text-sm text-slate-500">
                        {tool.slug} · {tool.type}
                      </p>
                      <p className="mt-2 text-sm text-slate-500">
                        {toolDescription(tool)}
                      </p>
                      {tool.config.requiresApproval ? (
                        <p className="mt-2 text-xs font-medium text-amber-700">
                          Approval required
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 gap-2">
                      {bound ? (
                        <button
                          className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                          onClick={() => void unbindTool(tool.id)}
                        >
                          <Unlink2 size={14} />
                          Unbind
                        </button>
                      ) : (
                        <button
                          className="inline-flex h-8 items-center gap-2 rounded-md bg-foreground px-2 text-xs text-background"
                          onClick={() => void bindTool(tool.id, true)}
                        >
                          <Link2 size={14} />
                          Bind
                        </button>
                      )}
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void deleteTool(tool.id)}
                      >
                        <Trash2 size={14} />
                        Delete
                      </button>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {tool.permissions.length > 0 ? (
                      tool.permissions.map((permission) => (
                        <span
                          key={permission}
                          className="rounded-md bg-muted px-2 py-1 text-xs text-slate-600"
                        >
                          {permission}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-slate-400">
                        No tool permissions set
                      </span>
                    )}
                    {Array.isArray(tool.config.allowedDomains) &&
                    tool.config.allowedDomains.length > 0 ? (
                      <span className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-700">
                        domains:{" "}
                        {(tool.config.allowedDomains as unknown[])
                          .filter(
                            (item): item is string => typeof item === "string",
                          )
                          .join(", ")}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

function TasksPanel({
  workspaceId,
  tasks,
  agents,
  onMutated,
  onChanged,
}: {
  workspaceId: string;
  tasks: TaskItem[];
  agents: Agent[];
  onMutated: (message: string) => Promise<void>;
  onChanged: () => Promise<boolean>;
}) {
  const [deliveryMode, setDeliveryMode] = useState<"direct" | "agent">(
    "direct",
  );
  const [platform, setPlatform] = useState<"telegram" | "internal">("telegram");

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await postJson(`/api/workspaces/${workspaceId}/tasks`, {
      title: String(form.get("title") ?? "").trim(),
      dueAt: String(form.get("dueAt") ?? "").trim(),
      priority: Number(form.get("priority") ?? 100) || 100,
      deliveryMode,
      platform,
      agentId: String(form.get("agentId") ?? "").trim() || undefined,
      channelExternalId:
        String(form.get("channelExternalId") ?? "").trim() || undefined,
      message: String(form.get("message") ?? "").trim(),
      timezone:
        String(form.get("timezone") ?? DEFAULT_PROJECT_TIMEZONE).trim() ||
        DEFAULT_PROJECT_TIMEZONE,
      metadata: {},
    });
    event.currentTarget.reset();
    setDeliveryMode("direct");
    setPlatform("telegram");
    await onMutated("Task created");
  }

  async function taskAction(
    taskId: string,
    action: "cancel" | "pause" | "resume" | "retry",
  ) {
    await postJson(
      `/api/workspaces/${workspaceId}/tasks/${taskId}/${action}`,
      {},
    );
    const label =
      action === "cancel"
        ? "Task cancelled"
        : action === "pause"
          ? "Task paused"
          : action === "resume"
            ? "Task resumed"
            : "Task retried";
    await onMutated(label);
  }

  async function deleteTask(taskId: string) {
    if (
      !window.confirm("Delete this task permanently? This cannot be undone.")
    ) {
      return;
    }
    await deleteJson(`/api/workspaces/${workspaceId}/tasks/${taskId}`);
    await onMutated("Task deleted");
  }

  async function snooze(task: TaskItem) {
    const value = window.prompt(
      "Enter the new due date/time in ISO format",
      task.due_at ?? "",
    );
    if (!value) return;
    await postJson(`/api/workspaces/${workspaceId}/tasks/${task.id}/snooze`, {
      dueAt: value,
    });
    await onMutated("Task snoozed");
  }

  return (
    <div className="space-y-6">
      <PanelTitle
        title="Automated Tasks"
        subtitle="One-off reminders, follow-ups, delayed runs, retries, and snoozes."
      />
      <div className="grid grid-cols-[360px_1fr] gap-6 max-xl:grid-cols-1">
        <form
          className="space-y-3 rounded-md border border-border bg-white p-4"
          onSubmit={createTask}
        >
          <h3 className="font-medium">Create Task</h3>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Title</span>
            <Input name="title" placeholder="Reminder: drink water" required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Due At</span>
            <Input name="dueAt" placeholder="2026-04-24T15:00:00Z" required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Message</span>
            <textarea
              name="message"
              className="min-h-24 w-full rounded-md border border-border p-3 text-sm"
              placeholder="What the reminder should say when it fires"
              required
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Delivery Mode</span>
            <select
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              value={deliveryMode}
              onChange={(event) =>
                setDeliveryMode(event.target.value as "direct" | "agent")
              }
            >
              <option value="direct">Direct</option>
              <option value="agent">Agent-backed</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Platform</span>
            <select
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              value={platform}
              onChange={(event) =>
                setPlatform(event.target.value as "telegram" | "internal")
              }
            >
              <option value="telegram">Telegram</option>
              <option value="internal">Internal</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Agent</span>
            <select
              name="agentId"
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              required
            >
              <option value="">Select an agent</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Telegram Chat ID</span>
            <Input name="channelExternalId" placeholder="Telegram chat id" />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Timezone</span>
            <Input
              name="timezone"
              placeholder={DEFAULT_PROJECT_TIMEZONE}
              defaultValue={DEFAULT_PROJECT_TIMEZONE}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Priority</span>
            <Input name="priority" placeholder="100" defaultValue="100" />
          </label>
          <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
            <Bell size={16} />
            Create Task
          </button>
        </form>

        <section className="space-y-3">
          <div className="rounded-md border border-border bg-white p-4">
            <h3 className="font-medium">Task Queue</h3>
            <p className="mt-1 text-sm text-slate-500">
              Scheduled, queued, running, completed, failed, cancelled, and
              paused work.
            </p>
          </div>
          {tasks.length === 0 ? (
            <div className="rounded-md border border-border bg-white p-4 text-sm text-slate-500">
              No tasks yet.
            </div>
          ) : null}
          <div className="max-h-[calc(100vh-22rem)] space-y-2 overflow-y-auto pr-2">
            {tasks.map((task) => (
              <div
                key={task.id}
                className="rounded-md border border-border bg-white p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h4 className="font-medium">{task.title}</h4>
                    <p className="mt-1 text-sm text-slate-500">
                      {task.id} · due {task.due_at ?? "unscheduled"} · priority{" "}
                      {task.priority ?? 100}
                    </p>
                    <p className="mt-2 text-sm text-slate-500">
                      {typeof task.payload?.message === "string"
                        ? task.payload.message
                        : "No task message"}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Status value={task.status} />
                      {task.agent_name ? (
                        <span className="rounded-md bg-muted px-2 py-1 text-xs text-slate-600">
                          agent: {task.agent_name}
                        </span>
                      ) : null}
                      {typeof task.payload?.deliveryMode === "string" ? (
                        <span className="rounded-md bg-muted px-2 py-1 text-xs text-slate-600">
                          {String(task.payload.deliveryMode)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {task.status === "paused" ? (
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void taskAction(task.id, "resume")}
                      >
                        <PlayCircle size={14} />
                        Resume
                      </button>
                    ) : null}
                    {["scheduled", "queued", "running"].includes(
                      task.status,
                    ) ? (
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void taskAction(task.id, "pause")}
                      >
                        <PauseCircle size={14} />
                        Pause
                      </button>
                    ) : null}
                    {task.status === "failed" ? (
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void taskAction(task.id, "retry")}
                      >
                        <RefreshCw size={14} />
                        Retry
                      </button>
                    ) : null}
                    <button
                      className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                      onClick={() => void snooze(task)}
                    >
                      <CalendarClock size={14} />
                      Snooze
                    </button>
                    <button
                      className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                      onClick={() => void deleteTask(task.id)}
                    >
                      <Trash2 size={14} />
                      Delete
                    </button>
                    {task.status !== "completed" &&
                    task.status !== "cancelled" ? (
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void taskAction(task.id, "cancel")}
                      >
                        <Trash2 size={14} />
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function SchedulesPanel({
  workspaceId,
  schedules,
  agents,
  onMutated,
  onChanged,
}: {
  workspaceId: string;
  schedules: ScheduleItem[];
  agents: Agent[];
  onMutated: (message: string) => Promise<void>;
  onChanged: () => Promise<boolean>;
}) {
  const [deliveryMode, setDeliveryMode] = useState<"direct" | "agent">(
    "direct",
  );
  const [platform, setPlatform] = useState<"telegram" | "internal">("telegram");

  async function createSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await postJson(`/api/workspaces/${workspaceId}/schedules`, {
      name: String(form.get("name") ?? "").trim(),
      cron: String(form.get("cron") ?? "").trim(),
      timezone:
        String(form.get("timezone") ?? DEFAULT_PROJECT_TIMEZONE).trim() ||
        DEFAULT_PROJECT_TIMEZONE,
      enabled: form.get("enabled") === "on",
      deliveryMode,
      platform,
      agentId: String(form.get("agentId") ?? "").trim() || undefined,
      channelExternalId:
        String(form.get("channelExternalId") ?? "").trim() || undefined,
      message: String(form.get("message") ?? "").trim(),
      metadata: {},
    });
    event.currentTarget.reset();
    setDeliveryMode("direct");
    setPlatform("telegram");
    await onMutated("Schedule created");
  }

  async function pauseSchedule(scheduleId: string) {
    await postJson(
      `/api/workspaces/${workspaceId}/schedules/${scheduleId}/pause`,
      {},
    );
    await onMutated("Schedule paused");
  }

  async function resumeSchedule(scheduleId: string) {
    await postJson(
      `/api/workspaces/${workspaceId}/schedules/${scheduleId}/resume`,
      {},
    );
    await onMutated("Schedule resumed");
  }

  async function deleteSchedule(scheduleId: string) {
    if (
      !window.confirm(
        "Delete this schedule permanently? This cannot be undone.",
      )
    ) {
      return;
    }
    await deleteJson(`/api/workspaces/${workspaceId}/schedules/${scheduleId}`);
    await onMutated("Schedule deleted");
  }

  return (
    <div className="space-y-6">
      <PanelTitle
        title="Schedules"
        subtitle="Recurring reminders and agent jobs driven by cron expressions."
      />
      <div className="grid grid-cols-[360px_1fr] gap-6 max-xl:grid-cols-1">
        <form
          className="space-y-3 rounded-md border border-border bg-white p-4"
          onSubmit={createSchedule}
        >
          <h3 className="font-medium">Create Schedule</h3>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Name</span>
            <Input name="name" placeholder="Daily water reminder" required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Cron</span>
            <Input name="cron" placeholder="0 9 * * *" required />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Message</span>
            <textarea
              name="message"
              className="min-h-24 w-full rounded-md border border-border p-3 text-sm"
              placeholder="What the schedule should send"
              required
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Timezone</span>
            <Input
              name="timezone"
              placeholder={DEFAULT_PROJECT_TIMEZONE}
              defaultValue={DEFAULT_PROJECT_TIMEZONE}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Delivery Mode</span>
            <select
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              value={deliveryMode}
              onChange={(event) =>
                setDeliveryMode(event.target.value as "direct" | "agent")
              }
            >
              <option value="direct">Direct</option>
              <option value="agent">Agent-backed</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Platform</span>
            <select
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              value={platform}
              onChange={(event) =>
                setPlatform(event.target.value as "telegram" | "internal")
              }
            >
              <option value="telegram">Telegram</option>
              <option value="internal">Internal</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Agent</span>
            <select
              name="agentId"
              className="h-10 w-full rounded-md border border-border px-3 text-sm"
              required={deliveryMode === "agent"}
            >
              <option value="">Select an agent</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-slate-600">Telegram Chat ID</span>
            <Input name="channelExternalId" placeholder="Telegram chat id" />
          </label>
          <label className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
            <input type="checkbox" name="enabled" defaultChecked />
            Enabled
          </label>
          <button className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background">
            <CalendarClock size={16} />
            Create Schedule
          </button>
        </form>

        <section className="space-y-3">
          <div className="rounded-md border border-border bg-white p-4">
            <h3 className="font-medium">Recurring Jobs</h3>
            <p className="mt-1 text-sm text-slate-500">
              Enabled schedules, next run, and delivery target.
            </p>
          </div>
          {schedules.length === 0 ? (
            <div className="rounded-md border border-border bg-white p-4 text-sm text-slate-500">
              No schedules yet.
            </div>
          ) : null}
          <div className="max-h-[calc(100vh-22rem)] space-y-2 overflow-y-auto pr-2">
            {schedules.map((schedule) => (
              <div
                key={schedule.id}
                className="rounded-md border border-border bg-white p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h4 className="font-medium">{schedule.name}</h4>
                    <p className="mt-1 text-sm text-slate-500">
                      {schedule.cron} · {schedule.timezone} · next{" "}
                      {schedule.next_run_at ?? "unset"}
                    </p>
                    <p className="mt-2 text-sm text-slate-500">
                      {typeof schedule.payload?.message === "string"
                        ? schedule.payload.message
                        : "No schedule message"}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Status value={schedule.enabled ? "enabled" : "paused"} />
                      {schedule.agent_name ? (
                        <span className="rounded-md bg-muted px-2 py-1 text-xs text-slate-600">
                          agent: {schedule.agent_name}
                        </span>
                      ) : null}
                      {typeof schedule.payload?.deliveryMode === "string" ? (
                        <span className="rounded-md bg-muted px-2 py-1 text-xs text-slate-600">
                          {String(schedule.payload.deliveryMode)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {schedule.enabled ? (
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void pauseSchedule(schedule.id)}
                      >
                        <PauseCircle size={14} />
                        Pause
                      </button>
                    ) : (
                      <button
                        className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                        onClick={() => void resumeSchedule(schedule.id)}
                      >
                        <PlayCircle size={14} />
                        Resume
                      </button>
                    )}
                    <button
                      className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                      onClick={() => void deleteSchedule(schedule.id)}
                    >
                      <Trash2 size={14} />
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function RunTable({
  runs,
  onCancel,
  onRetry,
  onReplay,
  onInspectTrace,
}: {
  runs: Run[];
  onCancel?: (runId: string) => Promise<void>;
  onRetry?: (runId: string) => Promise<void>;
  onReplay?: (runId: string) => Promise<void>;
  onInspectTrace?: (runId: string) => Promise<void>;
}) {
  return (
    <div className="w-full overflow-hidden rounded-md border border-border bg-white">
      <div className="table-grid border-b border-border bg-muted px-4 py-2 text-xs font-medium uppercase text-slate-500">
        <div className="min-w-0">Run</div>
        <div className="min-w-0">Status</div>
        <div className="min-w-0">Trigger</div>
        <div className="min-w-0">Action</div>
      </div>
      {runs.length === 0 ? (
        <div className="p-4 text-sm text-slate-500">No runs yet.</div>
      ) : null}
      {runs.map((run) => (
        <div
          key={run.id}
          className="table-grid items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0"
        >
          <div className="min-w-0">
            <div className="truncate font-medium">
              {run.agent_name ?? run.agent_id}
            </div>
            <div className="truncate text-slate-500">{run.input_summary}</div>
          </div>
          <div className="min-w-0">
            <Status value={run.status} />
          </div>
          <div className="min-w-0 truncate text-slate-500">{run.trigger}</div>
          <div className="min-w-0 flex flex-wrap gap-2">
            {onRetry && ["failed", "cancelled"].includes(run.status) ? (
              <button
                className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                onClick={() => void onRetry(run.id)}
              >
                <RefreshCw size={14} />
                Retry
              </button>
            ) : null}
            {onReplay ? (
              <button
                className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                onClick={() => void onReplay(run.id)}
              >
                <PlayCircle size={14} />
                Replay
              </button>
            ) : null}
            {onInspectTrace ? (
              <button
                className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                onClick={() => void onInspectTrace(run.id)}
              >
                <Search size={14} />
                Trace
              </button>
            ) : null}
            {onCancel &&
            ["queued", "running", "approval_waiting"].includes(run.status) ? (
              <button
                className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2 text-xs"
                onClick={() => void onCancel(run.id)}
              >
                <PauseCircle size={14} />
                Cancel
              </button>
            ) : (
              <span className="text-xs text-slate-400">Inspect</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function RecordList({
  title,
  rows,
  actions,
  workspaceId,
  onMutated,
  onChanged,
}: {
  title: string;
  rows: Record<string, unknown>[];
  actions?: string[];
  workspaceId?: string;
  onMutated?: (message: string) => Promise<void>;
  onChanged?: () => Promise<boolean>;
}) {
  async function decide(
    row: Record<string, unknown>,
    action: "approve" | "deny",
  ) {
    if (!workspaceId || !onChanged || typeof row.id !== "string") return;
    await postJson(
      `/api/workspaces/${workspaceId}/approvals/${row.id}/${action}`,
      {},
    );
    if (onMutated) {
      await onMutated(action === "approve" ? "Approval approved" : "Approval denied");
    } else {
      await onChanged();
    }
  }

  return (
    <div className="space-y-3">
      <PanelTitle title={title} subtitle={`${rows.length} records`} />
      <div className="space-y-2">
        {rows.length === 0 ? (
          <div className="rounded-md border border-border bg-white p-4 text-sm text-slate-500">
            No records yet.
          </div>
        ) : null}
        {rows.map((row, index) => (
          <div
            key={String(row.id ?? index)}
            className="rounded-md border border-border bg-white p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs text-slate-700">
                {JSON.stringify(row, null, 2)}
              </pre>
              {actions ? (
                <div className="flex shrink-0 gap-2">
                  <button
                    className="rounded-md bg-foreground px-2 py-1 text-xs text-background"
                    onClick={() => void decide(row, "approve")}
                  >
                    Approve
                  </button>
                  <button
                    className="rounded-md border border-border px-2 py-1 text-xs"
                    onClick={() => void decide(row, "deny")}
                  >
                    Deny
                  </button>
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
    "External memory and retrieved documents enter prompts as untrusted context.",
  ];
  return (
    <StaticPanel
      title="Security And Permissions"
      icon={ShieldCheck}
      items={policies}
    />
  );
}

function SettingsPanel() {
  const settings = [
    "Default model provider and per-agent overrides.",
    "Rate limits per workspace, user, agent, skill, tool, route, and platform.",
    "Retention policies for memory, traces, messages, logs, files, and artifacts.",
    "Provider credentials via Wrangler secrets or Cloudflare Secrets Store.",
    "D1 export and R2 lifecycle policies for backup and recovery.",
  ];
  return (
    <StaticPanel title="System Settings" icon={Settings} items={settings} />
  );
}

function StaticPanel({
  title,
  icon: Icon,
  items,
}: {
  title: string;
  icon: typeof Settings;
  items: string[];
}) {
  return (
    <div className="rounded-md border border-border bg-white p-5">
      <div className="flex items-center gap-2">
        <Icon size={18} />
        <h2 className="text-lg font-semibold">{title}</h2>
      </div>
      <div className="mt-4 grid gap-2">
        {items.map((item) => (
          <div
            key={item}
            className="rounded-md bg-muted p-3 text-sm text-slate-700"
          >
            {item}
          </div>
        ))}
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
    if (value === "completed")
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    if (value === "failed") return "bg-red-50 text-red-700 border-red-200";
    if (value === "running") return "bg-blue-50 text-blue-700 border-blue-200";
    if (value === "approval_waiting")
      return "bg-amber-50 text-amber-700 border-amber-200";
    return "bg-slate-50 text-slate-700 border-slate-200";
  }, [value]);
  return (
    <span
      className={`inline-flex rounded-md border px-2 py-1 text-xs ${className}`}
    >
      {value}
    </span>
  );
}

function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className="h-10 w-full rounded-md border border-border px-3 text-sm"
    />
  );
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(apiUrl(url));
  return readJson<T>(response, url);
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(apiUrl(url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return readJson<T>(response, url);
}

async function patchJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(apiUrl(url), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return readJson<T>(response, url);
}

async function deleteJson<T>(url: string): Promise<T> {
  const response = await fetch(apiUrl(url), { method: "DELETE" });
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
    const body = contentType.includes("application/json")
      ? await response.text()
      : await response.text();
    throw new Error(
      `${url} failed with ${response.status}${body ? `: ${body.slice(0, 240)}` : ""}`,
    );
  }
  if (!contentType.includes("application/json")) {
    const text = await response.text();
    if (text.trimStart().startsWith("<!doctype") || text.includes("<html")) {
      throw new Error(
        `API request ${url} returned HTML instead of JSON. The admin build is likely missing a correct VITE_API_BASE_URL and is calling the Pages origin.`,
      );
    }
    throw new Error(
      `API request ${url} returned ${contentType || "unknown content type"} instead of JSON.`,
    );
  }
  return response.json() as Promise<T>;
}

function parseJsonInput(
  value: string,
  fallback: Record<string, unknown>,
): Record<string, unknown> {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : fallback;
  } catch {
    return fallback;
  }
}

function parseCommaList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function toolDescription(tool: ToolItem): string {
  const description =
    typeof tool.config.description === "string" ? tool.config.description : "";
  const endpoint =
    typeof tool.config.endpoint === "string"
      ? tool.config.endpoint
      : typeof tool.config.url === "string"
        ? tool.config.url
        : "";
  const method =
    typeof tool.config.method === "string" ? tool.config.method : "POST";
  const remoteToolName =
    typeof tool.config.remoteToolName === "string"
      ? tool.config.remoteToolName
      : "";
  const maxResults =
    typeof tool.config.maxResults === "number"
      ? tool.config.maxResults
      : undefined;
  const allowedDomains = Array.isArray(tool.config.allowedDomains)
    ? tool.config.allowedDomains.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  const parts = [
    description,
    tool.type === "web-search"
      ? `DuckDuckGo search${maxResults ? ` · top ${maxResults}` : ""}`
      : method,
    tool.type === "web-search" ? "" : endpoint || remoteToolName,
    tool.type === "web-search" ? "current/latest information" : "",
    allowedDomains.length > 0 ? `domains: ${allowedDomains.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "No tool config";
}
