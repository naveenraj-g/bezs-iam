/**
 * Seed script: the "backend-service" organization role, for the users that BACKEND services sign in as.
 *
 *   pnpm seed:backend-service-role        (uses DATABASE_URL from process env)
 *   pnpm seed:backend-service-role:dev    (loads .env first)
 *
 * WHY: there is no client-credentials flow yet, so a background service (today the notice sender; later maybe the
 * AI agents) gets its token by signing in as an ordinary user. Such a user has this role. It has NO app and NO menu:
 * nobody uses it through the console, it only carries FHIR permissions.
 *
 * TEMPORARY by design. When client credentials arrive, each service gets its own client and its own narrow scopes,
 * and this role and its users go away. Until then keep it as small as the services need: add a permission to
 * SERVICE_GRANTS below only when a service really needs it, and say which service in the comment.
 *
 * Idempotent. Role permissions are MERGED into the existing ones, never replaced. Members are not touched: create
 * the user and add it to the organization with this role yourself.
 */

import { PrismaClient } from "../prisma/generated/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { randomUUID } from "crypto";

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? "" });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const ORG_SLUG = "kumaran-gastro-and-liver-care-center";
const ROLE = "backend-service";

/**
 * { FHIR resource: actions }. Each line names the service that needs it.
 *   communication  notice sender: reads the messages waiting to be sent and records what happened (no create, no delete;
 *                  the console creates them)
 *   patient        notice sender: reads the recipient's name and email or phone
 */
const SERVICE_GRANTS: Record<string, string[]> = {
  communication: ["read", "update"],
  patient: ["read"],
};

async function main() {
  const org = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!org) throw new Error(`Organization "${ORG_SLUG}" not found. Check ORG_SLUG at the top of this script.`);
  console.log(`\n  Organization: "${org.name}" (${org.id})`);

  const existing = await prisma.organizationRole.findFirst({ where: { organizationId: org.id, role: ROLE } });
  // Parse up front so malformed JSON aborts instead of being overwritten.
  const permissionMap: Record<string, string[]> = existing ? (JSON.parse(existing.permission) as Record<string, string[]>) : {};

  // Every resource and action must exist, exactly as seed:app-admin-fhir would create them (that script is tied to one
  // organisation and may not have been run on this database). Existing ones are left as they are.
  for (const [name, actions] of Object.entries(SERVICE_GRANTS)) {
    const resource = await prisma.resource.upsert({
      where: { name },
      create: { name, description: `${name} API resource` },
      update: {},
    });
    for (const action of actions) {
      const key = `${name}:${action}`;
      await prisma.resourceAction.upsert({
        where: { key },
        create: { resourceId: resource.id, name: `${name} ${action}`, key, description: `${action} on ${name}` },
        update: {},
      });
    }
    permissionMap[name] = [...new Set([...(permissionMap[name] ?? []), ...actions])];
    console.log(`  Grant: ${name} [${permissionMap[name].join(", ")}]`);
  }

  const permission = JSON.stringify(permissionMap);
  if (existing) await prisma.organizationRole.update({ where: { id: existing.id }, data: { permission } });
  else await prisma.organizationRole.create({ data: { id: randomUUID(), organizationId: org.id, role: ROLE, permission } });

  console.log(`\n✓ Role "${ROLE}" ${existing ? "updated" : "created"} in "${org.name}". Create the service user and add it with this role.\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
