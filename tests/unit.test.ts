import { parseEnv } from "node:util";
import { prepareTwilioSms, submitTwilioSms, twilioInboundMessageTime } from "../lib/twilio";
import { weeklySlots } from "../lib/weekly-sessions";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { definition } from "../lib/definition";
import type { AppDefinition, Entity } from "../lib/model";
import { allowedPayments } from "../lib/payment-rules";
import { csvCell, readCsv } from "../lib/csv";
import { e164, localInput, moneyCents, normalizeDraft, toInstant, totalAmount } from "../lib/validation";

const app:AppDefinition = definition;
test("vertical forms and transitions only reference supported business records", () => {
  const kinds = new Set(app.entities.map(({key})=>key));
  assert.equal(kinds.size,app.entities.length);
  for (const entity of app.entities) {
    for (const field of entity.fields) if(field.target) assert.ok(kinds.has(field.target),entity.key+"."+field.key);
    for (const next of Object.values(entity.flow ?? {})) {
      assert.ok(next.every((state)=>entity.states.includes(state)),entity.key);
    }
    if(entity.reserve?.occurrence) assert.ok(entity.fields.some(({key})=>key===entity.reserve?.occurrence),entity.key);
    for(const link of entity.conversion ?? []) assert.ok(kinds.has(link.target),entity.key);
  }
  for (const mode of app.intake) {
    const entity = app.entities.find(({key})=>key===mode.kind)!;
    assert.ok(entity?.states.includes(mode.status),mode.key);
    assert.ok(mode.fields.every((key)=>entity.fields.some((field)=>field.key===key)),mode.key);
    if (mode.catalog) assert.ok(kinds.has(mode.catalog));
  }
});
test("locations normalize daylight-saving gaps and overlaps", () => {
  assert.equal(toInstant("2026-03-08T01:30","America/Los_Angeles"),"2026-03-08T09:30:00.000Z");
  assert.throws(()=>toInstant("2026-03-08T02:30","America/Los_Angeles"),/does not occur/);
  assert.throws(()=>toInstant("2026-02-31T12:00","America/Los_Angeles"),/calendar date/);
  assert.equal(toInstant("2026-11-01T01:30","America/Los_Angeles"),"2026-11-01T08:30:00.000Z");
  assert.equal(localInput("2026-11-01T09:30:00Z","America/Los_Angeles"),"2026-11-01T01:30");
});
test("totals use integer cents and enforce bounds", () => {
  assert.equal(moneyCents("10.03"),1003);
  assert.throws(()=>moneyCents("1.001"),/two decimals/);
  assert.equal(totalAmount({discount:500,tax_percent:10,fees:250,line_items:[
    {description:"Work",quantity:3,unit_cents:2050},
  ]}),6465);
});
test("form normalization rejects empty required fields and preserves server-derived fields", () => {
  const entity:Entity = {key:"sample",label:"Sample",plural:"Samples",description:"Demo",icon:"inbox",section:"operations",
    fields:[{key:"guest",label:"Guest",type:"text",required:true}],states:["new"]};
  assert.throws(()=>normalizeDraft(entity,{title:"Sample",kind:"sample",data:{guest:""}},"UTC"),/required/);
  const previous = {data:{guest:"Avery",paid_cents:340}};
  assert.deepEqual(normalizeDraft(entity,{title:"Sample",kind:"sample",data:{paid_cents:0}},"UTC",previous),
    {guest:"Avery",paid_cents:340,timezone:"UTC"});
});
test("CSV round trips quoted values safely and blocks spreadsheet formula execution", () => {
  assert.deepEqual(readCsv('title,note\r\n"Avery, Casey","Line 1\nLine ""2"""'),[{title:"Avery, Casey",note:'Line 1\nLine "2"'}]);
  assert.throws(()=>readCsv("title,title\nA,B"),/unique/);
  assert.equal(csvCell("=SUM(A1:A2)"),'"\'=SUM(A1:A2)"');
});
test("deposit and balance rules use posted payments and exclude expired holds", () => {
  const entity:Pick<Entity,"payments"> = {payments:[{purpose:"deposit",label:"Deposit",states:["accepted"],amount:"deposit"},
    {purpose:"balance",label:"Balance",states:["accepted"],amount:"balance"}]};
  const row = {status:"accepted",amount_cents:1500,hold_until:null,data:{deposit:300,paid_cents:300}};
  assert.deepEqual(allowedPayments(entity,row).map(({amount})=>amount),[1200]);
  assert.equal(allowedPayments(entity,{...row,hold_until:"2000-01-01T00:00:00Z"}).length,0);
});
test("phone numbers normalize country codes for transactional consent", () => {
  assert.equal(e164("(415) 555-0101"),"+14155550101");
  assert.equal(e164("+44 20 7946 0018"),"+442079460018");
  assert.equal(e164("not a phone"),"");
});

