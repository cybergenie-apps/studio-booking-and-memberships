import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

const ci = process.argv.includes("--ci");
const envPath = ".env.local";
const existing = existsSync(envPath) ? parseEnv(readFileSync(envPath,"utf8")) : null;
function isLocalHttp(origin) {
  const url = URL.parse(origin ?? "");
  return url?.protocol === "http:" && ["127.0.0.1","localhost"].includes(url.hostname);
}
if (existing && (existing.INTEGRATIONS_MODE !== "demo" || !isLocalHttp(existing.NEXT_PUBLIC_SUPABASE_URL))) {
  throw new Error("Move your existing hosted .env.local before setting up the local demo.");
}

const executable = resolve("node_modules",".bin",process.platform === "win32" ? "supabase.cmd" : "supabase");
const redact = (text) => text
  .replace(/(\b[A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD)[A-Z0-9_]*=)(?:"[^"]*"|'[^']*'|[^\s,}]+)/g,"$1[redacted]")
  .replace(/eyJ[\w.-]{30,}|sb_(?:secret|publishable)_[\w.-]+|postgres(?:ql)?:\/\/\S+/g,"[redacted]");
function cli(args) {
  const result = spawnSync(executable,args,{encoding:"utf8",maxBuffer:4*1024*1024,
    env:{...process.env,SUPABASE_INTERNAL_IMAGE_REGISTRY:process.env.SUPABASE_INTERNAL_IMAGE_REGISTRY || "ghcr.io"}});
  if (result.status !== 0) {
    const diagnostics = [result.stderr,result.stdout].filter(Boolean).map((output) => redact(output).trim().slice(-2150));
    throw new Error(diagnostics.join("\n") || redact(result.error?.message || "Supabase CLI failed."));
  }
  return result.stdout;
}

console.log("Starting local Supabase and initializing the v1 schema…");
const excluded = "studio,imgproxy,postgres-meta,realtime,edge-runtime,logflare,vector,supavisor";
cli(ci ? ["start","--exclude",excluded] : ["start"]);
console.log("Local services started. Reading the demo connection settings…");
const status = cli(["status","-o","env"]);
const values = Object.fromEntries(status.split(/\r?\n/).map((line) => line.match(/^([A-Z_]+)=["']?([^"']*)["']?$/)).filter(Boolean).map((match) => [match[1],match[2]]));
const api = values.API_URL ?? values.SUPABASE_URL;
const anon = values.PUBLISHABLE_KEY ?? values.ANON_KEY;
const service = values.SECRET_KEY ?? values.SERVICE_ROLE_KEY;
if (!api || !anon || !service) throw new Error("Could not find the local URL, publishable key, or service key in Supabase status.");
if (!isLocalHttp(api)) throw new Error("The local demo requires a loopback Supabase URL.");

const token = () => randomBytes(32).toString("hex");
const current = existing ?? {};
const environment = {
  APP_URL:current.APP_URL || "http://127.0.0.1:3000",
  APP_TIMEZONE:"America/Los_Angeles",
  NEXT_PUBLIC_SUPABASE_URL:api,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:anon,
  SUPABASE_SERVICE_ROLE_KEY:service,
  APP_LINK_SECRET:current.APP_LINK_SECRET || token(),
  CRON_SECRET:current.CRON_SECRET || token(),
  STRIPE_WEBHOOK_SECRET:current.STRIPE_WEBHOOK_SECRET || "whsec_local_" + token(),
  TWILIO_ACCOUNT_SID:"AC" + "0".repeat(32),
  TWILIO_AUTH_TOKEN:token(),
  TWILIO_PHONE_NUMBER:"+14155550120",
  TWILIO_VOICE_FORWARD_TO:"+14155550121",
  GOOGLE_SIGN_IN_ENABLED:"false",
  INTEGRATIONS_MODE:"demo",
};
function dotenvAssignment(key,value) {
  for (const quote of ["","'",'"',"`"]) {
    if (quote && value.includes(quote)) continue;
    const assignment = key+"="+quote+value+quote;
    const parsed = parseEnv(assignment);
    if (Object.keys(parsed).length===1 && parsed[key]===value) return assignment;
  }
  throw new Error("Could not preserve the local setting "+key+" in .env.local.");
}
writeFileSync(envPath,Object.entries(environment).map(([key,value])=>dotenvAssignment(key,value)).join("\n")+"\n",{mode:0o600});
const seed = spawnSync("npm",["run","demo:seed"],{stdio:"inherit",env:{...process.env,...environment},shell:process.platform==="win32"});
if (seed.status !== 0) process.exit(seed.status ?? 1);
console.log("Local demo ready. Use npm run dev and open " + environment.APP_URL + ".");
