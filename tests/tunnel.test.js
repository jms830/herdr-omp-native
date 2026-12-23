import { expect, test } from "bun:test";
import { tunnelArgs } from "../mods/omp-native/tunnel.js";

test("the tunnel stays on loopback at both ends and ends with its host", () => {
  const args = tunnelArgs({ target: "ssh://me@box:2229" }, 4000, 5000, 77);
  expect(args[args.indexOf("-L") + 1]).toBe("127.0.0.1:4000:127.0.0.1:5000");
  expect(args.slice(args.indexOf("--") + 1)).toEqual(["ssh://me@box:2229", "sh -c 'while kill -0 77 2>/dev/null; do sleep 5; done'"]);
});

test("a machine reached with a command of its own is refused", () => {
  expect(() => tunnelArgs({ name: "wsl", target: "wsl.exe", via: true }, 1, 2, 3)).toThrow("wsl");
});
