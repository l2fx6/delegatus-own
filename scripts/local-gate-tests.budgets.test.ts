import { expect, fixture, mkdirSync, path, source, spyOn, test, touchedTests, writeFileSync } from "./local-gate-tests.fixture";

test.each([
  { file: "src/lib/pipelines/stagePullRequest.test.ts", expected: 600_000 },
  { file: "example.test.ts", expected: 300_000 },
  { file: "src/lib/pipelines/stagePullRequest.test.ts", expected: 5_000, budgets: { fileMs: 5_000, runMs: 60_000 } },
  { file: "src/lib/pipelines/stagePullRequest.test.ts", expected: 18_900,
    budgets: { fileMs: 300_000, runMs: 20_000, fileOverrides: { "src/lib/pipelines/stagePullRequest.test.ts": 600_000 } } },
])("file allowance reaches both owned runners and respects caller/run limits: %j", async ({ file, expected, budgets }) => {
  const f = fixture(source(true));
  mkdirSync(path.dirname(path.join(f.dir, file)), { recursive: true });
  writeFileSync(path.join(f.dir, file), source(true));
  const allowances: Array<{ inner: number; outer: number }> = [];
  const spawn = Bun.spawn;
  const launch = spyOn(Bun, "spawn").mockImplementation(((...args: Parameters<typeof Bun.spawn>) => {
    const options: unknown = args[0];
    if (typeof options === "object" && options !== null && "cmd" in options && "env" in options
      && Array.isArray(options.cmd) && options.cmd.includes(`./${file}`)
      && typeof options.env === "object" && options.env !== null && "LLV_OWNED_RUN_TIMEOUT_MS" in options.env) allowances.push({
      inner: Number(options.env.LLV_OWNED_RUN_TIMEOUT_MS), outer: Number(options.cmd[3]),
    });
    return spawn(...args);
  }) as typeof Bun.spawn);
  try {
    const result = await touchedTests(f.dir, f.base, [file], {
      env: f.env, log: () => {}, now: (() => {
        let calls = 0;
        return () => calls++ === 0 ? 0 : 1_100;
      })(),
      ...(budgets ? { budgets } : {}),
    });
    expect(result.introduced).toHaveLength(0);
    expect(allowances).toHaveLength(1);
    expect(allowances[0]!.inner).toBe(expected);
    expect(allowances[0]!.outer).toBe(expected + 5_000);
    expect(allowances[0]!.outer).toBe(allowances[0]!.inner + 5_000);
  } finally { launch.mockRestore(); }
});
