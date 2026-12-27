import type { Metadata } from "next";
import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { defaultZone } from "@/lib/records";

type RequestProps = {searchParams:Promise<{mode?:string;offer?:string;pass?:string}>};

export async function generateMetadata({searchParams}:RequestProps):Promise<Metadata> {
  const {pass} = await searchParams;
  return {
    title:"Book a Class or Membership | Studio Booking",
    description:"Book a class or appointment, or choose a studio pass or membership.",
    ...(pass !== undefined ? {robots:{index:false,follow:false}} : {}),
  };
}

export default async function RequestPage({searchParams}:RequestProps) {
  const params = await searchParams;
  return <><PublicHeader/><nav className="public-member-access" aria-label="Member access">
    <a href="/sign-in">Member sign in</a></nav><PublicRequest initialMode={params.mode} initialOffer={params.offer} pass={params.pass} defaultZone={defaultZone}/></>;
}
