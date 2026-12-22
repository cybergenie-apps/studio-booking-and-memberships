import type { AppRecord, Charge, Entity, Profile } from "./model";
import { isLinkedMember,numberValue } from "./model";

export function allowedPayments(entity: Pick<Entity,"payments">, record: Pick<AppRecord,"data"|"status"|"hold_until"|"amount_cents">) {
  if (record.data.payment_status === "needs_review" || record.status==="payment_due" && !!record.data.pass ||
    (record.hold_until && Date.parse(record.hold_until) <= Date.now())) return [];
  const collected = numberValue(record.data.paid_cents);
  return (entity.payments ?? []).filter((rule) => rule.states.includes(record.status)).map((rule) => {
    const deposit = numberValue(record.data.deposit);
    const amount = rule.amount === "deposit" ? Math.max(0,deposit - collected)
      : Math.max(0,record.amount_cents - collected);
    return {...rule,amount};
  }).filter((rule) => rule.amount > 0);
}

export function isBillingPayer(row:Pick<AppRecord,"customer_id">,charge:Pick<Charge,"payer_profile_id"|"payer_customer_id"|"provider_customer">,
  profile?:Profile|null) {
  return isLinkedMember(profile,row) && charge.payer_customer_id===row.customer_id &&
    charge.payer_profile_id===profile?.id && !!charge.provider_customer;
}
