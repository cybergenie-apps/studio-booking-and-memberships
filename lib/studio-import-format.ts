import { z } from "zod";
import { readCsv } from "./csv";
import { e164,moneyCents } from "./validation";

export const studios=["Mindbody","Momence","Walla"] as const;
export type StudioSource=typeof studios[number];

const aliases:Record<StudioSource,{email:string[];first:string[];last:string[];pass:string[];balance:string[]}> = {
  Mindbody:{email:["client email","E-Mail"],first:["Client First Name"],last:["Client Last Name"],
    pass:["Pricing Option","Pricing Option Name"],balance:["Sessions Remaining","Remaining Visits"]},
  Momence:{email:["customer email","member email"],first:["member first name"],last:["member last name"],
    pass:["Pass Name","Membership Name","Product"],balance:["Sessions Left","Credits Left"]},
  Walla:{email:["client e-mail","client email"],first:["client first name"],last:["client last name"],
    pass:["Plan","Pricing Plan","Pass Name"],balance:["Remaining Credits","Visits Left"]},
};

function header(value:string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g,"");
}

export function studioCsvRows(vendor:StudioSource,csv:string) {
  return readCsv(csv,{requireTitle:false,limit:200}).map((source,index)=>{
    const row=new Map(Object.entries(source).map(([label,value])=>[header(label),value]));
    const get=(keys:string[])=>keys.map(key=>row.get(header(key))).find(value=>!!value) ?? "";
    const mapping=aliases[vendor];
    const email=get([...mapping.email,"Email","Email address"]).toLowerCase();
    const name=get(["Full Name","Name","Client Name"]) ||
      [get([...mapping.first,"First Name"]),get([...mapping.last,"Last Name"])].filter(Boolean).join(" ");
    const pack=get([...mapping.pass,"Class pack"]);
    const credits=get([...mapping.balance,"Remaining","Credits remaining"]);
    const balance=credits===""?null:Number(credits);
    const phone=get(["Mobile Phone","Phone","Phone Number"]);
    let expiry=get(["Expires On","Expiration","Expiry","Expiration Date"]);
    if(/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(expiry)) {
      const [month,day,year]=expiry.split("/");
      expiry=year+"-"+month.padStart(2,"0")+"-"+day.padStart(2,"0");
    }
    const price=get(["Price","Plan Price","Pass Price","Pricing Option Price"]).replace(/^\$|,/g,"");
    const cadence=get(["Billing cadence","Billing interval","Billing period"]).toLowerCase();
    const planPeriod=/year|annual/.test(cadence)?"year":/month/.test(cadence)?"month":"once";
    let priceIssue="";
    try {if(price)moneyCents(price);}
    catch {priceIssue="Enter the plan price in USD with at most two decimals.";}
    const waiver=/^(true|yes|signed|1)$/i.test(get(["Waiver Signed","Liability Waiver","Waiver"]));
    const issue=!z.email().safeParse(email).success?"A valid member email is required.":
      !name?"A member name is required.":pack && (balance==null || !Number.isInteger(balance) || balance<0 || balance>10000)
        ?"A class pack needs a whole remaining credit balance.":
      expiry && !z.iso.date().safeParse(expiry).success?"Use YYYY-MM-DD for pack expiry.":
      phone && !e164(phone)?"Use a phone number with a country code.":priceIssue;
    return {row:index+2,name,email,pack,balance,waiver,expiry,phone,issue,price,planPeriod};
  });
}
