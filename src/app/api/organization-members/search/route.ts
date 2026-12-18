import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/modules/server/auth-provider/auth";
import { getUserPermissions } from "@/modules/server/utils/getUserPermissions";
import { prisma } from "../../../../../prisma/db";
import type { Prisma } from "../../../../../prisma/generated/prisma";

// ------------------------------------------------------------------ //
// GET /api/organization-members/search?kind=patient|staff&q=&role=&userId=&limit=10&offset=0
//
// One page of the members of the CALLER'S active organization, searched by name or email. Better Auth's
// list-members cannot search by name. The organization always comes from the session, never from the request.
//
//   kind=patient  members who have the "patient" role; needs patient:link
//   kind=staff    everyone who is more than a patient; needs practitioner:link
//   userId        that one member of the organization, whatever their roles (kind still decides the permission)
//
// Response 200: { members: [{ userId, name, email, role }], total, roles }
//   total  matches of the whole query; roles  every role found among this kind (for filter buttons)
// ------------------------------------------------------------------ //

const PATIENT = "patient";
const PERMISSION = { patient: "patient:link", staff: "practitioner:link" } as const;

const QuerySchema = z.object({
  kind: z.enum(["patient", "staff"]),
  q: z.string().trim().max(100).default(""),
  role: z.string().regex(/^[A-Za-z0-9_-]{0,64}$/).default(""),
  userId: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  offset: z.coerce.number().int().min(0).default(0),
});

/** `member.role` is a comma separated list: matches a member who has exactly this role among theirs. */
const hasRole = (role: string): Prisma.MemberWhereInput => ({
  OR: [{ role }, { role: { startsWith: `${role},` } }, { role: { endsWith: `,${role}` } }, { role: { contains: `,${role},` } }],
});

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizationId = (session.session as typeof session.session & { activeOrganizationId?: string | null })
    .activeOrganizationId;
  if (!organizationId) {
    return NextResponse.json({ error: "No active organization" }, { status: 400 });
  }

  const parsed = QuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid query" }, { status: 400 });
  }
  const { kind, q, role, userId, limit, offset } = parsed.data;

  const permissions = await getUserPermissions(session.user.id, organizationId);
  if (!permissions.has(PERMISSION[kind])) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const ofKind: Prisma.MemberWhereInput =
    kind === "patient" ? { organizationId, ...hasRole(PATIENT) } : { organizationId, role: { not: PATIENT } };

  const where: Prisma.MemberWhereInput = userId
    ? { organizationId, userId }
    : {
        AND: [
          ofKind,
          role ? hasRole(role) : {},
          q ? { user: { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } } : {},
        ],
      };

  const [rows, total, roleSets] = await Promise.all([
    prisma.member.findMany({
      where,
      select: { userId: true, role: true, user: { select: { name: true, email: true } } },
      orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
      skip: offset,
      take: limit,
    }),
    prisma.member.count({ where }),
    prisma.member.groupBy({ by: ["role"], where: ofKind }),
  ]);

  const roles = [...new Set(roleSets.flatMap((row) => row.role.split(",").map((item) => item.trim()).filter(Boolean)))].sort();

  return NextResponse.json({
    members: rows.map((row) => ({ userId: row.userId, name: row.user.name, email: row.user.email, role: row.role })),
    total,
    roles,
  });
}
