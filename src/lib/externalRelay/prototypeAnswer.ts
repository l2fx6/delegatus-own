import type { EphemeralAgentRun } from "@/lib/agent/ephemeral";
import { decidePrototype, prototypeDelivery, type PrototypeDelivery } from "@/lib/prototypeReview/decision";
import { deliverPrototypeDecision } from "@/lib/prototypeReview/deliveryWorker";
import { findPrototypeRound, withPrototypeState } from "@/lib/prototypeReview/store";
import { PrototypeError } from "@/lib/prototypeReview/input";
import type { PrototypeAnswerMatch } from "@/lib/prototypeReview/telegramAnswer";
import { prototypeWorld, type PrototypeWorld } from "@/lib/prototypeReview/world";

function answerHint(match: PrototypeAnswerMatch, original: string, reason?: string): string {
  const ref = `#proto-${match.round.id.slice(3, 11)}`;
  const words = original.replace(/#proto-[a-f0-9]{8}\b/gi, "");
  return /\b[a-z]{2,}\b/i.test(words) && !/[а-яіїєґ]/i.test(words)
    ? `Could not record ${ref}. Reply to the form with 1b, 2a; recommended; or your own words.`
    : `Не записав: ${ref}${reason ? ` — ${reason}` : ""}. Дайте reply на форму: 1b, 2a; рекомендовані; або своїми словами.`;
}

/** An owner control with the runner's normal lease and cancellation lifetime. */
export function runPrototypeAnswer(match: PrototypeAnswerMatch, replyTo: string, authorize: () => void,
  ports: { world?: PrototypeWorld; delivery?: PrototypeDelivery; telegramUserId?: string;
    recordedReply?: () => string | undefined; recordReply?: (text: string) => void; originalReply?: string } = {}): EphemeralAgentRun {
  let cancelled = false;
  const guard = () => { if (cancelled) throw new Error("cancelled"); authorize(); };
  const started = Date.now();
  const done = Promise.resolve().then(async () => {
    guard();
    const recorded = ports.recordedReply?.();
    if (recorded !== undefined) return { status: "done" as const, answer: { action: "reply", text: recorded, reply_to: replyTo }, durationMs: Date.now() - started, code: null, signal: null };
    const { round } = match;
    let text: string;
    if (match.error !== undefined) text = answerHint(match, ports.originalReply ?? "", match.error);
    else {
      try {
        if (await withPrototypeState(() => decidePrototype({ kind: "operator-in-process", authorize: guard, telegramUserId: ports.telegramUserId }, round.taskId, match.input, ports.world))) {
          // Authority is checked while saving. The durable operator decision
          // then uses the same background delivery and boot recovery as the web.
          deliverPrototypeDecision(round.taskId, round.id, { world: ports.world ?? prototypeWorld,
            delivery: ports.delivery ?? prototypeDelivery, now: Date.now });
        }
        const decision = findPrototypeRound(round.taskId, round.id)?.decision;
        if (!decision) throw new Error("decision unavailable");
        const choices = decision.chosen.length ? `варіанти ${decision.chosen.join(", ")}` : "";
        const answers = decision.answers?.map((a, i) => `${i + 1}${a.options.map(n => String.fromCharCode(97 + n)).join("")}${a.other ? "+" : ""}`).join(" ");
        const note = decision.comment ? ` Слова збережено дослівно: «${decision.comment.slice(0, 500)}${decision.comment.length > 500 ? "…» (повний текст у Delegatus)" : "»"}.` : "";
        const recorded = decision.recommendedWithReservation ? "рекомендовані з застереженням" : decision.skipped ? "рекомендовані"
          : decision.answers?.some(a => a.other || a.customText) || (!decision.chosen.length && decision.originalReply) ? "власні відповіді" : "";
        text = `✅ Записав рішення «${round.title}»: ${[recorded, choices, answers ? `відповіді ${answers}` : ""].filter(Boolean).join("; ")}.${note} ${decision.delivery.state === "no-orchestrator"
          ? "Оркестратора зараз немає; рішення збережено в Delegatus."
          : decision.delivery.state === "sent" ? "Оркестратор отримав його." : "Рішення збережено в Delegatus; стан доставки оркестратору — у вебрев’ю."}`;
      } catch (error) {
        guard();
        text = answerHint(match, ports.originalReply ?? match.input.originalReply ?? "", error instanceof PrototypeError ? error.message : "рішення зараз недоступне");
      }
    }
    guard();
    ports.recordReply?.(text);
    return { status: "done" as const, answer: { action: "reply", text, reply_to: replyTo }, durationMs: Date.now() - started, code: null, signal: null };
  }).catch(() => ({ status: cancelled ? "cancelled" as const : "failed" as const,
    answer: null, durationMs: Date.now() - started, code: null, signal: null }));
  // Done settles like an agent run even when the lease or authority was revoked.
  return { pid: null, identity: null, done, cancel: () => { cancelled = true; } };
}
