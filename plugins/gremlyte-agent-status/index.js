// OpenClaw plugin: gremlyte-agent-status
//
// Listens to the real subagent_spawned / subagent_ended plugin hooks and
// reports RUNNING / IDLE state to Redis so Gremlyte's
// app/api/agents/route.ts (which does redis.hgetall("agent:<name>:state"))
// can show live agent status.
//
// Design note: this intentionally shells out to redis-agent.sh instead of
// embedding a second Redis client. redis-agent.sh already talks to the real
// Redis instance correctly and
// is the single source of truth for the agent:<name>:state hash schema
// (status/task/last_active). Duplicating that logic here in JS would be a
// second implementation to keep in sync and re-verify independently.
//
// Known hook payload shapes (from openclaw's hook-types, not guessed):
//   subagent_spawned: { childSessionKey, agentId, label?, mode, ... }
//   subagent_ended:   { targetSessionKey, targetKind, reason, outcome?, ... }
//     -- subagent_ended does NOT include agentId. We track
//        childSessionKey -> agentId from the matching spawn event and look
//        it up by targetSessionKey when the subagent ends.
//
// main can never fire subagent_spawned/subagent_ended (it's never itself
// spawned as a subagent), so it has no automatic coverage above and depends
// entirely on self-reported state without session hooks.
// session_start/
// session_end fire for every session including main's own direct one, with
// ctx.agentId identifying which agent -- used below, scoped to "main" only,
// so this doesn't double-report subagents (already covered above) or spam
// cron sessions. Fires once per turn (session_start -> ... -> session_end),
// so session_end uses redis-agent.sh's set-idle-quiet (no Activity feed
// post) rather than set-state idle -- a status ping on every message would
// otherwise flood the feed with rows that aren't real task completions.

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_SCRIPT = join(homedir(), ".openclaw/workspace/scripts/redis-agent.sh");

// childSessionKey -> agentId, so subagent_ended (which has no agentId) can
// still report against the correct agent's Redis key.
const sessionToAgent = new Map();

function runRedisAgent(scriptPath, args) {
  return new Promise((resolve) => {
    execFile("bash", [scriptPath, ...args], { timeout: 5000 }, (err, stdout, stderr) => {
      if (err) {
        console.error(`[gremlyte-agent-status] redis-agent.sh ${args[0]} failed: ${stderr || err.message}`);
        resolve(false);
        return;
      }
      resolve(true);
    });
  });
}

export default definePluginEntry({
  id: "gremlyte-agent-status",

  name: "Gremlyte Agent Status",
  description: "Reports subagent RUNNING/IDLE state to Redis for the Gremlyte dashboard.",
  register(api) {
    const scriptPath = api.config?.redisAgentScript || DEFAULT_SCRIPT;
    // The dashboard key of the main agent (the one whose sessions are not subagents). Must match its key in gremlyte.config.yaml.
    const mainKey = api.config?.mainAgentKey || "main";

    api.on("subagent_spawned", async (event) => {
      const { agentId, childSessionKey, label } = event;
      if (!agentId || !childSessionKey) return;
      sessionToAgent.set(childSessionKey, agentId);
      const task = label || "running subagent task";
      await runRedisAgent(scriptPath, ["set-state", agentId, "running", task]);
    });

    api.on("subagent_ended", async (event) => {
      const { targetSessionKey, outcome } = event;
      if (!targetSessionKey) return;
      const agentId = sessionToAgent.get(targetSessionKey);
      sessionToAgent.delete(targetSessionKey);
      if (!agentId) {
        // We never saw the matching spawn event (e.g. plugin loaded mid-run).
        // Nothing to correlate this end event to; skip rather than guess.
        return;
      }
      const state = outcome === "error" ? "error" : "idle";
      await runRedisAgent(scriptPath, ["set-state", agentId, state]);
    });

    api.on("session_start", async (_event, ctx) => {
      if (ctx?.agentId !== "main") return;
      await runRedisAgent(scriptPath, ["set-active", mainKey, "handling a message"]);
    });

    api.on("session_end", async (_event, ctx) => {
      if (ctx?.agentId !== "main") return;
      await runRedisAgent(scriptPath, ["set-idle-quiet", mainKey, "between turns"]);
    });
  },
});
