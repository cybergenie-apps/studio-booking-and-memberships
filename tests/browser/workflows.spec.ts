import { test, expect, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { definition } from "../../lib/definition";
import type { AppRecord } from "../../lib/model";
import { localInput } from "../../lib/validation";
import { weeklySlots } from "../../lib/weekly-sessions";

const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;vendor:string;ownerEmail:string;vendorEmail:string;guestEmail:string;
  otherEmail:string;scopedEmail:string;password:string;unusedAt:string;unusedEnd:string;
};
const zone = "America/Los_Angeles";
const dialog = (page:Page) => page.getByRole("dialog");
const uniqueEmail = (prefix:string) => prefix+"-"+randomUUID().slice(0,8)+"@example.test";

const testWithGuest = test.extend<{guest:Page}>({
  guest: async ({browser,baseURL},runWithGuest) => {
    const page = await browser.newPage({baseURL,viewport:{width:1360,height:940}});
    try { await runWithGuest(page); }
    finally { await page.close(); }
  },
});

async function signIn(page:Page,email=fixture.ownerEmail) {
  await page.goto("/sign-in");
  await page.getByLabel("Email",{exact:true}).fill(email);
  await page.getByLabel("Password",{exact:true}).fill(fixture.password);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible({timeout:30000});
}
async function contact(page:Page,name:string,email:string) {
  await page.getByLabel("Name",{exact:true}).fill(name);
  await page.getByLabel("Email",{exact:true}).fill(email);
}
async function save(page:Page,button:string) {
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/record" &&
    response.request().method() === "POST");
  await dialog(page).getByRole("button",{name:button,exact:true}).click();
  const response = await request;
  expect(response.ok(),await response.text()).toBeTruthy();
  return await response.json() as AppRecord;
}
async function chooseRow(page:Page,type:string,title:string) {
  await page.getByTestId("nav-"+type).click();
  await page.locator(".table-record").filter({hasText:title}).click();
  await expect(dialog(page).getByRole("heading",{name:title,exact:true})).toBeVisible();
}
async function openLink(page:Page) {
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Create customer link",exact:true}).click();
  await expect(dialog(page).getByRole("link",{name:"Open customer link"})).toBeVisible();
  return await dialog(page).getByLabel("Customer link",{exact:true}).inputValue();
}
async function accept(page:Page,button:string) {
  await page.getByRole("button",{name:button,exact:true}).click();
  await page.getByLabel("Full name",{exact:true}).fill("Avery Test Guest");
  await page.getByLabel("I agree to the terms shown above.").check();
  await page.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await expect(page.getByText("Accepted by Avery Test Guest.")).toBeVisible();
}
async function pay(page:Page,button:RegExp) {
  await page.getByRole("button",{name:button}).click();
  await expect(page.getByRole("heading",{name:"Local test checkout"})).toBeVisible();
  await page.getByRole("button",{name:"Complete test payment",exact:true}).click();
  await expect(page.getByText("Test payment recorded. No money was collected.")).toBeVisible();
}
function timeFields(page:Page) {
  return Promise.all([
    dialog(page).getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone)),
    dialog(page).getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone)),
  ]);
}

test("operator workspace and public flow render on desktop and mobile",async ({page}) => {
  mkdirSync("artifacts",{recursive:true});
  const consoleErrors:string[]=[];
  page.on("pageerror",(error)=>consoleErrors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading",{name:definition.headline})).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.screenshot({path:"artifacts/desktop-workspace.png",fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("button",{name:"Open navigation"})).toBeVisible();
  await page.getByRole("button",{name:"Open navigation"}).click();
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Overview",exact:true}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({path:"artifacts/mobile-workspace.png",fullPage:true});
  await page.goto("/request");
  await expect(page.getByRole("heading",{name:definition.intake[0].label,exact:true})).toBeVisible();
  if (definition.intake[0] && "catalog" in definition.intake[0]) {
    await expect(page.getByText("Loading availability…")).toHaveCount(0,{timeout:30000});
  }
  await page.screenshot({path:"artifacts/mobile-request.png",fullPage:true});
  expect(consoleErrors).toEqual([]);
});

test("basic CSV preview, repeatable imports, and export through operator API",async ({page}) => {
  await signIn(page);
  const csv = 'import_key,title,email,notes\nfixture_csv,"Import QA Contact",import-qa@example.test,"Test, with punctuation"';
  const preview = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:true}});
  expect(preview.ok(),await preview.text()).toBeTruthy();
  const rows = await preview.json();
  expect(["ready","already imported"]).toContain(rows[0].status);
  await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  const repeated = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  expect((await repeated.json())[0].status).toBe("already imported");
  const result = await page.request.get("/api/export?kind=customer");
  expect(result.ok()).toBeTruthy();
  expect(await result.text()).toContain("Import QA Contact");
});

