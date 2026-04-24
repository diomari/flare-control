import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { nowIso } from "@agentic/core";

type Env = {
  DB: D1Database;
  AGENT_RUNS: Queue;
};

type WorkflowParams = {
  runId: string;
  workspaceId: string;
  approvalId?: string;
};

export class AgenticLongRunWorkflow extends WorkflowEntrypoint<Env, WorkflowParams> {
  async run(event: WorkflowEvent<WorkflowParams>, step: WorkflowStep): Promise<void> {
    const { runId, workspaceId, approvalId } = event.payload;

    await step.do("record workflow start", async () => {
      const now = nowIso();
      await this.env.DB.prepare(`
        INSERT INTO workflow_runs (id, workspace_id, run_id, workflow_name, instance_id, status, created_at, updated_at)
        VALUES (?, ?, ?, 'agentic-long-run', ?, 'running', ?, ?)
      `).bind(crypto.randomUUID(), workspaceId, runId, event.instanceId, now, now).run();
    });

    if (approvalId) {
      await step.do("wait for approval", { timeout: "24 hours" }, async () => {
        const approval = await this.env.DB.prepare("SELECT status FROM approvals WHERE workspace_id = ? AND id = ?")
          .bind(workspaceId, approvalId)
          .first<{ status: string }>();
        if (approval?.status !== "approved") {
          throw new Error("Approval is not approved yet");
        }
      });
    }

    await step.do("enqueue runtime continuation", async () => {
      await this.env.AGENT_RUNS.send({ type: "run.execute", runId, workspaceId });
    });

    await step.do("record workflow completion", async () => {
      const now = nowIso();
      await this.env.DB.prepare(`
        UPDATE workflow_runs SET status = 'completed', updated_at = ?
        WHERE workspace_id = ? AND run_id = ? AND instance_id = ?
      `).bind(now, workspaceId, runId, event.instanceId).run();
    });
  }
}

export default {
  fetch(): Response {
    return Response.json({ ok: true, service: "agentic-workflows", time: nowIso() });
  }
};
