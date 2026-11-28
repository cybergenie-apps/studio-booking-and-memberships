import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { defaultZone } from "@/lib/records";

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;offer?:string;pass?:string}>}) {
  const params = await searchParams;
  return <><PublicHeader/><nav className="public-member-access" aria-label="Member access">
    <a href="/sign-in">Member sign in</a></nav><PublicRequest initialMode={params.mode} initialOffer={params.offer} pass={params.pass} defaultZone={defaultZone}/></>;
}