testWithGuest("category workflow from public form to a persisted outcome",async ({page,guest}) => {
  const email = uniqueEmail("public");
  const slug:string = definition.slug;
  if (slug === "venue-booking") {
    await guest.goto("/request?mode=inquiry");
    await contact(guest,"Avery Event",email);
    await guest.getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone));
    await guest.getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone));
    await guest.getByLabel("Occasion",{exact:true}).fill("Team appreciation");
    await guest.getByRole("button",{name:"Send inquiry",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await expect(guest.getByRole("heading",{name:"Inquiry from Avery Event"})).toBeVisible();

    await signIn(page);
    await chooseRow(page,"inquiry","Inquiry from Avery Event");
    await dialog(page).getByRole("button",{name:"Create event from inquiry",exact:false}).click();
    await dialog(page).getByLabel("Name",{exact:true}).fill("Avery private dinner");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("proposed");
    await dialog(page).getByLabel("Garden Room",{exact:true}).check();
    await dialog(page).getByLabel("Total",{exact:true}).fill("1600");
    await dialog(page).getByLabel("Deposit",{exact:true}).fill("350");
    await dialog(page).getByLabel("Proposal and contract terms",{exact:true}).fill("Please confirm the date and deposit.");
    const event = await save(page,"Create event");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept proposal");
    await pay(guest,/^Pay deposit/);
    await page.goto("/workspace?record="+event.id);
    await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue("accepted");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("confirmed");
    const outcome = await save(page,"Save changes");
    expect(outcome.status).toBe("confirmed");
    expect(outcome.data.paid_cents).toBe(35000);
    await page.goto("/workspace/print?id="+event.id);
    await expect(page.getByRole("heading",{name:"Avery private dinner"})).toBeVisible();
    await expect(page.getByText(/Banquet event order/)).toBeVisible();
    return;
  }
  if (slug === "home-service-ops") {
    await guest.goto("/request?mode=request");
    await contact(guest,"Avery Home",email);
    await guest.getByLabel("Service address",{exact:true}).fill("77 Demo Service Lane");
    await guest.getByLabel("What needs to be done",{exact:true}).fill("Inspect the filter and thermostat.");
    await guest.getByRole("button",{name:"Send request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await signIn(page);
    await chooseRow(page,"request","Service request from Avery Home");
    await dialog(page).getByRole("button",{name:"Draft an estimate",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("sent");
    await dialog(page).getByLabel("Total",{exact:true}).fill("140");
    const estimate = await save(page,"Create estimate");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept estimate");
    await page.goto("/workspace?record="+estimate.id);
    await dialog(page).getByRole("button",{name:"Schedule a job",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Riley Chen",{exact:true}).check();
    await timeFields(page);
    const job = await save(page,"Create job");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("completed");
    await dialog(page).getByLabel("Work performed",{exact:true}).fill("Replaced filter and verified thermostat.");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Create invoice",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("open");
    const invoice = await save(page,"Create invoice");
    expect(invoice.parent_id).toBe(job.id);
    await guest.goto(await openLink(page));
    await pay(guest,/^Pay invoice/);
    await expect(guest.getByRole("main").getByText("Paid",{exact:true}).first()).toBeVisible();
    return;
  }
  if (slug === "tenant-maintenance") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Suite 204/}).check();
    await contact(guest,"Avery Tenant",email);
    await guest.getByLabel("What needs attention",{exact:true}).fill("The door won’t latch.");
    await guest.getByLabel("Photo (optional)",{exact:true}).setInputFiles("public/cyber-genie.png");
    await guest.getByRole("button",{name:"Submit maintenance request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    const portal = guest.url();
    const title = "Maintenance request · Suite 204 · Executive office";
    await signIn(page);
    await chooseRow(page,"ticket",title);
    await dialog(page).getByRole("button",{name:"Activity",exact:true}).click();
    await expect(dialog(page).getByRole("link",{name:"cyber-genie.png"})).toBeVisible();
    await dialog(page).getByRole("button",{name:"Details",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("triaged");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("awaiting_approval");
    await dialog(page).getByLabel("Requested approval amount",{exact:true}).fill("95");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("approved");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Assigned team member",{exact:true}).selectOption({label:"Sam Rivera"});
    await timeFields(page);
    const ticket = await save(page,"Save changes");
    const vendorContext = await page.context().browser()!.newContext({baseURL:process.env.APP_URL});
    const vendor = await vendorContext.newPage();
    try {
      await signIn(vendor,fixture.vendorEmail);
      const denied = await vendor.request.get("/api/record?id="+fixture.ids.otherRecord);
      expect(denied.status()).toBe(404);
      await vendor.goto("/workspace?record="+ticket.id);
      await dialog(vendor).getByLabel("Status",{exact:true}).selectOption("completed");
      await dialog(vendor).getByLabel("Work completed",{exact:true}).fill("Door closer adjusted.");
      const done = await save(vendor,"Save changes");
      expect(done.data.internal_notes).toBeUndefined();
    } finally { await vendorContext.close(); }
    await guest.goto(portal);
    await expect(guest.getByText("Door closer adjusted.",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "tour-booking") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Evening Harbor Kayak/}).check();
    await contact(guest,"Avery Kayaker",email);
    await guest.getByRole("button",{name:"Reserve places",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await guest.getByRole("button",{name:"Sign waiver",exact:true}).click();
    await guest.getByLabel("Full name",{exact:true}).fill("Avery Kayaker");
    await guest.getByLabel("I agree to the terms shown above.").check();
    await guest.getByRole("button",{name:"Submit signed waiver",exact:true}).click();
    await expect(guest.getByText("Waiver recorded.",{exact:true})).toBeVisible();
    await pay(guest,/^Pay for booking/);
    const unavailable = await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"reservation",
      offer:fixture.ids.offer, name:"Competing guest",email:uniqueEmail("competition"),data:{quantity:1}}});
    expect(unavailable.status()).toBe(409);
    expect((await unavailable.json()).code).toBe("CAPACITY");
    await signIn(page);
    await chooseRow(page,"reservation","Booking · Evening Harbor Kayak");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    const booking = await save(page,"Save changes");
    expect(booking.status).toBe("checked_in");
    await page.goto("/workspace/print?id="+fixture.ids.offer);
    await expect(page.getByRole("heading",{name:"Guest manifest"})).toBeVisible();
    await expect(page.getByText("Signed",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "studio-booking") {
    await guest.goto("/request?mode=plan");
    await guest.getByRole("radio",{name:/Foundations Membership/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Choose this plan",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await pay(guest,/^Buy membership or pack/);
    await guest.screenshot({path:"artifacts/active-membership.png",animations:"disabled",fullPage:true});
    await guest.getByRole("link",{name:"Book with this pass",exact:true}).click();
    await guest.getByRole("radio",{name:/Evening Flow/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Request a spot",exact:true}).click();
    await expect(guest.getByText(/on the waitlist/)).toBeVisible();
    await guest.screenshot({path:"artifacts/class-waitlist.png",animations:"disabled",fullPage:true});
    await signIn(page);
    await chooseRow(page,"enrollment","Existing Evening Flow enrollment");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("cancelled");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Close record",exact:true}).click();
    await chooseRow(page,"enrollment","Enrollment · Evening Flow");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("reserved");
    const reserved = await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    await save(page,"Save changes");
    await page.goto("/workspace?record="+reserved.data.pass);
    await expect(dialog(page).getByText(/1 class credits used.*4 remaining/)).toBeVisible();
    await page.screenshot({path:"artifacts/membership-credits.png",animations:"disabled",fullPage:true});
    return;
  }
  throw new Error("Unknown application workflow");
});

test("weekly studio series reports a room conflict and skips duplicates",async ({page}) => {
  await signIn(page);
  const workspace = async () => (await (await page.request.get("/api/workspace")).json() as {records:AppRecord[]}).records;
  const source = (await workspace()).find((record) => record.id === fixture.ids.offer)!;
  const [openSlot, busySlot] = weeklySlots(source.starts_at!,source.ends_at!,zone,2);
  const blocked = await page.request.post("/api/record",{data:{kind:"session",title:"Studio training",status:"open",
    data:{location:fixture.ids.site,room:fixture.ids.room,starts_at:busySlot.startsAt,ends_at:busySlot.endsAt,capacity:8}}});
  expect(blocked.ok(),await blocked.text()).toBeTruthy();

  await chooseRow(page,"session","Evening Flow");
  const editor = dialog(page);
  await editor.getByRole("button",{name:"Repeat weekly",exact:true}).click();
  await editor.getByLabel("Number of weekly copies").fill("2");
  await editor.getByRole("button",{name:"Create weekly copies"}).click();
  await expect(editor.getByText(/· Created$/)).toBeVisible();
  await expect(editor.getByText(/· Scheduling conflict$/)).toBeVisible();
  await page.screenshot({path:"artifacts/weekly-session-series.png",animations:"disabled",fullPage:true});

  await editor.getByRole("button",{name:"Create weekly copies"}).click();
  await expect(editor.getByText(/· Already scheduled$/)).toBeVisible();
  const copies = (await workspace()).filter((row) => row.kind === "session" && row.title === source.title && row.id !== source.id);
  expect(copies).toHaveLength(1);
  expect(Date.parse(copies[0].starts_at!)).toBe(Date.parse(openSlot.startsAt));
  expect(copies[0].data.instructor).toBe(source.data.instructor);
  expect(copies[0].data.public).toBe(true);
});

test("signed webhook boundary and local outbox reject unauthorized calls",async ({page}) => {
  const badPayment = await page.request.post("/api/webhooks/stripe",{data:{id:"fixture"}});
  expect(badPayment.status()).toBe(400);
  const badText = await page.request.post("/api/webhooks/twilio/sms",{form:{MessageSid:"fixture"}});
  expect(badText.status()).toBe(400);
  expect((await page.request.get("/api/cron")).status()).toBe(401);
  await signIn(page);
  const processed = await page.request.post("/api/outbox/run",{data:{}});
  expect(processed.ok(),await processed.text()).toBeTruthy();
  expect((await processed.json()).claimed).toBeGreaterThan(0);
});


test("studio has rolling schedule and first-visit waiver controls",async ({page}) => {
  await signIn(page);
  await page.getByTestId("nav-schedule_rule").click();
  await page.getByRole("button",{name:"New schedule rule"}).click();
  await expect(dialog(page).getByLabel("Publish days ahead",{exact:true})).toHaveValue("56");
  await page.screenshot({path:"artifacts/studio-schedule-rule.png",fullPage:true});
});

test("staff can run and export an operational report",async ({page})=>{
  await signIn(page);
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Reports",exact:true}).click();
  const start=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const through=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
  await page.getByLabel("From",{exact:true}).fill(start);
  await page.getByLabel("Through",{exact:true}).fill(through);
  const response=page.waitForResponse(row=>new URL(row.url()).pathname==="/api/business-report");
  await page.getByRole("button",{name:"Run report",exact:true}).click();
  const result=await response;
  expect(result.ok(),await result.text()).toBeTruthy();
  const report=await result.json() as {metrics:{label:string;value:number}[]};
  expect(report.metrics.length).toBeGreaterThan(1);
  await expect(page.getByText(report.metrics[0].label,{exact:true})).toBeVisible();
  const download=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download CSV",exact:true}).click();
  expect((await download).suggestedFilename()).toBe("business-report.csv");
  await page.screenshot({path:"artifacts/operations-report.png",animations:"disabled",fullPage:true});
});

test("cash-funded recurring passes record separate terms and one receipt per term",async ({page})=>{
  await signIn(page);
  const created=await page.request.post("/api/record",{data:{kind:"pass",title:"Synthetic desk membership",status:"pending",
    data:{customer:fixture.ids.member,location:fixture.ids.site,plan:fixture.ids.plan,period:"month",amount:"50",credits:5}}});
  expect(created.ok(),await created.text()).toBeTruthy();
  const pass=await created.json() as AppRecord;
  await page.goto("/workspace?record="+pass.id);
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await expect(dialog(page).getByRole("heading",{name:"Activate at front desk"})).toBeVisible();
  await page.screenshot({path:"artifacts/studio-cash-term.png",animations:"disabled",fullPage:true});
  const day=(offset:number)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  const form={id:pass.id,key:randomUUID(),from:day(0),through:day(29),tender:"cash",reference:"Cash counter demo"};
  const activated=await page.request.post("/api/studio/cash-term",{data:form});
  expect(activated.ok(),await activated.text()).toBeTruthy();
  expect(await activated.json()).toMatchObject({id:pass.id,status:"active",data:{manual_period:true}});
  const renewal={...form,key:randomUUID(),from:day(30),through:day(59)};
  const renewed=await page.request.post("/api/studio/cash-term",{data:renewal});
  expect(renewed.ok(),await renewed.text()).toBeTruthy();
  expect(await renewed.json()).toMatchObject({id:renewal.key,status:"active",data:{valid_from:day(30),expires_on:day(59)}});
  const replay=await page.request.post("/api/studio/cash-term",{data:renewal});
  expect(replay.ok(),await replay.text()).toBeTruthy();
  const details=await page.request.get("/api/record?id="+renewal.key);
  const receipts=(await details.json()).payments as {tender:string;provider_subscription:string|null}[];
  expect(receipts).toEqual([expect.objectContaining({tender:"cash",provider_subscription:null})]);
});

test("a studio CSV can carry pricing and reports waiver provenance without signing",async ({page})=>{
  await signIn(page);
  const body={vendor:"Mindbody",preview:true,csv:"Client First Name,Client Last Name,Client Email,Pricing Option,Sessions Remaining,Plan Price,Waiver Signed\nAvery,Import,studio-member-csv@example.test,Intro Pack,3,45,Yes"};
  for(const status of ["ready","imported","already imported"]) {
    const response=await page.request.post("/api/studio/import",{data:body});
    expect(response.ok(),await response.text()).toBeTruthy();
    expect((await response.json())[0].status).toBe(status);
    body.preview=false;
  }
  const records=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(records.find(row=>row.kind==="plan"&&row.title==="Intro Pack")).toMatchObject({amount_cents:4500,data:{public:false}});
  expect(records.find(row=>row.kind==="customer"&&row.title==="Avery Import")).toMatchObject({data:{csv_waiver_reported:true,import_source:"Mindbody"}});
});

testWithGuest("an assigned instructor can check in a named attendee and cannot open a different class",async ({page,guest})=>{
  const { admin }=await import("../../lib/database");
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").hostname))
    throw new Error("This role test requires disposable local Supabase.");
  const db=admin();
  const email=uniqueEmail("coach");
  const user=await db.auth.admin.createUser({email,password:fixture.password,email_confirm:true});
  expect(user.error).toBeNull();
  const actor=user.data.user!.id;
  const role=await db.from("app_profiles").insert({id:actor,role:"instructor",name:"Taylor Coach",location_id:fixture.ids.site});
  expect(role.error).toBeNull();
  await signIn(page);
  async function make(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const instructor=await make("instructor","Taylor Coach","active",{location:fixture.ids.site,assignee:actor,capacity:1});
  const session=await make("session","Synthetic instructor class","open",{location:fixture.ids.site,instructor:instructor.id,
    starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,capacity:4});
  const seat=await make("enrollment","Synthetic instructor seat","reserved",{customer:fixture.ids.member,session:session.id});
  await signIn(guest,email);
  expect((await guest.request.get("/api/record?id="+fixture.ids.offer)).status()).toBe(404);
  expect((await guest.request.get("/api/business-report?from=2026-10-01&through=2026-12-31")).status()).toBe(403);
  expect((await guest.request.post("/api/share",{data:{id:seat.id}})).status()).toBe(403);
  expect((await guest.request.post("/api/payments/start",{data:{id:seat.id,purpose:"class"}})).status()).toBe(403);
  expect((await guest.request.post("/api/file",{multipart:{id:seat.id,file:{name:"fixture.png",mimeType:"image/png",
    buffer:Buffer.from([137,80,78,71,13,10,26,10])}}})).status()).toBe(403);
  for (const [route,data] of [["message",{channel:"email",subject:"Synthetic",body:"Synthetic"}],
    ["payments/refund",{payment:randomUUID()}],["payments/start",{purpose:"class"}]] as const) {
    const known=await guest.request.post("/api/"+route,{data:{...data,id:seat.id}});
    const missing=await guest.request.post("/api/"+route,{data:{...data,id:randomUUID()}});
    expect(known.status()).toBe(403);expect(missing.status()).toBe(403);
    expect(await known.json()).toEqual(await missing.json());
  }
  const foreign = await guest.request.post("/api/record",{data:{id:fixture.ids.offer,kind:"enrollment",title:"Foreign record"}});
  const absent = await guest.request.post("/api/record",{data:{id:randomUUID(),kind:"enrollment",title:"Missing record"}});
  expect(foreign.status()).toBe(absent.status());
  expect(await foreign.json()).toEqual(await absent.json());
  await guest.goto("/workspace?record="+session.id);
  await expect(dialog(guest).getByText("Avery Morgan",{exact:true})).toBeVisible();
  await dialog(guest).getByRole("button",{name:"Check in",exact:true}).click();
  await expect(dialog(guest).getByText("Checked in",{exact:true})).toBeVisible();
  const result=(await (await guest.request.get("/api/workspace")).json()).records.find((row:AppRecord)=>row.id===seat.id) as AppRecord;
  expect(result).toMatchObject({status:"checked_in",customer_id:null,amount_cents:0});
  await guest.screenshot({path:"artifacts/instructor-roster.png",animations:"disabled",fullPage:true});
});

testWithGuest("a signed waiver revision follows repeat visits across the roster and member history",async ({page,guest})=>{
  await signIn(page);
  const location=fixture.ids.site;
  async function make(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const waiver=await make("waiver","Studio visit policy","active",{location,body:"Wear studio socks and follow the instructor’s safety guidance."});
  const email=uniqueEmail("casey");
  const member=await make("customer","Casey Finch","active",{location,email});
  const {admin,must,integrationsMode}=await import("../../lib/database");
  expect(integrationsMode()).toBe("demo");
  const db=admin();
  const account=await db.auth.admin.createUser({email,password:fixture.password,email_confirm:true});
  expect(account.error).toBeNull();
  must(await db.from("app_profiles").insert({id:account.data.user!.id,name:member.title,role:"customer",customer_id:member.id}));
  const time=(value:string,days:number)=>new Date(Date.parse(value)+days*86400000).toISOString();
  const session=async (title:string,day:number)=>make("session",title,"open",{location,waiver:waiver.id,capacity:6,
    starts_at:time(fixture.unusedAt,day),ends_at:time(fixture.unusedEnd,day)});
  const book=async (title:string,classId:string)=>make("enrollment",title,"reserved",{session:classId,customer:member.id});
  const first=await book("Casey’s first visit",(await session("First mobility class",1)).id);
  const repeatClass=await session("Repeat mobility class",2);
  const second=await book("Casey’s repeat visit",repeatClass.id);
  await signIn(guest,email);
  expect((await guest.request.post("/api/share",{data:{id:first.id}})).status()).toBe(403);
  const share=await guest.request.post("/api/member/item",{data:{id:first.id}});
  expect(share.ok(),await share.text()).toBeTruthy();
  await guest.goto((await share.json()).url);
  await guest.getByRole("button",{name:"Sign waiver",exact:true}).click();
  await guest.getByLabel("Full name",{exact:true}).fill("Casey Finch");
  await guest.getByText("I agree to the terms shown above.",{exact:true}).click();
  await guest.getByRole("button",{name:"Submit signed waiver",exact:true}).click();
  await expect(guest.getByText("Waiver signed by Casey Finch.",{exact:true})).toBeVisible();

  const revised=await page.request.post("/api/record",{data:{id:waiver.id,kind:waiver.kind,title:waiver.title,version:waiver.version,
    data:{body:"Review the updated studio safety policy before attending."}}});
  expect(revised.ok(),await revised.text()).toBeTruthy();
  const third=await book("Casey’s new revision visit",(await session("Revised policy class",3)).id);
  const history=await page.request.get("/api/studio/member?id="+member.id);
  expect(history.ok(),await history.text()).toBeTruthy();
  const profile=await history.json();
  expect(profile.waiverHistory).toEqual([expect.objectContaining({signedBy:"Casey Finch"})]);
  expect(profile.visits.find((row:{id:string})=>row.id===second.id)?.waiver).toBe(profile.waiverHistory[0].signedAt);
  expect(profile.visits.find((row:{id:string})=>row.id===third.id)?.waiver).toBe("outstanding");
  const attempt=await page.request.post("/api/record",{data:{id:third.id,kind:third.kind,version:third.version,title:third.title,
    status:"checked_in"}});
  expect(attempt.status()).toBe(409);
  await page.goto("/workspace?record="+repeatClass.id);
  const roster=dialog(page).locator(".feed-item").filter({hasText:"Casey Finch"});
  await expect(roster.getByText("Waiver signed",{exact:true})).toBeVisible();
  const checkIn=roster.getByRole("button",{name:"Check in",exact:true});
  await checkIn.scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/repeat-waiver-roster.png",animations:"disabled",fullPage:true});
  await checkIn.click();
  await expect(roster.getByText("Checked in",{exact:true})).toBeVisible();
  await page.goto("/workspace?record="+member.id);
  await dialog(page).getByRole("button",{name:"Member history",exact:true}).click();
  await expect(dialog(page).getByText(/Waiver signed/).first()).toBeVisible();
  await dialog(page).getByRole("heading",{name:"Waiver history",exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/member-waiver-history.png",animations:"disabled",fullPage:true});
});

testWithGuest("customer links and queued customer notices follow the current record",async ({page,guest})=>{
  await signIn(page);
  const {admin,must,integrationsMode}=await import("../../lib/database");
  expect(integrationsMode()).toBe("demo");
  const db=admin();
  async function create(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  async function change(row:AppRecord,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{id:row.id,kind:row.kind,title:row.title,version:row.version,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const member=await create("customer","First contact","active",{email:uniqueEmail("link-member")});
  const next=await create("customer","Second contact","active",{email:uniqueEmail("link-next")});
  const sale=await create("sale","Synthetic sale","open",{customer:member.id,amount:"10"});
  async function share() {
    const response=await page.request.post("/api/share",{data:{id:sale.id}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return ((await response.json()).url as string).split("/").at(-1)!;
  }
  const first=await share();
  const notice=await page.request.post("/api/message",{data:{id:sale.id,channel:"email",subject:"Booking update",
    body:"A synthetic customer update.",link:true}});
  expect(notice.ok(),await notice.text()).toBeTruthy();
  expect((await guest.request.get("/api/portal?token="+first)).ok()).toBeTruthy();
  await change(member,{email:uniqueEmail("corrected")});
  expect((await guest.request.get("/api/portal?token="+first)).status()).toBe(404);
  const second=await share();
  expect((await guest.request.get("/api/portal?token="+second)).ok()).toBeTruthy();
  await change(sale,{customer:next.id});
  expect((await guest.request.get("/api/portal?token="+second)).status()).toBe(404);
  expect((await guest.request.get("/api/portal?token="+await share())).ok()).toBeTruthy();
  const jobs=must(await db.from("app_messages").select("status").eq("record_id",sale.id).eq("subject","Booking update"));
  expect(jobs).toEqual([{status:"suppressed"}]);
});

testWithGuest("recurring billing self-service belongs to the linked checkout account",async ({page,guest})=>{
  await signIn(page);
  const response=await page.request.post("/api/record",{data:{kind:"pass",title:"Synthetic recurring pass",status:"pending",
    data:{customer:fixture.ids.member,period:"month",credits:5,amount:"25"}}});
  expect(response.ok(),await response.text()).toBeTruthy();
  const pass=await response.json() as AppRecord;
  await signIn(guest,fixture.guestEmail);
  const link=await guest.request.post("/api/member/item",{data:{id:pass.id}});
  expect(link.ok()).toBeTruthy();
  const token=((await link.json()).url as string).split("/").at(-1)!;
  const started=await guest.request.post("/api/payments/start",{data:{token,purpose:"membership"}});
  expect(started.ok(),await started.text()).toBeTruthy();
  const {payment}=await started.json();
  expect((await guest.request.post("/api/payments/demo",{data:{token,payment}})).ok()).toBeTruthy();
  const billing=await guest.request.post("/api/payments/subscription",{data:{token,command:"portal"}});
  expect(billing.ok(),await billing.text()).toBeTruthy();
  await signIn(guest,fixture.otherEmail);
  expect((await guest.request.post("/api/payments/subscription",{data:{token,command:"portal"}})).status()).toBe(403);
});

test("signed Stripe checkout and billing events converge when delivery order changes",async ({page})=>{
  const {admin,must,integrationsMode}=await import("../../lib/database");
  expect(integrationsMode()).toBe("demo");
  const db=admin();
  const {default:Stripe}=await import("stripe");
  const stripe=new Stripe("sk_test_local");
  const secret=process.env.STRIPE_WEBHOOK_SECRET!;
  const timestamp=Math.floor(Date.now()/1000);
  const send=async (type:string,object:Record<string,unknown>,eventId=randomUUID(),created=timestamp)=>{
    const payload=JSON.stringify({id:"evt_"+eventId,type,created,data:{object}});
    const signature=stripe.webhooks.generateTestHeaderString({payload,secret});
    const response=await page.request.post("/api/webhooks/stripe",{data:payload,headers:{"content-type":"application/json","stripe-signature":signature}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return (await response.json()).status;
  };
  await signIn(page);
  const response=await page.request.post("/api/record",{data:{kind:"pass",title:"Synthetic payment reconciliation",status:"pending",
    data:{customer:fixture.ids.member,period:"month",credits:5,amount:"25"}}});
  expect(response.ok(),await response.text()).toBeTruthy();
  const pass=await response.json() as AppRecord;
  const started=await page.request.post("/api/payments/start",{data:{id:pass.id,purpose:"membership"}});
  expect(started.ok(),await started.text()).toBeTruthy();
  const {payment}=await started.json();
  const endId=randomUUID(),refundId=randomUUID(),subscription="sub_test_"+payment,intent="pi_test_"+payment, customer="cus_test_"+payment;
  const metadata={payment_id:payment,record_id:pass.id};
  const terminal={id:subscription,metadata,customer};
  const refund={payment_intent:intent,amount_refunded:1000,currency:"usd",customer};
  expect(await send("customer.subscription.deleted",{...terminal,metadata:{...terminal.metadata,record_id:randomUUID()}})).toBe("unmatched");
  expect(await send("charge.refunded",refund,refundId,timestamp-2)).toBe("pending");
  expect(await send("customer.subscription.deleted",terminal,endId,timestamp-1)).toBe("pending");
  const invoice="in_test_"+payment;
  expect(await send("invoice.paid",{id:invoice,billing_reason:"subscription_create",amount_paid:2500,currency:"usd",customer,
    created:timestamp-3,parent:{subscription_details:{subscription,metadata}},payments:{has_more:false,data:[{status:"paid",amount_paid:2500,
      currency:"usd",invoice,payment:{type:"payment_intent",payment_intent:intent}}]}})).toBe("pending");
  expect(await send("checkout.session.completed",{id:"cs_test_"+payment,amount_total:2500,currency:"usd",payment_status:"paid",
    payment_intent:null,subscription,customer,metadata,client_reference_id:pass.id})).toBe("paid");
  const item=must(await db.from("app_records").select("status,data").eq("id",pass.id).single());
  expect(item).toMatchObject({status:"ended",data:{paid_cents:1500}});
  expect(must(await db.from("app_payments").select("amount,refunded").eq("id",payment).single()))
    .toMatchObject({amount:2500,refunded:1000});
  expect(await send("charge.refunded",refund,refundId,timestamp-2)).toBe("duplicate");
  expect(await send("customer.subscription.deleted",terminal,endId,timestamp-1)).toBe("duplicate");

  const created=await page.request.post("/api/record",{data:{kind:"pass",title:"Synthetic checkout ownership",status:"pending",
    data:{customer:fixture.ids.member,period:"month",credits:5,amount:"25"}}});
  expect(created.ok(),await created.text()).toBeTruthy();
  const original=await created.json() as AppRecord;
  const open=await page.request.post("/api/payments/start",{data:{id:original.id,purpose:"membership"}});
  expect(open.ok(),await open.text()).toBeTruthy();
  const oldPayment=(await open.json()).payment, oldMetadata={payment_id:oldPayment,record_id:original.id};
  const reassign=()=>page.request.post("/api/record",{data:{id:original.id,kind:"pass",title:original.title,version:original.version,
    data:{customer:fixture.ids.other}}});
  expect((await reassign()).status()).toBe(409);
  expect(await send("checkout.session.expired",{id:"cs_test_"+oldPayment,amount_total:2500,currency:"usd",metadata:oldMetadata})).toBe("void");
  expect((await reassign()).ok()).toBeTruthy();
  expect(await send("checkout.session.completed",{id:"cs_test_"+oldPayment,amount_total:2500,currency:"usd",payment_status:"paid",
    payment_intent:null,subscription:"sub_test_"+oldPayment,customer:"cus_test_"+oldPayment,metadata:oldMetadata,client_reference_id:original.id})).toBe("needs_review");
  expect(must(await db.from("app_records").select("status,customer_id").eq("id",original.id).single()))
    .toEqual({status:"pending",customer_id:fixture.ids.other});
  expect(must(await db.from("app_payments").select("status").eq("id",oldPayment).single())).toEqual({status:"issue"});
});

testWithGuest("a filtered timetable only submits a visible selected class",async ({page,guest})=>{
  await signIn(page);
  const response=await page.request.post("/api/record",{data:{kind:"session",title:"Filter test class",status:"open",
    data:{location:fixture.ids.site,starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,capacity:5,public:true,amount:"0"}}});
  expect(response.ok(),await response.text()).toBeTruthy();
  const session=await response.json() as AppRecord;
  await guest.setViewportSize({width:390,height:844});
  await guest.goto("/request");
  await guest.getByRole("radio",{name:/Filter test class/}).check();
  await contact(guest,"Booking guest",uniqueEmail("filter"));
  await guest.getByLabel("Date",{exact:true}).fill("2099-01-01");
  await expect(guest.getByText("No sessions match these filters.")).toBeVisible();
  await expect(guest.getByRole("button",{name:"Request a spot",exact:true})).toBeDisabled();
  await expect(guest.getByLabel("Name",{exact:true})).toHaveValue("Booking guest");
  await guest.screenshot({path:"artifacts/booking-filter-empty.png",animations:"disabled",fullPage:true});
  await guest.getByLabel("Date",{exact:true}).fill("");
  await expect(guest.getByRole("radio",{name:/Filter test class/})).not.toBeChecked();
  await guest.getByRole("radio",{name:/Filter test class/}).check();
  await guest.getByRole("button",{name:"Request a spot",exact:true}).click();
  await expect(guest.getByRole("heading",{name:/Enrollment · Filter test class/})).toBeVisible();
  const rows=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(rows.some(row=>row.kind==="enrollment"&&row.parent_id===session.id&&row.status==="reserved")).toBeTruthy();
});

testWithGuest("an accepted public request retries once and guest updates have a bounded window",async ({page,guest})=>{
  await signIn(page);
  const {admin,must,integrationsMode}=await import("../../lib/database");
  expect(integrationsMode()).toBe("demo");
  const db=admin();
  const sessionResponse=await page.request.post("/api/record",{data:{kind:"session",title:"Request retry class",status:"open",
    data:{location:fixture.ids.site,starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,capacity:1,amount:"0",public:true}}});
  expect(sessionResponse.ok()).toBeTruthy();
  const session=await sessionResponse.json() as AppRecord;
  const input={requestId:randomUUID(),mode:"class",offer:session.id,name:"Retry guest",email:uniqueEmail("retry"),data:{}};
  const registration=await guest.request.post("/api/intake",{data:input});
  expect(registration.ok(),await registration.text()).toBeTruthy();
  const first=await registration.json();
  const second=await guest.request.post("/api/intake",{data:input});
  expect(second.ok(),await second.text()).toBeTruthy();
  expect(await second.json()).toEqual(first);
  expect((must(await db.from("app_messages").select("id").eq("record_id",first.id))??[])).toHaveLength(1);
  const token=(first.portal as string).split("/").at(-1)!;
  for(let index=0;index<12;index++) {
    const update=await guest.request.post("/api/portal",{data:{token,command:"message",text:"Synthetic visit update"}});
    expect(update.ok()).toBeTruthy();
  }
  const limited=await guest.request.post("/api/portal",{data:{token,command:"message",text:"Another update"}});
  expect(limited.status()).toBe(429);
  expect((await limited.json()).code).toBe("RATE_LIMIT");
  expect((must(await db.from("app_events").select("id").eq("record_id",first.id).eq("type","guest_message"))??[])).toHaveLength(12);
});

test("staff reservations with a pass require its member and a credit",async ({page})=>{
  await signIn(page);
  async function create(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const pass=await create("pass","One-credit pack","active",{customer:fixture.ids.member,credits:1});
  const session=await create("session","Pass test class","open",{location:fixture.ids.site,starts_at:fixture.unusedAt,
    ends_at:fixture.unusedEnd,capacity:5,amount:"20"});
  const reserve=(customer?:string)=>page.request.post("/api/record",{data:{kind:"enrollment",title:"Pack visit",status:"reserved",
    data:{session:session.id,pass:pass.id,customer,amount:"0"}}});
  for (const invalid of [undefined,fixture.ids.other]) {
    const rejected=await reserve(invalid);
    expect(rejected.status()).toBe(409);
    expect((await rejected.json()).code).toBe("CREDIT");
  }
  const valid=await reserve(fixture.ids.member);
  expect(valid.ok(),await valid.text()).toBeTruthy();
  expect((await valid.json()).amount_cents).toBe(0);
  const exhausted=await reserve(fixture.ids.member);
  expect(exhausted.status()).toBe(409);
  expect((await exhausted.json()).code).toBe("CREDIT");
  const detail=await (await page.request.get("/api/record?id="+pass.id)).json();
  expect(detail.creditsUsed).toBe(1);
  const rows=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(rows.filter(row=>row.kind==="enrollment"&&row.parent_id===session.id)).toHaveLength(1);
});

testWithGuest("guest enrollment and waiver evidence stay scoped to the attendee",async ({page,guest})=>{
  await signIn(page);
  async function create(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const location=fixture.ids.site;
  const email=uniqueEmail("guest-waiver");
  const member=await create("customer","Existing member","active",{location,email});
  const waiver=await create("waiver","First visit terms","active",{location,body:"Follow the studio safety guidance."});
  const session=await create("session","Guest waiver class","open",{location,waiver:waiver.id,capacity:5,public:true,
    starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd});
  const original=await create("enrollment","Member reservation","reserved",{customer:member.id,session:session.id});
  const direct=await page.request.post("/api/record",{data:{kind:"enrollment",title:"Unsigned attendance",status:"checked_in",
    data:{customer:member.id,session:session.id}}});
  expect(direct.status()).toBe(409);
  expect((await direct.json()).code).toBe("WAIVER");
  const completion=await page.request.post("/api/record",{data:{id:original.id,kind:original.kind,title:original.title,
    version:original.version,status:"completed"}});
  expect(completion.status()).toBe(409);
  expect((await completion.json()).code).toBe("WAIVER");
  const registration=await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"class",offer:session.id,
    name:"New guest",email,phone:"+14155550124",smsConsent:true,data:{}}});
  expect(registration.ok(),await registration.text()).toBeTruthy();
  const result=await registration.json() as {id:string;portal:string};
  const workspace=await (await page.request.get("/api/workspace")).json() as {records:AppRecord[]};
  const row=workspace.records.find(item=>item.id===result.id)!;
  expect(row.customer_id).not.toBe(member.id);
  const guestContact=workspace.records.find(item=>item.id===row.customer_id)!;
  expect(guestContact.location_id).toBe(location);
  expect(guestContact.data).toMatchObject({sms_consent:false,sms_consent_review_required:true});
  expect(row.data.sms_requested_phone).toBe("+14155550124");
  expect(workspace.records.find(item=>item.id===member.id)?.data.sms_consent).toBe(false);
  await guest.goto(result.portal);
  await guest.getByRole("button",{name:"Sign waiver",exact:true}).click();
  await guest.getByLabel("Full name",{exact:true}).fill("New guest");
  await guest.getByLabel("I agree to the terms shown above.").check();
  await guest.getByRole("button",{name:"Submit signed waiver",exact:true}).click();
  await expect(guest.getByText("Waiver signed by New guest.",{exact:true})).toBeVisible();
  const history=await (await page.request.get("/api/studio/member?id="+member.id)).json();
  expect(history.visits.find((visit:{id:string})=>visit.id===original.id)?.waiver).toBe("outstanding");
  const assigned=await page.request.post("/api/record",{data:{id:row.id,kind:row.kind,title:row.title,version:row.version,
    status:"checked_in",data:{customer:member.id}}});
  expect(assigned.status()).toBe(409);
  expect((await assigned.json()).code).toBe("WAIVER");
  await signIn(guest,fixture.scopedEmail);
  expect((await guest.request.get("/api/studio/member?id="+row.customer_id)).ok()).toBeTruthy();
  expect((await guest.request.get("/api/studio/member?id="+fixture.ids.other)).status()).toBe(404);
  await guest.goto("/workspace/print?id="+session.id);
  await expect(guest.getByText("New guest",{exact:true})).toBeVisible();
});

test("an instructor-only occurrence change queues one notice and stays on that roster",async ({page})=>{
  const {admin,must}=await import("../../lib/database");
  const db=admin();
  await signIn(page);
  const location=fixture.ids.site;
  async function make(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const original=await make("instructor","Jamie Lear","active",{location,capacity:1});
  const substitute=await make("instructor","Taylor Orton","active",{location,capacity:1});
  const asDate=(value:string,days:number)=>new Date(Date.parse(value)+days*86400000).toISOString();
  const slot=async (title:string,days:number)=>make("session",title,"open",{location,instructor:original.id,capacity:6,
    starts_at:asDate(fixture.unusedAt,days),ends_at:asDate(fixture.unusedEnd,days)});
  const first=await slot("Saturday mobility lab",4);
  const next=await slot("Next Saturday mobility lab",11);
  const child=await make("enrollment","Morgan mobility booking","reserved",{session:first.id,customer:fixture.ids.member});
  const other=await make("enrollment","Following week mobility booking","reserved",{session:next.id,customer:fixture.ids.member});
  const input={id:first.id,kind:first.kind,title:first.title,version:first.version,data:{instructor:substitute.id}};
  const response=await page.request.post("/api/record",{data:input});
  expect(response.ok(),await response.text()).toBeTruthy();
  expect((await page.request.post("/api/record",{data:input})).status()).toBe(409);
  const notifications=must(await db.from("app_messages").select("record_id,body,studio_portal_token")
    .in("record_id",[child.id,other.id]).like("dedup_key","studio-session:%"));
  expect(notifications).toEqual([{record_id:child.id,body:expect.stringContaining("Taylor Orton"),studio_portal_token:expect.any(String)}]);
  const token=notifications?.[0]?.studio_portal_token as string;
  expect((await page.request.get("/api/portal?token="+token)).ok()).toBeTruthy();
  await page.goto("/workspace?record="+first.id);
  await dialog(page).getByRole("button",{name:"Activity",exact:true}).click();
  await expect(dialog(page).getByText(/1 registration notice/)).toBeVisible();
  await page.screenshot({path:"artifacts/class-roster-notice.png",animations:"disabled",fullPage:true});
});

test("an occupied future class moves its roster and holds only to an available time",async ({page})=>{
  const {admin,must,integrationsMode}=await import("../../lib/database");
  expect(integrationsMode()).toBe("demo");
  const db=admin();
  await signIn(page);
  const location=fixture.ids.site;
  const shift=(value:string,days:number)=>new Date(Date.parse(value)+days*86400000).toISOString();
  async function create(kind:string,title:string,status:string,data:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:{kind,title,status,data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const room=await create("room","Rescheduling room","active",{location,capacity:1,guest_capacity:8});
  const pass=await create("pass","Rescheduling pack","active",{customer:fixture.ids.member,credits:2});
  const session=await create("session","Occupied class","open",{location,room:room.id,capacity:4,amount:"20",
    starts_at:shift(fixture.unusedAt,14),ends_at:shift(fixture.unusedEnd,14)});
  const conflict=await create("session","Unavailable room slot","open",{location,room:room.id,capacity:4,
    starts_at:shift(fixture.unusedAt,15),ends_at:shift(fixture.unusedEnd,15)});
  const reserved=await create("enrollment","Pass reservation","reserved",{session:session.id,customer:fixture.ids.member,pass:pass.id});
  const held=await create("enrollment","Held reservation","payment_due",{session:session.id,customer:fixture.ids.other});
  const waiting=await create("enrollment","Waiting registration","waitlisted",{session:session.id,customer:fixture.ids.member});
  const move=(version:number,starts_at:string,ends_at:string,site=location)=>page.request.post("/api/record",{data:{
    id:session.id,kind:session.kind,title:session.title,version,data:{starts_at,ends_at,location:site}}});
  expect((await move(session.version,conflict.starts_at!,conflict.ends_at!)).status()).toBe(409);
  const begins=shift(fixture.unusedAt,16),finishes=shift(fixture.unusedEnd,16);
  const moved=await move(session.version,begins,finishes);
  expect(moved.ok(),await moved.text()).toBeTruthy();
  const latest=await moved.json() as AppRecord;
  expect((await move(session.version,begins,finishes)).status()).toBe(409);
  expect((await move(latest.version,begins,finishes,fixture.ids.remote)).status()).toBe(409);
  const children=must(await db.from("app_records").select("id,starts_at,ends_at,hold_until,status,version").eq("parent_id",session.id))!;
  expect(children).toHaveLength(3);
  for (const child of children) {
    expect(new Date(child.starts_at).toISOString()).toBe(begins);
    expect(new Date(child.ends_at).toISOString()).toBe(finishes);
  }
  expect(children.find(row=>row.id===held.id)?.hold_until).toBe(held.hold_until);
  const allocations=must(await db.from("app_allocations").select("record_id,starts_at,ends_at,expires_at").eq("resource_id",session.id))!;
  expect(allocations).toHaveLength(2);
  for (const allocation of allocations) expect(new Date(allocation.starts_at).toISOString()).toBe(begins);
  expect(allocations.find(row=>row.record_id===held.id)?.expires_at).toBe(held.hold_until);
  expect((must(await db.from("app_credit_uses").select("enrollment_id").eq("pass_id",pass.id))??[])).toEqual([{enrollment_id:reserved.id}]);
  const notices=must(await db.from("app_messages").select("record_id").in("record_id",[reserved.id,held.id,waiting.id])
    .like("dedup_key","studio-session:%"))!;
  expect(notices.map(row=>row.record_id).sort()).toEqual([reserved.id,held.id,waiting.id].sort());
  const attendance=children.find(row=>row.id===reserved.id)!;
  const check=await page.request.post("/api/record",{data:{id:reserved.id,kind:reserved.kind,title:reserved.title,
    version:attendance.version,status:"checked_in"}});
  expect(check.ok(),await check.text()).toBeTruthy();
  expect((await move(latest.version,shift(fixture.unusedAt,17),shift(fixture.unusedEnd,17))).status()).toBe(409);
});

test("standalone vendor pricing and member files preview and import twice without duplicates",async ({page})=>{
  await signIn(page);
  const formats=[
    {vendor:"Mindbody",name:"Mindbody standalone pack",email:uniqueEmail("mb-member"),price:4400,
      columns:["Pricing Option","Price","Billing Frequency","Class Credits","Valid Days"],
      member:["Client First Name","Client Last Name","Client Email","Pricing Option","Visits Remaining","Last Expiration Date","Waiver Signed"]},
    {vendor:"Momence",name:"Momence standalone pack",email:uniqueEmail("mo-member"),price:5900,
      columns:["Subscription Name","Subscription Price","Recurring Interval","Package Size","Valid Days"],
      member:["Customer First Name","Customer Last Name","Customer Email","Subscription Name","Credits Left","End Date","Waiver Signed"]},
    {vendor:"Walla",name:"Walla standalone pack",email:uniqueEmail("wa-member"),price:6400,
      columns:["Plan Name","Plan Price","Billing Interval","Visits Included","Valid Days"],
      member:["Client First Name","Client Last Name","Client Email","Plan Name","Remaining Credits","Expiration Date","Waiver Signed"]},
  ];
  for(const {vendor,name,email,price,columns,member} of formats) {
    const pricing=columns.join(",")+"\n"+[name,price/100,"Monthly",9,80].join(",");
    const balances=member.join(",")+"\n"+[vendor,"Operator",email,name,4,"2028-02-18","yes"].join(",");
    for(const csv of [pricing,balances]) {
      for(const [preview,status] of [[true,"ready"],[false,"imported"],[false,"already imported"]] as const) {
        const result=await page.request.post("/api/studio/import",{data:{vendor,csv,preview}});
        expect(result.ok(),await result.text()).toBeTruthy();
        expect((await result.json())[0]).toMatchObject({status});
      }
    }
  }
  const rows=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  for(const item of formats) {
    const plans=rows.filter(row=>row.kind==="plan"&&row.title===item.name);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({amount_cents:item.price,data:{period:"month",credits:9,public:false}});
    const members=rows.filter(row=>row.kind==="customer"&&row.data.email===item.email);
    expect(members).toHaveLength(1);
    expect(members[0].data.csv_waiver_reported).toBe(true);
    expect(rows.filter(row=>row.kind==="pass"&&row.customer_id===members[0].id)).toEqual([
      expect.objectContaining({data:expect.objectContaining({plan:plans[0].id,credits:4,period:"once"})}),
    ]);
  }
  await page.getByRole("button",{name:"Import studio records",exact:true}).click();
  await page.getByLabel("Export format").selectOption("Walla");
  await page.getByLabel("Report type").selectOption("pricing");
  await page.getByLabel("CSV file",{exact:true}).setInputFiles({name:"walla-price-options.csv",mimeType:"text/csv",
    buffer:Buffer.from("Plan Name,Plan Price,Billing Interval,Visits Included\nSpring Flow,55,Monthly,6")});
  await page.getByRole("button",{name:"Preview",exact:true}).click();
  await expect(page.getByText(/Spring Flow.*ready/)).toBeVisible();
  await page.screenshot({path:"artifacts/studio-pricing-import.png",animations:"disabled",fullPage:true});
});

testWithGuest("studio owners can follow setup and members only see their own attendance",async ({page,guest})=>{
  await signIn(page);
  await page.getByRole("button",{name:"Studio setup",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Studio setup",exact:true})).toBeVisible();
  await expect(page.getByText("3 of 3 steps ready.")).toBeVisible();
  await page.screenshot({path:"artifacts/studio-setup.png",animations:"disabled",fullPage:true});
  await page.getByRole("button",{name:"Open studio settings"}).click();
  await expect(page.getByRole("heading",{name:"Studios",exact:true})).toBeVisible();

  const {admin,must}=await import("../../lib/database");
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").hostname))
    throw new Error("The attendance fixture requires disposable local data.");
  const db=admin();
  const member=randomUUID(), email=uniqueEmail("attendance");
  must(await db.from("app_records").insert({id:member,kind:"customer",title:"Robin Studio Member",status:"active"}));
  const account=await db.auth.admin.createUser({email,password:fixture.password,email_confirm:true});
  if(account.error||!account.data.user)throw new Error("The synthetic member could not be created.");
  must(await db.from("app_profiles").insert({id:account.data.user.id,role:"customer",active:true,
    name:"Robin Studio Member",customer_id:member}));
  const today=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date());
  const onDay=(offset:number)=>new Date(Date.parse(today+"T20:00Z")-offset*86400000).toISOString();
  for(const [offset,status,customer] of [[7,"checked_in",member],[14,"completed",member],[21,"cancelled",member],
    [7,"checked_in",fixture.ids.other]] as const) {
    must(await db.from("app_records").insert({kind:"enrollment",title:customer===member?"Attendance fixture":"Private other member",
      status,customer_id:customer,location_id:fixture.ids.site,starts_at:onDay(offset)}));
  }
  await signIn(guest,email);
  await expect(guest.getByRole("button",{name:"Studio setup",exact:true})).toHaveCount(0);
  await expect(guest.getByText("Private other member",{exact:true})).toHaveCount(0);
  const progress=guest.getByRole("region",{name:"Attendance progress"});
  await expect(progress.locator("dd").nth(0)).toHaveText("2");
  await expect(progress.locator("dd").nth(1)).toHaveText("2 weeks");
  await expect(progress.locator("dd").nth(2)).toHaveText("2 weeks");
  await progress.getByText("Visits by week",{exact:true}).click();
  await progress.scrollIntoViewIfNeeded();
  await guest.screenshot({path:"artifacts/attendance-progress.png",animations:"disabled",fullPage:true});
});

test("staff filter historical reports and cohorts by session type",async ({page})=>{
  await signIn(page);
  const {admin,must}=await import("../../lib/database");
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").hostname))
    throw new Error("The workshop report fixture requires disposable local data.");
  const db=admin();
  const workshop=randomUUID(), session=randomUUID(), location=fixture.ids.site;
  const date="2020-02-04", time=date+"T19:00:00Z";
  must(await db.from("app_records").insert([
    {id:workshop,kind:"session",title:"Archived in report history · Alignment workshop",status:"completed",location_id:location,
      starts_at:time,data:{type:"Workshop",capacity:8}},
    {id:session,kind:"session",title:"Ordinary flexibility class",status:"completed",location_id:location,
      starts_at:time,data:{type:"Class",capacity:5}},
  ]));
  must(await db.from("app_records").insert([
    {kind:"enrollment",title:"Recorded workshop attendance",status:"checked_in",location_id:location,parent_id:workshop,
      customer_id:fixture.ids.member,starts_at:time,data:{}},
    {kind:"enrollment",title:"Other class attendance",status:"checked_in",location_id:location,parent_id:session,
      customer_id:fixture.ids.other,starts_at:time,data:{}},
  ]));
  const response=await page.request.get("/api/business-report?from="+date+"&through="+date+"&sessionType=Workshop");
  expect(response.ok(),await response.text()).toBeTruthy();
  const report=await response.json();
  expect(report.metrics).toEqual(expect.arrayContaining([{label:"Check-ins",value:1},{label:"Seats offered",value:8},
    {label:"First visits in period",value:1}]));
  expect(report.rows.map((row:{title:string})=>row.title)).toEqual(expect.arrayContaining([
    "Archived in report history · Alignment workshop","Recorded workshop attendance",
  ]));
  expect(report.rows).toHaveLength(2);
  await page.getByRole("button",{name:"Reports",exact:true}).click();
  await page.getByLabel("From",{exact:true}).fill(date);
  await page.getByLabel("Through",{exact:true}).fill(date);
  await page.getByRole("combobox",{name:"Session type"}).selectOption("Workshop");
  await page.getByRole("button",{name:"Run report",exact:true}).click();
  await expect(page.getByText("Recorded workshop attendance",{exact:true})).toBeVisible();
  await expect(page.getByText("Other class attendance",{exact:true})).toHaveCount(0);
  await page.screenshot({path:"artifacts/workshop-history.png",animations:"disabled",fullPage:true});
});
