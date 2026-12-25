import { beforeEach, expect, mock, test } from "bun:test";

let model: any[], hosts: any[], local: boolean, status: string;
let fail: string | null, busy = 0;
let actions: any[], executions: any[], execCalls: any[], gets: string[];
const saved = { session: "/tmp/session with spaces.jsonl", cwd: "/tmp/work folder", omp: "/tmp/bin/omp",
  args: ["--profile", "work profile"], env: ["HOME=/tmp/home folder"], pid: "456", started: "123456789" };
mock.module("herdr", () => ({
  appHome: () => "/tmp/herdr home",
  spaces: () => [{ id: local ? "space" : "remote/space", machine: local ? null : "remote", tabs: [{ id: "tab" }] }],
  panes: () => model,
  terminals: () => hosts,
  exec: async (bin: string, argv: string[], opts: any) => {
    if (busy-- > 0) throw new Error("`herdr.exec`: 16 execs are running already");
    executions.push(argv);
    execCalls.push({ bin, argv, opts });
    return argv[1] === fail ? { code: 1, stderr: "handoff refused" }
      : { code: 0, stdout: JSON.stringify(saved) };
  },
  hc: async (argv: string[]) => {
    if (argv[0] === "get") { gets.push(argv[1]); return { code: 0, stdout: JSON.stringify({ pid: 123, foreground: { pid: 456 }, status: { state: status } }) }; }
    actions.push(argv);
    // A remote core answers with its own bare address; this app lists the terminal as "machine/address".
    model.push({ tab: "tab", pane: "new-terminal", terminal: argv.includes("--on") ? "remote/new-host" : "new-host", status: "idle" });
    hosts.push({ address: argv.includes("--on") ? "remote/new-host" : "new-host", status: "idle" });
    return { code: 0, stdout: JSON.stringify({ address: "new-host" }) };
  },
  run: (command: string, args: any) => {
    actions.push([command, args]);
    if (command === "pane.split") {
      model.push({ tab: "tab", pane: "new-native", mod: "omp-native" });
      hosts.push({ address: "native-host", labels: { "omp-native": args.props.id }, status: "idle" });
    }
  },
}));
const { switchCandidate, switchView } = await import("../mods/omp-native/switch-view.js");
beforeEach(() => {
  local = true; status = "idle"; fail = null; actions = []; executions = []; execCalls = []; gets = [];
  model = [{ tab: "tab", pane: "old", mod: "omp-native", focused: true }];
  hosts = [{ address: "host", labels: { "omp-native": "session", "herdr.tab": "tab" } }];
});
const toolsAt = async (on: string | null) => ({ bun: on ? "/remote/bin/bun" : "/bin/bun", home: on ? "/remote/home" : "/tmp/herdr home" });
const invoke = () => switchView("tab", "old", toolsAt, { session: "old" }, { sleep: async () => {} });
test("native to TUI preserves exact argv, environment and session before closing old pane", async () => {
  await invoke();
  const spawn = actions.find(a => a[0] === "run");
  expect(spawn).toContain(saved.cwd);
  expect(spawn.slice(spawn.indexOf("env"))).toEqual(["env", ...saved.env, saved.omp, ...saved.args, "--resume", saved.session]);
  expect(executions[1].slice(-3)).toEqual([saved.pid, saved.started, saved.session]);
  expect(actions.at(-1)).toEqual(["pane.close", { pane: "old" }]);
});
test("TUI to native carries identity gate and exact launch context", async () => {
  model = [{ tab: "tab", pane: "old", terminal: "tui", program: { key: "omp" }, focused: true }];
  hosts = [];
  await invoke();
  const split = actions.find(a => a[0] === "pane.split")[1];
  expect(split.props).toMatchObject({ cwd: saved.cwd, resume: saved.session, args: saved.args,
    launch: { omp: saved.omp, env: saved.env, owner: saved.pid, started: saved.started } });
  expect(executions.map(a => a[1])).toEqual(["inspect", "stop"]);
  expect(actions.at(-1)).toEqual(["pane.close", { pane: "old" }]);
});
test("working session is never inspected or stopped", async () => {
  status = "working";
  await expect(invoke()).rejects.toThrow("finish the current turn");
  expect(executions).toEqual([]);
  expect(actions).toEqual([]);
});
test("remote TUI to native runs handoff on that machine with its bun and app home", async () => {
  local = false;
  model = [{ tab: "tab", pane: "old", terminal: "remote/tui", program: { key: "omp" }, focused: true }];
  hosts = [];
  expect(switchCandidate("tab", "old")?.pane).toBe("old");
  await invoke();
  expect(gets).toEqual(["remote/tui"]);
  expect(execCalls.map(c => [c.bin, c.argv[0], c.opts.on])).toEqual([
    ["/remote/bin/bun", "/remote/home/mods/omp-native/handoff.ts", "remote"],
    ["/remote/bin/bun", "/remote/home/mods/omp-native/handoff.ts", "remote"]]);
  expect(executions.map(a => a[1])).toEqual(["inspect", "stop"]);
  expect(actions.find(a => a[0] === "pane.split")[1].props.launch.owner).toBe(saved.pid);
  expect(actions.at(-1)).toEqual(["pane.close", { pane: "old" }]);
});
test("remote native to TUI stops through the remote state file and starts the terminal there", async () => {
  local = false;
  hosts = [{ address: "remote/host", labels: { "omp-native": "session", "herdr.tab": "tab" } }];
  await invoke();
  expect(gets).toEqual(["remote/host"]);
  expect(executions[0]).toEqual(["/remote/home/mods/omp-native/handoff.ts", "inspect", "123", "/remote/home/data/omp-native/session.json"]);
  expect(execCalls.every(c => c.opts.on === "remote")).toBe(true);
  const spawn = actions.find(a => a[0] === "run");
  expect(spawn.slice(spawn.indexOf("--on"), spawn.indexOf("--on") + 2)).toEqual(["--on", "remote"]);
  expect(spawn.filter((_a: string, i: number) => spawn[i - 1] === "--label")).toEqual(["herdr.space=space", "herdr.tab=tab"]);
  expect(spawn.slice(spawn.indexOf("env"))).toEqual(["env", ...saved.env, saved.omp, ...saved.args, "--resume", saved.session]);
});
test("remote native host without a listed terminal is addressed with its machine", async () => {
  local = false;
  hosts = [];
  model = [{ tab: "tab", pane: "old", mod: "omp-native", focused: true }];
  await switchView("tab", "old", toolsAt, { session: "old" }, { sleep: async () => {} }).catch(() => {});
  expect(gets).toEqual(["remote/omp-native-session"]);
});
test("a machine without omp-native refuses before touching anything", async () => {
  local = false;
  const missing = async () => { throw new Error("install omp-native on remote too"); };
  await expect(switchView("tab", "old", missing, { session: "old" }, { sleep: async () => {} })).rejects.toThrow("install omp-native");
  expect(executions).toEqual([]);
  expect(actions).toEqual([]);
});
test("native to TUI in a split tab puts the terminal in the view's place, not at the tab's end, then closes the view", async () => {
  model = [{ tab: "tab", pane: "old", mod: "omp-native", focused: true }, { tab: "tab", pane: "other", terminal: "t-other", program: { key: "omp" } },
    { tab: "tab", pane: "under", terminal: "host" }];
  await invoke();
  const spawn = actions.find(a => a[0] === "run");
  expect(spawn).not.toContain("--label");
  const keep = actions.findIndex(a => a[0] === "terminal.keep");
  expect(actions[keep - 1]).toEqual(["pane.focus", { pane: "old" }]);
  expect(actions[keep]).toEqual(["terminal.keep", { terminal: "new-host", place: "right" }]);
  expect(actions.at(-1)).toEqual(["pane.close", { pane: "old" }]);
  expect(actions.some(a => a[0] === "pane.close" && a[1].pane === "other")).toBe(false);
});
test("native to TUI alone in its tab still adopts the terminal by labels, with its host beside it", async () => {
  model = [{ tab: "tab", pane: "old", mod: "omp-native", focused: true }, { tab: "tab", pane: "under", terminal: "host" }];
  await invoke();
  expect(actions.find(a => a[0] === "run")).toContain("--label");
  expect(actions.some(a => a[0] === "terminal.keep")).toBe(false);
});
test("TUI to native in a split tab names the pane it replaces, and touches no other pane", async () => {
  model = [{ tab: "tab", pane: "old", terminal: "tui", program: { key: "omp" }, focused: true }, { tab: "tab", pane: "other", terminal: "t-other", program: { key: "omp" } }];
  hosts = [];
  await invoke();
  expect(actions.find(a => a[0] === "pane.split")[1]).toMatchObject({ pane: "old", direction: "right", props: { replaces: "old" } });
  expect(actions.filter(a => a[0] === "pane.close")).toEqual([["pane.close", { pane: "old" }]]);
});
test("local switch passes no machine", async () => {
  await invoke();
  expect(execCalls.every(c => !("on" in c.opts))).toBe(true);
  expect(actions.find(a => a[0] === "run")).not.toContain("--on");
});
for (const operation of ["inspect", "stop"]) test(`${operation} refusal never replaces or closes original native pane`, async () => {
  fail = operation;
  await expect(invoke()).rejects.toThrow("handoff refused");
  expect(actions.some(a => ["run", "pane.close", "pane.split"].includes(a[0]))).toBe(false);
});
test("a core with every exec slot taken is asked again, and each handoff step still runs once", async () => {
  busy = 3;
  await invoke();
  expect(executions.map(a => a[1])).toEqual(["inspect", "stop"]);
});
test("a core that stays full fails before omp is stopped", async () => {
  busy = 1000;
  await expect(invoke()).rejects.toThrow("16 execs are running already");
  expect(executions).toEqual([]);
  busy = 0;
});
test("candidate excludes host terminals, other tabs and ambiguous unfocused TUI panes", () => {
  model = [{ tab: "tab", pane: "a", terminal: "a", program: { key: "omp" } },
    { tab: "tab", pane: "b", terminal: "b", program: { key: "omp" } },
    { tab: "elsewhere", pane: "foreign", mod: "omp-native" }];
  expect(switchCandidate("tab")).toBeNull();
  expect(switchCandidate("tab", "a")?.pane).toBe("a");
  hosts = [{ address: "a", labels: { "omp-native": "session" } }];
  expect(switchCandidate("tab", "a")).toBeNull();
  expect(switchCandidate("tab")?.pane).toBe("b");
});
