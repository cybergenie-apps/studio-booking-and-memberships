import type { Metadata } from "next";
import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { defaultZone, definition } from "@/lib/records";

type Props = {searchParams:Promise<Record<string,string|string[]|undefined>>};

export async function generateMetadata({searchParams}:Props):Promise<Metadata> {
  const params=await searchParams;
  const mode=definition.intake.find(item=>item.key===params.mode)??definition.intake[0];
  return {title:mode.label+" | Cyber Genie",description:mode.description,
    ...("pass" in params?{robots:{index:false,follow:false}}:{})};
}

export default async function RequestPage({searchParams}:Props) {
  const params = await searchParams;
  const pass=typeof params.pass==="string" && /^[A-Za-z0-9_-]{32,128}$/.test(params.pass)?params.pass:undefined;
  return <><PublicHeader/><nav className="public-member-access" aria-label="Member access">
    <a href="/sign-in">Member sign in</a></nav><PublicRequest initialMode={typeof params.mode==="string"?params.mode:undefined}
      initialOffer={typeof params.offer==="string"?params.offer:undefined} pass={pass} invalidPass={"pass" in params && !pass}
      defaultZone={defaultZone}/></>;
}
