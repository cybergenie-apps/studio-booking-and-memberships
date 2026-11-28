import { z } from "zod";
import { admin,first,must } from "./database";
import type { AppRecord,Profile } from "./model";
import { assertManager,assertReader,recordById } from "./records";
import { parse,uuid } from "./validation";

export async function studioCashTerm(profile:Profile,input:unknown) {
  assertManager(profile);
  const form=parse(z.object({id:uuid,key:uuid,from:z.iso.date(),through:z.iso.date(),
    tender:z.enum(["cash","check","bank","other"]),reference:z.string().trim().max(180)}),input);
  const db=admin();
  assertReader(profile,await recordById(db,form.id));
  return first(must(await db.rpc("app_studio_cash_membership",{p_actor:profile.id,p_source:form.id,p_action:form.key,
    p_from:form.from,p_through:form.through,p_tender:form.tender,p_reference:form.reference})) as AppRecord|AppRecord[]);
}
