import type { Env } from "./types";

export async function handleCustosStaffLink(request: Request, env: Env) {
  const subject = request.headers.get("x-ftops-custos-subject");
  if (!subject || subject.length > 255 || /[\s,]/.test(subject)) {
    return new Response(null, { status: 400 });
  }
  if (request.method === "POST") {
    const email = request.headers.get("x-ftops-staff-email");
    if (!email || email.length > 254 || !/^[^@\s,]+@[^@\s,]+$/.test(email)) {
      return new Response(null, { status: 400 });
    }

    // Enroll only an existing account. An existing subject or email always wins,
    // so simultaneous callbacks cannot replace a previously verified link.
    await env.DB.prepare(
      `INSERT INTO custos_staff_links(subject, email)
       SELECT ?, MIN(email) FROM users WHERE email = ? COLLATE NOCASE AND ops_enabled = 1
       HAVING COUNT(DISTINCT email) = 1
       ON CONFLICT DO NOTHING`
    )
      .bind(subject, email)
      .run();
  } else if (request.method !== "GET") {
    return new Response(null, { status: 405 });
  }

  const link = await env.DB.prepare(
    `SELECT link.email FROM custos_staff_links link WHERE link.subject = ? AND EXISTS (
       SELECT 1 FROM users WHERE users.email = link.email COLLATE BINARY AND users.ops_enabled = 1
     )`
  )
    .bind(subject)
    .first<{ email: string }>();
  if (!link) return new Response(null, { status: 404 });
  return Response.json(link, { headers: { "Cache-Control": "no-store" } });
}
