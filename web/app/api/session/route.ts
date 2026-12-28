import { getSessionEmail } from "../../lib/session";

export async function GET(request: Request) {
  const email = await getSessionEmail(request);
  return Response.json({ email }, { headers: { "Cache-Control": "no-store" } });
}