test("weekly copies keep local time through daylight-saving changes", () => {
  const zone = "America/Los_Angeles";
  const [shifted] = weeklySlots("2026-03-01T17:00:00Z","2026-03-01T18:00:00Z",zone,1);
  assert.equal(shifted.startsAt,"2026-03-08T16:00:00.000Z");
  assert.equal(shifted.endsAt,"2026-03-08T17:00:00.000Z");
  const [skipped] = weeklySlots("2026-03-01T10:30:00Z","2026-03-01T11:30:00Z",zone,1);
  assert.match(skipped.issue ?? "",/clock change/);
});

test("rolling schedules retain local time and skip blackout dates", async () => {
  const {rollingSlots} = await import("../lib/weekly-sessions");
  const slots = rollingSlots({start:"2026-03-01T17:00:00Z",end:"2026-03-01T18:00:00Z",zone:"America/Los_Angeles",
    today:"2026-03-01",from:"2026-03-01",days:22,cadence:"weekly",blackouts:["2026-03-15"]});
  assert.deepEqual(slots.map(slot=>slot.day),["2026-03-08","2026-03-22"]);
  assert.equal(slots[0].startsAt,"2026-03-08T16:00:00.000Z");
});

test("studio presets map CSV file formats and report invalid credit counts", async () => {
  const {studioCsvRows} = await import("../lib/studio-import-format");
  const mindbody=studioCsvRows("Mindbody","Client First Name,Client Last Name,Client Email,Pricing Option,Sessions Remaining\nAvery,One,avery@example.test,Five classes,3");
  const momence=studioCsvRows("Momence","Name,Member email,Pass Name,Credits Left\nTaylor,taylor@example.test,Morning classes,7");
  const walla=studioCsvRows("Walla","Client Name,Client Email,Pricing Plan,Remaining Credits\nAvery,avery@example.test,Five classes,two");
  assert.equal(mindbody[0].balance,3);
  assert.equal(momence[0].balance,7);
  assert.match(walla[0].issue,/remaining credit/);
});

test("Twilio sends a form request and separates accepted, retryable, and unknown results", async (t) => {
  const environment = {
    APP_URL: "https://example.invalid",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const job = {
    id: "54fa5f34-1ccb-47c1-8a91-939f98a43607",
    recipient: "+14155550113",
    body: "A & B. Reply STOP to opt out.",
  };
  assert.throws(() => prepareTwilioSms({ ...job, body: "x".repeat(1601) }), /1,600 characters/);
  const message = prepareTwilioSms(job);
  const sid = "SM" + "1".repeat(32);
  let response: Response | Error = Response.json({ sid, status: "queued" }, { status: 201 });
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + environment.TWILIO_ACCOUNT_SID + "/Messages.json");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), {
      From: environment.TWILIO_PHONE_NUMBER,
      To: job.recipient,
      Body: job.body,
      StatusCallback: environment.APP_URL + "/api/webhooks/twilio/status?job=" + job.id,
    });
    if (response instanceof Error) throw response;
    return response;
  });

  assert.deepEqual(await submitTwilioSms(message), { status: "sent", id: sid, error: null });
  response = new Response(null, { status: 429 });
  assert.equal((await submitTwilioSms(message)).status, "retry");
  response = new Response(null, { status: 400 });
  assert.equal((await submitTwilioSms(message)).status, "failed");
  response = new Response(null, { status: 503 });
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  response = new Error("Synthetic connection failure");
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  assert.equal(fetchMock.mock.callCount(), 5);
});

test("Twilio consent uses the verified inbound Message resource time", async (t) => {
  const environment = {
    INTEGRATIONS_MODE: "live",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const message = {
    sid: "SM" + "1".repeat(32),
    account_sid: environment.TWILIO_ACCOUNT_SID,
    direction: "inbound",
    from: "+14155550113",
    to: environment.TWILIO_PHONE_NUMBER,
    date_created: "Sun, 29 Nov 2026 10:25:00 +0000",
  };
  let response = Response.json(message);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + message.account_sid + "/Messages/" + message.sid + ".json");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    return response;
  });

  assert.equal(await twilioInboundMessageTime(message.sid, message.from), "2026-11-29T10:25:00.000Z");
  response = Response.json({ ...message, to: "+14155550121" });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = Response.json({ ...message, date_created: null });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = new Response(null, { status: 503 });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
});

