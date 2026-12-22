import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { admin, integrationsMode, must } from "../../lib/database";
import { definition } from "../../lib/definition";

const botHeaders = {"User-Agent":"Googlebot"};
const robots = /<meta name="robots" content="noindex, nofollow"\s*\/?\s*>/;
const fixture=JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {ownerEmail:string;scopedEmail:string;password:string;ids:Record<string,string>};

test("booking metadata describes the public mode and private routes use noindex", async ({page}) => {
  for (const mode of definition.intake) {
    const response=await page.request.get("/request?mode="+mode.key,{headers:botHeaders});
    expect(response.ok()).toBeTruthy();
    const body=await response.text();
    expect(body).toContain(`<title>${mode.label} | Cyber Genie</title>`);
    expect(body).toContain(`<meta name="description" content="${mode.description}"`);
    expect(body).not.toMatch(robots);
  }
  const dummy="synthetic-pass-fixture-"+"a".repeat(32);
  for (const path of ["/request?pass="+dummy,"/request?pass", "/request?pass=bad", "/request?pass=&pass="+dummy,
    "/request?mode=plan&pass="+dummy,"/sign-in","/sign-in?expired=1","/portal/"+dummy,"/workspace","/workspace/print"]){
    const response=await page.request.get(path,{headers:botHeaders});
    expect(response.ok()).toBeTruthy();
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    const body=await response.text();
    expect(body).toMatch(robots);
    expect(body.match(/<(?:title|meta|link)[^>]*>/g)?.join(" ")??"").not.toContain(dummy);
  }
  for (const path of ["/api/workspace","/api/portal?token="+dummy]) {
    const response=await page.request.get(path);
    expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    expect(response.headers()["cache-control"]).toContain("no-store");
  }
  const callback=await page.request.get("/auth/callback",{maxRedirects:0});
  expect(callback.status()).toBe(303);
  expect(callback.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  expect(callback.headers()["cache-control"]).toContain("no-store");
  expect(callback.headers()["referrer-policy"]).toBe("no-referrer");
  await page.goto("/request?pass=&pass="+dummy);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content","noindex, nofollow");
  await expect(page.getByText("This pass link is invalid.",{exact:false})).toBeVisible();
  await expect(page.getByRole("button",{name:"Request a spot"})).toBeDisabled();
});

test("private downloads maintain response policy and equivalent denials",async({page})=>{
  expect(integrationsMode()).toBe("demo");
  const db=admin();
  const signIn=async(email:string)=>{
    await page.goto("/sign-in");
    await page.getByLabel("Email",{exact:true}).fill(email);
    await page.getByLabel("Password",{exact:true}).fill(fixture.password);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible({timeout:30000});
  };
  const assertHeaders=(headers:Record<string,string>)=>{
    expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(headers["cache-control"]).toContain("no-store");
    expect(headers["referrer-policy"]).toBe("no-referrer");
  };
  const foreign=randomUUID();
  let uploaded:{id:string;path:string}|undefined;
  try {
    await signIn(fixture.ownerEmail);
    const report=await page.request.get("/api/export?kind=customer");
    expect(report.ok()).toBeTruthy();assertHeaders(report.headers());
    const attach=await page.request.post("/api/file",{multipart:{id:fixture.ids.primary,file:{name:"synthetic.pdf",
      mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\nSynthetic test\n")}}});
    expect(attach.ok(),await attach.text()).toBeTruthy();
    uploaded=must(await db.from("app_files").select("id,path").eq("id",(await attach.json()).id).single())!;
    const file=await page.request.get("/api/file?id="+uploaded.id,{maxRedirects:0});
    expect(file.status()).toBe(303);assertHeaders(file.headers());
    must(await db.from("app_files").insert({id:foreign,record_id:fixture.ids.remote,path:"synthetic/"+foreign,
      filename:"fixture.pdf",mime:"application/pdf"}));
    await signIn(fixture.scopedEmail);
    const denied=await page.request.get("/api/file?id="+foreign,{maxRedirects:0});
    const missing=await page.request.get("/api/file?id="+randomUUID(),{maxRedirects:0});
    expect(denied.status()).toBe(404);expect(missing.status()).toBe(404);
    expect(await denied.json()).toEqual(await missing.json());
  } finally {
    if(uploaded){must(await db.storage.from("app-files").remove([uploaded.path]));must(await db.from("app_files").delete().eq("id",uploaded.id));}
    must(await db.from("app_files").delete().eq("id",foreign));
  }
});

test("published plan facts and booking widget indexing are accurate", async ({page}) => {
  expect(integrationsMode()).toBe("demo");
  const db=admin(), location=randomUUID(), plan=randomUUID();
  try {
    must(await db.from("app_records").insert({id:location,kind:"location",title:"Synthetic studio",status:"active",
      data:{embed_origins:"https://studio.example.test",timezone:"America/Los_Angeles"}}));
    must(await db.from("app_records").insert({id:plan,kind:"plan",title:"Synthetic unlimited plan",status:"active",location_id:location,
      amount_cents:0,data:{public:true,period:"year",unlimited:true}}));
    await page.setViewportSize({width:390,height:844});
    await page.goto("/request?mode=plan&offer="+plan);
    await expect(page.getByRole("radio",{name:/Foundations Membership.*Monthly.*5 class credits.*\$50\.00/})).toBeVisible();
    const offer=page.getByRole("radio",{name:/Synthetic unlimited plan.*Yearly.*Unlimited classes.*Free/});
    await expect(offer).toBeChecked();
    await page.screenshot({path:"artifacts/public-plans-mobile.png",animations:"disabled",fullPage:true});
    await page.setViewportSize({width:1360,height:940});
    await expect(offer).toBeVisible();
    await page.screenshot({path:"artifacts/public-plans-desktop.png",animations:"disabled",fullPage:true});
    for (const [path,status] of [["/embed",400],["/embed?location="+randomUUID(),404],["/embed?location="+location,200]] as const) {
      const response=await page.request.get(path);
      expect(response.status()).toBe(status);
      expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
      expect(response.headers()["cache-control"]).toContain("no-store");
      expect(response.headers()["referrer-policy"]).toBe("no-referrer");
      expect(response.headers()["content-security-policy"]).toContain(status===200?"frame-ancestors https://studio.example.test":"frame-ancestors 'none'");
      if (status===200) expect(await response.text()).toContain("mode=plan&amp;offer="+plan);
    }
  } finally {
    must(await db.from("app_records").delete().eq("id",plan));
    must(await db.from("app_records").delete().eq("id",location));
  }
});
