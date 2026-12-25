import { NextResponse } from "next/server";
import { getArtifacts, handle } from "@/lib/server";

export const POST = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) =>
  NextResponse.json(await getArtifacts().acceptPending(Number((await params).id) || 0)),
);