test("browser configuration rejects non-demo and non-loopback targets before launching", () => {
  const demo = {...process.env,APP_URL:"http://127.0.0.1:3180",NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:54321",
    INTEGRATIONS_MODE:"demo",VERCEL_ENV:""};
  const inspect = 'import config from "./playwright.config.ts"; console.log(config.use.baseURL,process.env.APP_URL);';
  const load = (overrides:Record<string,string|undefined>) => spawnSync(process.execPath,["--import","tsx","--input-type=module","--eval",inspect],{
    env:{...demo,...overrides},encoding:"utf8",
  });
  assert.equal(load({}).status,0,"A locally configured demo is accepted.");
  const alias = load({APP_URL:"http://localhost:3180"});
  assert.equal(alias.status,0);
  assert.equal(alias.stdout.trim(),"http://127.0.0.1:3180 http://127.0.0.1:3180","Workers and the child use the same loopback address.");
  for (const overrides of [
    {APP_URL:"https://studio.example.invalid"},
    {NEXT_PUBLIC_SUPABASE_URL:"https://studio-db.example.invalid"},
    {INTEGRATIONS_MODE:"disabled"},
    {VERCEL_ENV:"production"},
  ]) {
    const result = load(overrides);
    assert.equal(result.status,1,"An unsafe browser config must fail while loading.");
    assert.match(result.stderr,/Browser tests require demo mode and loopback/);
  }
});

test("local setup surfaces warnings and startup errors without showing keys",{skip:process.platform==="win32"},() => {
  const cwd = mkdtempSync(join(tmpdir(),"studio-cli-test-"));
  try {
    const bin = join(cwd,"node_modules",".bin");
    mkdirSync(bin,{recursive:true});
    writeFileSync(join(bin,"supabase"),[
      "#!/usr/bin/env node",
      'console.error("WARN: The local Auth setting is deprecated.");',
      'console.log("Failed to start Docker because the API port is occupied.");',
      'console.log(\'SUPABASE_SERVICE_ROLE_KEY="synthetic-sensitive-value"\');',
      "process.exit(1);",
    ].join("\n"),{mode:0o700});
    const setup = fileURLToPath(new URL("../scripts/local.mjs",import.meta.url));
    const result = spawnSync(process.execPath,[setup],{cwd,encoding:"utf8"});
    assert.equal(result.status,1);
    assert.match(result.stderr,/local Auth setting is deprecated/);
    assert.match(result.stderr,/API port is occupied/);
    assert.doesNotMatch(result.stderr,/synthetic-sensitive-value/);
    writeFileSync(join(cwd,".env.local"),'INTEGRATIONS_MODE="demo"\nNEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321"\n');
    const retry = spawnSync(process.execPath,[setup],{cwd,encoding:"utf8"});
    assert.match(retry.stderr,/API port is occupied/,"A quoted demo configuration can retry setup.");
  } finally {
    rmSync(cwd,{recursive:true,force:true});
  }
});

test("local setup preserves quoted demo settings across successful reruns",{skip:process.platform==="win32"},() => {
  const cwd = mkdtempSync(join(tmpdir(),"studio-cli-rerun-"));
  try {
    const bin = join(cwd,"node_modules",".bin");
    mkdirSync(bin,{recursive:true});
    const status = 'API_URL="http://127.0.0.1:54321"\nPUBLISHABLE_KEY="synthetic-publishable"\nSECRET_KEY="synthetic-service"';
    writeFileSync(join(bin,"supabase"),"#!/usr/bin/env node\nif (process.argv[2] === 'status') console.log("+JSON.stringify(status)+");\n",{mode:0o700});
    writeFileSync(join(bin,"npm"),"#!/usr/bin/env node\nprocess.exit(0);\n",{mode:0o700});
    const demoEnv = {INTEGRATIONS_MODE:"demo",NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:54321",
      APP_LINK_SECRET:"synthetic#booking-link-for-a-local-test",CRON_SECRET:"synthetic#cron",
      STRIPE_WEBHOOK_SECRET:"synthetic#webhook"};
    const envPath = join(cwd,".env.local");
    writeFileSync(envPath,Object.entries(demoEnv).map(([key,value])=>key+"="+JSON.stringify(value)).join("\n"));
    const setup = fileURLToPath(new URL("../scripts/local.mjs",import.meta.url));
    for (let run=0;run<2;run++) {
      const result = spawnSync(process.execPath,[setup],{cwd,encoding:"utf8",env:{...process.env,PATH:bin+":"+process.env.PATH}});
      assert.equal(result.status,0,result.stderr);
      const saved = parseEnv(readFileSync(envPath,"utf8"));
      for (const [key,value] of Object.entries(demoEnv)) assert.equal(saved[key],value,key);
    }
  } finally {
    rmSync(cwd,{recursive:true,force:true});
  }
});
