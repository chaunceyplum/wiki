import { NextResponse } from "next/server";
import { getWriter, handle } from "@/lib/server";

type Ctx = { params: Promise<{ slug: string }> };

/** The page with client details taken out, as it would be sent to the model. */
export const GET = handle(async (_req: Request, { params }: Ctx) => NextResponse.json(await getWriter().source((await params).slug)));
