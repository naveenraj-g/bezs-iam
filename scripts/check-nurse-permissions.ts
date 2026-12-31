/**
 * READ-ONLY check: does the "nurse" organization role hold every permission hms-console's nurse pages use? Writes nothing.
 *
 *   pnpm check:nurse-permissions        (uses DATABASE_URL from process env)
 *   pnpm check:nurse-permissions:dev    (loads .env first)
 *
 * Prints what is missing (and exits with 1), or "OK". The expected list is the one in seed-nurse-menu.ts (FHIR_GRANTS and the
 * menu items): keep the two in step when a nurse page starts using another FHIR resource. Missing ones: run
 * `seed:nurse-menu` (and `seed:app-admin-fhir` first if a FHIR resource itself is missing), then sign in again.
 */

import { PrismaClient } from "../prisma/generated/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? "" });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const ORG_SLUG = "kumaran-gastro-and-liver-care-center";
const ROLE = "nurse";

const EXPECTED: Record<string, string[]> = {
  // menu keys (resource = the menu item's slug)
  "nurse-outpatient": ["read"],
  "nurse-inpatient": ["read"],
  // FHIR resources
  patient: ["read"],
  practitioner: ["read"],
  practitioner_role: ["read"],
  appointment: ["read"],
  encounter: ["create", "read"],
  observation: ["create", "read", "update"],
  location: ["read"],
  medication_request: ["read"],
  medication_administration: ["create", "read", "update"],
  medication_dispense: ["read"],
};

async function main() {
  const org = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!org) throw new Error(`Organization "${ORG_SLUG}" not found.`);
  const role = await prisma.organizationRole.findFirst({ where: { organizationId: org.id, role: ROLE } });
  if (!role) throw new Error(`Role "${ROLE}" not found in "${org.name}": run seed:nurse-menu.`);
  const held = JSON.parse(role.permission) as Record<string, string[]>;

  let missing = 0;
  for (const [name, actions] of Object.entries(EXPECTED)) {
    const lacking = actions.filter((action) => !(held[name] ?? []).includes(action));
    if (lacking.length > 0) {
      missing += lacking.length;
      console.log(`  MISSING  ${name}: ${lacking.join(", ")}`);
    }
  }

  // The FHIR resources must also be linked to the nurse app, or the app's token does not carry them.
  const app = await prisma.app.findUnique({ where: { slug: "nurse" } });
  if (!app) console.log('  MISSING  app "nurse"');
  else {
    const linked = new Set((await prisma.appResource.findMany({ where: { appId: app.id }, include: { resource: true } })).map((link) => link.resource.name));
    for (const name of Object.keys(EXPECTED)) {
      if (!name.startsWith("nurse-") && !linked.has(name)) {
        missing += 1;
        console.log(`  NOT LINKED to the nurse app: ${name}`);
      }
    }
  }

  const extra = Object.keys(held).filter((name) => !(name in EXPECTED));
  if (extra.length > 0) console.log(`  (also held, not used by the nurse pages: ${extra.join(", ")})`);
  console.log(missing === 0 ? `\nOK: the "${ROLE}" role has every permission the nurse pages use.` : `\n${missing} problem(s). Run seed:nurse-menu, then sign in again.`);
  process.exitCode = missing === 0 ? 0 : 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
