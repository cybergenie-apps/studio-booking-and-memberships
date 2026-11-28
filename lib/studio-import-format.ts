import { z } from "zod";
import { readCsv } from "./csv";
import { e164,moneyCents } from "./validation";

export const studios=["Mindbody","Momence","Walla"] as const;
export const studioImportFormats=["auto","members","pricing"] as const;
export type StudioSource=typeof studios[number];
export type StudioImportFormat=typeof studioImportFormats[number];

const aliases:Record<StudioSource,{email:string[];first:string[];last:string[];pass:string[];balance:string[]}> = {
  Mindbody:{email:["Client Email","E-Mail"],first:["Client First Name"],last:["Client Last Name"],
    pass:["Pricing Option","Pricing Option Name","Pricing Options"],balance:["Sessions Remaining","Remaining Visits","Visits Remaining"]},
  Momence:{email:["Customer Email","Member Email"],first:["Member First Name","Customer First Name"],last:["Member Last Name","Customer Last Name"],
    pass:["Pass Name","Subscription Name","Membership Name","Package Name","Product"],balance:["Sessions Left","Credits Left","Remaining Use Count"]},
  Walla:{email:["Client E-Mail","Client Email"],first:["Client First Name"],last:["Client Last Name"],
    pass:["Plan","Pricing Plan","Plan Name","Pass Name"],balance:["Remaining Credits","Visits Left","Remaining Visits"]},
};

function header(value:string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g,"");
}

export function studioCsvRows(vendor:StudioSource,csv:string,format:StudioImportFormat="auto") {
  const inputs=readCsv(csv,{requireTitle:false,limit:200});
  const mapping=aliases[vendor];
  const emailKeys=[...mapping.email,"Email","Email address"];
  const headings=new Set(Object.keys(inputs[0]??{}).map(header));
  const kind=format==="auto"?(emailKeys.some(key=>headings.has(header(key)))?"members":"pricing"):format;
  return inputs.map((source,index)=>{
    const row=new Map(Object.entries(source).map(([label,value])=>[header(label),value]));
    const get=(keys:string[])=>keys.map(key=>row.get(header(key))).find(value=>!!value) ?? "";
    const email=get(emailKeys).toLowerCase();
    const name=get(["Full Name","Name","Client Name","Member Name","Customer Name"]) ||
      [get([...mapping.first,"First Name"]),get([...mapping.last,"Last Name"])].filter(Boolean).join(" ");
    const pack=get([...mapping.pass,"Class pack",...(kind==="pricing"?["Name","Title"]:[])]);
    const credits=get([...mapping.balance,"Remaining","Credits remaining"]);
    const balance=credits===""?null:Number(credits);
    const units=get(["Total Credits","Class Credits","Visits Included","Session Count","Package Size","Credits","Number of Visits"]);
    const planCredits=units && !/^unlimited$/i.test(units)?Number(units):0;
    const phone=get(["Mobile Phone","Phone","Phone Number","Mobile Phone Number"]);
    let expiry=get(["Expires On","Expiration","Expiry","Expiration Date","Last Expiration Date","End Date"]);
    if(/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(expiry)) {
      const [month,day,year]=expiry.split("/");
      expiry=year+"-"+month.padStart(2,"0")+"-"+day.padStart(2,"0");
    }
    const price=get(["Price","Plan Price","Pass Price","Pricing Option Price","Price USD","Retail Price","Subscription Price"])
      .replace(/^USD\s*|^\$|,/gi,"");
    const cadence=get(["Billing cadence","Billing interval","Billing period","Billing Frequency","Recurring Interval","Renewal Period"]).toLowerCase();
    const planPeriod=/year|annual/.test(cadence)?"year":/month/.test(cadence)?"month":"once";
    const duration=get(["Valid Days","Duration Days","Expires After Days"]);
    const days=duration?Number(duration):90;
    const unlimited=/^(true|yes|unlimited|1)$/i.test(get(["Unlimited","Unlimited Classes","Unlimited Visits"]))||/^unlimited$/i.test(units);
    let planIssue="";
    try {if(price)moneyCents(price);}
    catch {planIssue="Enter the plan price in USD with at most two decimals.";}
    if(!planIssue && price && cadence && !/year|annual|month|once|one.time|fixed|prepaid/i.test(cadence)) planIssue="Use one-time, monthly, or annual billing.";
    if(!planIssue && price && (!Number.isInteger(planCredits)||planCredits<0||planCredits>10000)) planIssue="Enter the plan’s whole class-credit count.";
    if(!planIssue && price && (!Number.isInteger(days)||days<1||days>3650)) planIssue="Enter a validity of 1 to 3650 days.";
    const currency=get(["Currency","Currency Code","Currency Iso Code"]);
    if(!planIssue && price && currency && currency.toUpperCase()!=="USD") planIssue="This installation imports USD pricing.";
    const waiver=/^(true|yes|signed|1)$/i.test(get(["Waiver Signed","Liability Waiver","Waiver"]));
    const memberIssue=!z.email().safeParse(email).success?"A valid member email is required.":
      !name?"A member name is required.":pack && (balance==null || !Number.isInteger(balance) || balance<0 || balance>10000)
        ?"A class pack needs a whole remaining credit balance.":
      expiry && !z.iso.date().safeParse(expiry).success?"Use YYYY-MM-DD for pack expiry.":
      phone && !e164(phone)?"Use a phone number with a country code.":"";
    const issue=kind==="members"?(memberIssue||planIssue):(!pack || !price?"A plan name and USD price are required.":planIssue);
    return {kind,row:index+2,name,email,pack,balance,waiver,expiry,phone,issue,price,planPeriod,planCredits,days,unlimited};
  });
}
