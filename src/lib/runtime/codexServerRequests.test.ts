import { codexAttentionActions, projectCodexAttentionActions } from "./codexAttentionActions";
import { describe, expect, test } from "bun:test";
import { CodexPinnedProtocol } from "@/lib/accounts/codexPinnedProtocol";
import { decodeCodexServerRequest, encodeCodexServerResponse, resolveCodexAttentionResponse } from "./codexServerRequests";

const command = "item/commandExecution/requestApproval";
const permission = "item/permissions/requestApproval";
const question = "item/tool/requestUserInput";
const identity = { threadId: "thread", turnId: "turn", itemId: "item" };
const approval = { ...identity, startedAtMs: 1, command: "echo example" };
const questions = { ...identity, isBlocking: true, questions: [
  { id: "first", header: "First", question: "Which?", isOther: false, isSecret: false, options: [{ label: "A", description: "First choice" }] },
  { id: "second", header: "Second", question: "Why?", isOther: true, isSecret: false, options: null },
] };

describe.each(["0.154.0", "0.159.0", "0.162.1", "0.163.0", "0.164.0", "0.165.0", "0.166.0", "0.167.0"])("Codex %s request boundary", version => {
  const protocol = new CodexPinnedProtocol(version);
  test("decodes the complete request and refuses missing identity or malformed ingress", () => {
    expect(decodeCodexServerRequest(protocol, 7, command, approval)).toMatchObject({ id: 7, params: identity });
    for (const field of ["threadId", "turnId", "itemId", "startedAtMs"]) {
      const missing: Record<string, unknown> = { ...approval };
      delete missing[field];
      expect(() => decodeCodexServerRequest(protocol, 7, command, missing)).toThrow("server-params");
    }
    expect(() => decodeCodexServerRequest(protocol, Number.MAX_SAFE_INTEGER + 1, command, approval)).toThrow("safe integer");
    expect(() => decodeCodexServerRequest(protocol, "7", command, { ...approval, unexpected: true })).toThrow("server-params");
    expect(() => decodeCodexServerRequest(protocol, 7, "future/request", {})).toThrow("absent");
  });

  test("enforces offered decisions including session grants, cancel and exact amendments", () => {
    for (const decision of ["accept", "acceptForSession", "decline", "cancel"]) {
      expect(encodeCodexServerResponse(protocol, command, { decision }, { ...approval, availableDecisions: [decision] })).toEqual({ decision });
      expect(() => encodeCodexServerResponse(protocol, command, { decision }, { ...approval, availableDecisions: [] })).toThrow("not offered");
    }
    const amendment = ["echo", "example"];
    const decision = { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } };
    const params = { ...approval, proposedExecpolicyAmendment: amendment, availableDecisions: [decision] };
    expect(encodeCodexServerResponse(protocol, command, { decision }, params)).toEqual({ decision });
    expect(() => encodeCodexServerResponse(protocol, command, { decision }, approval)).toThrow("amendment was not offered");
    const network = { host: "example.test", action: "allow" };
    const networkDecision = { applyNetworkPolicyAmendment: { network_policy_amendment: network } };
    expect(encodeCodexServerResponse(protocol, command, { decision: networkDecision }, { ...approval, proposedNetworkPolicyAmendments: [network] })).toEqual({ decision: networkDecision });
    expect(() => encodeCodexServerResponse(protocol, command, { decision: networkDecision }, approval)).toThrow("network amendment");
    for (const decision of ["accept", "acceptForSession", "decline", "cancel"]) {
      expect(encodeCodexServerResponse(protocol, "item/fileChange/requestApproval", { decision }, { ...identity, startedAtMs: 1 })).toEqual({ decision });
    }
  });

  test("every offered UI action encodes against its request, including legacy denial and proposed policy rules", () => {
    const params = { ...approval, proposedExecpolicyAmendment: ["echo"], proposedNetworkPolicyAmendments: [{ host: "example.test", action: "allow" }] };
    const actions = codexAttentionActions(command, params);
    expect(actions.map(action => action.kind)).toContain("execpolicy");
    expect(actions.map(action => action.kind)).toContain("network");
    for (const action of actions) expect(encodeCodexServerResponse(protocol, command, action.response, params)).toEqual(action.response);
    const legacy = { conversationId: "thread", callId: "call", command: ["echo"], cwd: "/workspace", parsedCmd: [] };
    for (const action of codexAttentionActions("execCommandApproval", legacy)) {
      expect(encodeCodexServerResponse(protocol, "execCommandApproval", action.response, legacy)).toEqual(action.response);
    }
    expect(() => encodeCodexServerResponse(protocol, "execCommandApproval", { decision: "approved_mcp_policy_amendment" }, legacy)).toThrow("did not offer");
  });

  test("requires exact question IDs, preserves free text and refuses unoffered choices", () => {
    const answers = { first: { answers: ["A"] }, second: { answers: ["A free answer"] } };
    expect(encodeCodexServerResponse(protocol, question, { answers }, questions)).toEqual({ answers });
    expect(() => encodeCodexServerResponse(protocol, question, { answers: { first: answers.first } }, questions)).toThrow("exactly");
    expect(() => encodeCodexServerResponse(protocol, question, { answers: { ...answers, extra: answers.first } }, questions)).toThrow("exactly");
    expect(() => encodeCodexServerResponse(protocol, question, { answers: { ...answers, first: { answers: ["B"] } } }, questions)).toThrow("not offered");
    expect(() => decodeCodexServerRequest(protocol, 1, question, { ...questions, questions: [questions.questions[0], questions.questions[0]] })).toThrow("unique");
  });

  test.each(["", " \t\n"])("refuses a blank prompt %j before projection can drop its question", blank => {
    const params = { ...questions, questions: [
      { ...questions.questions[0]!, question: blank },
      questions.questions[1]!,
    ] };
    expect(() => decodeCodexServerRequest(protocol, 1, question, params)).toThrow("question prompts must be nonempty");
  });

  test.each(["", " \t\n"])("refuses a list of blank labels %j when custom answers are forbidden", blank => {
    const choice = { ...questions.questions[0]!, options: [{ label: blank, description: "Offered choice" }] };
    const params = { ...questions, questions: [choice] };
    expect(() => decodeCodexServerRequest(protocol, 1, question, params)).toThrow("no visible choices or custom answer");

    const answer = { answers: { first: { answers: ["Custom choice"] } } };
    for (const offered of [{ ...choice, isOther: true }, { ...choice, options: null }, { ...choice, options: [] }]) {
      const decoded = decodeCodexServerRequest(protocol, 1, question, { ...params, questions: [offered] });
      expect(encodeCodexServerResponse(protocol, question, answer, decoded.params)).toEqual(answer);
    }
  });

  test("grants only requested permission scopes", () => {
    const permissions = { network: { enabled: true }, fileSystem: { read: ["/workspace/input"], write: ["/workspace/output"] } };
    const params = { ...approval, command: undefined, cwd: "/workspace", permissions };
    delete (params as Record<string, unknown>).command;
    for (const scope of ["turn", "session"]) {
      expect(encodeCodexServerResponse(protocol, permission, { permissions, scope }, params)).toEqual({ permissions, scope });
      expect(encodeCodexServerResponse(protocol, permission, { permissions: {}, scope }, params)).toEqual({ permissions: {}, scope });
    }
    expect(() => encodeCodexServerResponse(protocol, permission, { permissions, scope: "forever" }, params)).toThrow("result");
    expect(() => encodeCodexServerResponse(protocol, permission, { permissions: { fileSystem: { read: null, write: ["/"] } }, scope: "turn" }, params)).toThrow("exceeds");
    expect(() => encodeCodexServerResponse(protocol, permission, { permissions: { network: { enabled: true } }, scope: "session" }, { ...params, permissions: {} })).toThrow("exceeds");
  });

  test("compact references retain exact values and refuse forged or incomplete selections", () => {
    const digest = "request-digest";
    const reference = (selection: Record<string, unknown>) => ({ codexResponse: { requestDigest: digest, ...selection } });
    const params = { ...identity, startedAtMs: 1, cwd: "/workspace", permissions: { fileSystem: { read: Array.from({ length: 110 }, (_, i) => `/workspace/${"p".repeat(70)}${i}`) } } };
    for (const [actionIndex, scope] of ["turn", "session"].entries()) {
      const expanded = resolveCodexAttentionResponse(permission, params, reference({ actionIndex }), digest);
      expect(expanded).toEqual({ permissions: params.permissions, scope });
      expect(encodeCodexServerResponse(protocol, permission, expanded, params)).toEqual(expanded);
    }
    const selection = reference({ answers: [{ options: [0] }, { custom: "  full custom text  " }] });
    const expanded = resolveCodexAttentionResponse(question, questions, selection, digest);
    expect(expanded).toEqual({ answers: { first: { answers: ["A"] }, second: { answers: ["  full custom text  "] } } });
    expect(encodeCodexServerResponse(protocol, question, expanded, questions)).toEqual(expanded);
    expect(() => resolveCodexAttentionResponse(permission, params, reference({ actionIndex: 0 }), "other-request")).toThrow("does not match");
    for (const actionIndex of [-1, 0.5, 3]) expect(() => resolveCodexAttentionResponse(permission, params, reference({ actionIndex }), digest)).toThrow("not offered");
    for (const answers of [[], [{ options: [9] }, { custom: "x" }], [{ options: [-1] }, { custom: "x" }], [{ options: [0], custom: "x" }, { custom: "x" }]]) {
      expect(() => resolveCodexAttentionResponse(question, questions, reference({ answers }), digest)).toThrow();
    }
    const forbidden = resolveCodexAttentionResponse(question, questions, reference({ answers: [{ custom: "not offered" }, { custom: "x" }] }), digest);
    expect(() => encodeCodexServerResponse(protocol, question, forbidden, questions)).toThrow("not offered");
  });
});

