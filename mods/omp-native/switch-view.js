import { randomUUID } from "crypto";
import { exec, hc, panes, run, spaces, terminals } from "herdr";
import { MOD } from "./panes.js";

const activeSwitches = new Map();

async function terminal(address) {
  const r = await hc(["get", address, "--json"]);
  return r.code === 0 ? JSON.parse(r.stdout) : null;
}

/** The app home of the Herdr on machine `on` ("" when it has no omp-native installed). */
export async function appHomeOn(cx, on) {
  const r = await execWhenFree(cx, "sh", ["-c", `h=\${HERDR_APP_HOME:-$HOME/.config/herdr-app}; [ -f "$h/mods/${MOD}/host.ts" ] && printf %s "$h"`], { on, timeout: 10000 });
  return r.stdout ?? "";
}

/** The core runs 16 execs at once for every mod together and refuses the next; a refused one never ran, so ask again. */
export async function execWhenFree(cx, ...call) {
  for (let i = 0; ; i++) {
    try {
      return await exec(...call);
    } catch (e) {
      if (i >= 20 || !/execs are running already/.test(String(e?.message ?? e))) throw e;
      await cx.sleep(250);
    }
  }
}

// `where` is { bun, home, on }: the machine the session runs on (null: this one), its bun
// and its app home, because the handoff reads that machine's processes and files.
async function handoff(cx, where, operation, pid, state, expected = []) {
  const r = await execWhenFree(cx, where.bun, [`${where.home}/mods/${MOD}/handoff.ts`, operation, String(pid), state ?? "", ...expected],
    { timeout: 10000, ...(where.on ? { on: where.on } : {}) });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not hand off the OMP session.");
  return JSON.parse(r.stdout);
}

export function switchCandidate(tab, pane, list = panes(), hosts = terminals()) {
  if (!spaces().some(s => s.tabs.some(t => t.id === tab))) return null;
  const matching = list.filter(p => p.tab === tab && (p.mod === MOD
    || (p.terminal && p.program?.key === "omp" && !hosts.some(t => t.address === p.terminal && t.labels?.[MOD]))));
  return pane ? matching.find(p => p.pane === pane) ?? null
    : matching.find(p => p.focused) ?? matching.find(p => p.mod === MOD) ?? (matching.length === 1 ? matching[0] : null);
}

/** `tools` resolves a machine (null: this one) to { bun, home }. */
export async function switchView(tab, pane, tools, paneMap, cx) {
  // A reload can cancel the task before its finally block runs.
  if ((activeSwitches.get(tab) ?? 0) > Date.now()) throw new Error("An OMP view switch is already running.");
  activeSwitches.set(tab, Date.now() + 25000);
  try {
    const space = spaces().find(s => s.tabs.some(t => t.id === tab));
    if (!space) throw new Error("Select an OMP tab.");
    const on = space.machine || null;
    // A machine's own core names its terminals, spaces and tabs bare ("t4"); this app addresses them "machine/t4".
    const bare = a => String(a).split("/").pop();
    const at = a => (on && a ? `${on}/${bare(a)}` : a);
    const list = panes().filter(p => p.tab === tab);
    const hosts = terminals().filter(t => t.labels?.[MOD]);
    const previous = switchCandidate(tab, pane, list, hosts);
    if (!previous) throw new Error("Select the OMP pane you want to switch.");
    const native = previous.mod === MOD;

    const hostId = native && Object.keys(paneMap).find(id => paneMap[id] === previous.pane);
    const tabHosts = native ? hosts.filter(t => list.some(p => p.terminal === t.address) || t.labels["herdr.tab"] === tab) : [];
    const host = hosts.find(t => t.labels[MOD] === hostId) ?? (tabHosts.length === 1 ? tabHosts[0] : null);
    const id = host?.labels[MOD] ?? hostId;
    if (native && !id) throw new Error("Cannot identify the native OMP host for this pane.");
    const current = await terminal(native ? at(host?.address ?? `omp-native-${id}`.slice(0, 32)) : previous.terminal);
    const pid = native ? current?.pid : current?.foreground?.pid;
    if (!pid || !["idle", "done"].includes(current.status?.state)) throw new Error("Wait for OMP to finish the current turn before switching.");
    const { bun, home } = await tools(on);
    const where = { bun, home, on };
    const state = native ? `${home}/data/${MOD}/${id}.json` : null;
    const { session, cwd, omp, args, env, pid: owner, started } = await handoff(cx, where, "inspect", pid, state);
    const stop = () => handoff(cx, where, "stop", pid, state, [owner, started, session]);
    run("tab.select", { id: tab });

    if (native) {
      // In a tab with other panes the terminal takes this view's place beside them: left to its labels it would be
      // adopted as one more pane at the end of the tab. The view's own host, under it, goes when omp stops.
      const split = list.some(p => p.pane !== previous.pane && !hosts.some(h => h.address === p.terminal));
      await stop();
      const r = await hc(["run", "--bg", "--json", "--no-parent", ...(on ? ["--on", on] : []), "--cwd", cwd,
        ...(split ? [] : ["--label", `herdr.space=${bare(space.id)}`, "--label", `herdr.tab=${bare(tab)}`]),
        "--", "sh", "-c", '"$@"; exec "${SHELL:-sh}" -i', "sh", "env", ...env, omp, ...args, "--resume", session]);
      if (r.code !== 0) throw new Error(`OMP stopped safely, but the terminal could not start: ${r.stderr.trim()}`);
      const address = at(JSON.parse(r.stdout).address);
      if (split) {
        // The app lists a terminal a moment after hc starts it; keeping one it does not know yet is refused.
        for (let i = 0; i < 50 && !terminals().some(t => t.address === address); i++) await cx.sleep(100);
        run("pane.focus", { pane: previous.pane });
        run("terminal.keep", { terminal: address, place: "right" });
      }
      await waitForPane(cx, tab, p => p.terminal === address && p.status != null);
    } else {
      const id = randomUUID().slice(0, 16);
      run("pane.split", { pane: previous.pane, direction: "right", mod: MOD,
        props: { id, cwd, resume: session, args, replaces: previous.pane, launch: { omp, env, owner, started } } });
      await waitForPane(cx, tab, p => p.mod === MOD && !list.some(old => old.pane === p.pane));
      await stop();
      await waitForPane(cx, tab, p => p.mod === MOD && !list.some(old => old.pane === p.pane)
        && terminals().some(t => t.labels?.[MOD] === id && ["idle", "done", "working", "blocked"].includes(t.status)));
    }
    if (panes().some(p => p.pane === previous.pane)) run("pane.close", { pane: previous.pane });
  } finally {
    activeSwitches.delete(tab);
  }
}

async function waitForPane(cx, tab, predicate) {
  for (let i = 0; i < 100; i++) {
    if (panes().some(p => p.tab === tab && predicate(p))) return;
    await cx.sleep(100);
  }
  throw new Error("The new OMP view did not come up. The old pane was left in place.");
}
