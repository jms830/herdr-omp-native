// A session on another machine: its host listens on that machine's loopback, and ssh
// forwards a local port to it, with the target `hc machine ls` gives.

/** ssh's arguments. It runs until the host (`pid`) ends there, so no tunnel outlives its host. */
export function tunnelArgs(machine, localPort, port, pid) {
  if (!machine?.target || machine.via) throw new Error(`${machine?.name ?? "that machine"} is not reached with plain ssh`);
  return ["-T", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15",
    "-o", "ControlMaster=no", "-o", "ControlPath=none", "-L", `127.0.0.1:${localPort}:127.0.0.1:${port}`,
    "--", machine.target, `sh -c 'while kill -0 ${Number(pid)} 2>/dev/null; do sleep 5; done'`];
}
