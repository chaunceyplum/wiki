import { redirect } from "next/navigation";
import { getWiki } from "@/lib/server";

export const dynamic = "force-dynamic";

export default async function Index() {
  const home = await getWiki().findPage("home");
  redirect(home ? "/wiki/home" : "/new?title=Home");
}