/* An approval reaches the operator as projected actions and returns as a
 * selection; the callback owner expands it and the codec checks it against the
 * request before it is written. Same path as the host, without a process. */
function roundTrip(protocol: CodexPinnedProtocol, params: Record<string, unknown>, kind: string) {
  const request = decodeCodexServerRequest(protocol, 41, command, params);
  const projected = projectCodexAttentionActions(command, request.params as Record<string, unknown>, "digest");
  const index = projected.findIndex(action => action.kind === kind);
  if (index < 0) throw new Error(`${kind} was not offered`);
  const answer = resolveCodexAttentionResponse(command, request.params as Record<string, unknown>, projected[index]!.response, "digest");
  return encodeCodexServerResponse(protocol, command, answer, request.params);
}

describe("command approval kinds across the 0.166.0 and 0.167.0 shapes", () => {
  const older = new CodexPinnedProtocol("0.166.0"), current = new CodexPinnedProtocol("0.167.0");
  const human = { ...approval, kind: "humanCommand", environmentId: null };

  test("command and stdin approvals round-trip every offered answer on both pins", () => {
    for (const protocol of [older, current]) {
      for (const kind of ["command", "writeStdin"]) {
        const params = { ...approval, kind, environmentId: null };
        expect(codexAttentionActions(command, params).map(action => action.kind)).toEqual(["accept", "acceptForSession", "decline", "cancel"]);
        for (const decision of ["accept", "acceptForSession", "decline", "cancel"]) expect(roundTrip(protocol, params, decision)).toEqual({ decision });
      }
    }
  });

  test("0.166.0 refuses a humanCommand request before it can be answered", () => {
    expect(() => decodeCodexServerRequest(older, 41, command, human)).toThrow("CLI 0.166.0 item/commandExecution/requestApproval server-params.kind");
    expect(() => encodeCodexServerResponse(older, command, { decision: "accept" }, human)).toThrow("server-params.kind");
  });

  test("0.167.0 offers a humanCommand only accept, decline and cancel, and round-trips each", () => {
    const proposals = { ...human, proposedExecpolicyAmendment: ["echo"], proposedNetworkPolicyAmendments: [{ host: "example.test", action: "allow" }] };
    for (const params of [human, proposals]) {
      expect(codexAttentionActions(command, params).map(action => action.kind)).toEqual(["accept", "decline", "cancel"]);
      for (const decision of ["accept", "decline", "cancel"]) expect(roundTrip(current, params, decision)).toEqual({ decision });
      expect(() => roundTrip(current, params, "acceptForSession")).toThrow("acceptForSession was not offered");
    }
  });

  test("0.167.0 refuses a broader answer to a humanCommand even when the request lists it", () => {
    const listed = { ...human, availableDecisions: ["accept", "acceptForSession", "decline", "cancel"] };
    expect(codexAttentionActions(command, listed).map(action => action.kind)).toEqual(["accept", "decline", "cancel"]);
    const only = "Codex human command approval accepts only accept, decline or cancel";
    expect(() => encodeCodexServerResponse(current, command, { decision: "acceptForSession" }, listed)).toThrow(only);
    expect(() => encodeCodexServerResponse(current, command, { decision: "acceptForSession" }, human)).toThrow(only);
    const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["echo"] } };
    expect(() => encodeCodexServerResponse(current, command, { decision: amendment }, { ...human, proposedExecpolicyAmendment: ["echo"] })).toThrow(only);
    // The narrowing keys on the kind: a command approval keeps its session grant.
    expect(encodeCodexServerResponse(current, command, { decision: "acceptForSession" }, { ...listed, kind: "command" })).toEqual({ decision: "acceptForSession" });
  });
});
