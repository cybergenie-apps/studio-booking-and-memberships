import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

if (existsSync(".env.local")) loadEnvFile(".env.local");
function loopbackUrl(value:string|undefined) {
  try {
    const url = new URL(value ?? "");
    if (url.protocol === "http:" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname) &&
        !url.username && !url.password && url.href === url.origin+"/") return url;
  } catch {
    // Invalid configuration is reported without printing the input URL.
  }
}

const app = loopbackUrl(process.env.APP_URL);
const database = loopbackUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
if (process.env.INTEGRATIONS_MODE !== "demo" || process.env.VERCEL_ENV === "production" || !app || !database) {
  throw new Error("Browser tests require demo mode and loopback app and Supabase URLs. Run the local demo setup first.");
}
if (app.hostname === "localhost") app.hostname = "127.0.0.1";
process.env.APP_URL = app.origin;
const hostname = app.hostname === "[::1]" ? "::1" : app.hostname;
const port = Number(app.port || 80);

export default defineConfig({
  testDir:"tests/browser",
  fullyParallel:false,
  workers:1,
  timeout:120000,
  expect:{timeout:10000},
  reporter:[["list"],["html",{open:"never"}]],
  use:{
    baseURL:app.origin,headless:true,actionTimeout:12000,navigationTimeout:25000,trace:"retain-on-failure",screenshot:"only-on-failure",
    viewport:{width:1360,height:940},
    channel:process.env.PLAYWRIGHT_CHROME === "1" ? "chrome" : undefined,
    launchOptions:process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:undefined,
  },
  webServer:{
    command:`npm run build && npm run start -- --hostname ${hostname} --port ${port}`,
    wait:{stdout:/\bReady in \d/},timeout:300000,reuseExistingServer:false,
    stdout:"pipe",stderr:"pipe",
  },
});
