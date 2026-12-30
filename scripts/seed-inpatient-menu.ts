/**
 * Seed script: Inpatient app (admissions and beds) + menu, resource, actions, and the permissions of the "inpatient-coordinator" organization
 * role.
 *
 *   pnpm seed:inpatient-menu        (uses DATABASE_URL from process env)
 *   pnpm seed:inpatient-menu:dev    (loads .env first)
 *
 * Idempotent. Role permissions are MERGED into the existing ones, never replaced. The organization must exist, and the
 * FHIR resources too (seed:app-admin-fhir); the script warns for any that are missing. It creates the role only: the
 * user is added and given the role in IAM by hand.
 *
 * The app slug "inpatient" is the first URL segment in hms-console (/inpatient/...).
 *
 * Menu structure:
 *   INPATIENT (group)
 *     ├─ Admissions     (stays waiting for a bed, patients to admit; the coordinator admits and discharges)
 *     └─ Wards and beds (every ward, room and bed and who is in it)
 */

import { PrismaClient } from "../prisma/generated/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { randomUUID } from "crypto";

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? "" });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const APP = { slug: "inpatient", name: "Inpatient", description: "Inpatient admissions, wards and beds" };
const ORG_SLUG = "kumaran-gastro-and-liver-care-center";
const ROLE = "inpatient-coordinator";
/** Owns the menu permission keys. */
const MENU_RESOURCE = "inpatient-app";

/**
 * FHIR permissions of the inpatient coordinator, as { resource: actions }. Admissions are inpatient Encounters (class IMP,
 * part of the visit's outpatient Encounter): the coordinator reads the doctors' requests, admits (planned to in progress),
 * cancels, discharges and admits patients directly. Beds are Locations: read to list and pick, update to mark a bed
 * occupied, being cleaned or free. practitioner: find the coordinator's own profile (the pages need the account linked).
 * Everything is written through the gateway with the coordinator's own token.
 */
const FHIR_GRANTS: Record<string, string[]> = {
  patient: ["read"],
  practitioner: ["read"],
  encounter: ["create", "read", "update"],
  location: ["read", "update"],
};

/** Resources created here if missing (none: the coordinator only uses FHIR resources). */
const OWN_RESOURCES: Record<string, string[]> = {};

/** HMS server permissions granted to the coordinator role (none: everything uses the FHIR permissions above). */
const HMS_GRANTS: Record<string, string[]> = {};

/** `slug` is unique per app and is the permission key prefix; `icon` must exist in hms-console's nav-icon.tsx. */
const MENU_GROUPS = [
  {
    label: "Inpatient",
    slug: "inpatient-care",
    items: [
      { label: "Admissions", slug: "inpatient-admissions", href: "/inpatient/admissions", icon: "clipboard-list" },
      { label: "Wards and beds", slug: "inpatient-beds", href: "/inpatient/beds", icon: "bed-double" },
    ],
  },
];

const ALL_ITEMS = MENU_GROUPS.flatMap((group) => group.items);

async function main() {
  const org = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!org) throw new Error(`Organization "${ORG_SLUG}" not found. Check ORG_SLUG at the top of this script.`);

  const app = await prisma.app.upsert({
    where: { slug: APP.slug },
    create: { ...APP, isActive: true },
    update: { name: APP.name, description: APP.description, isActive: true },
  });

  const resource = await prisma.resource.upsert({
    where: { name: MENU_RESOURCE },
    create: { name: MENU_RESOURCE, description: "Inpatient pages" },
    update: { description: "Inpatient pages" },
  });
  await prisma.appResource.upsert({
    where: { appId_resourceId: { appId: app.id, resourceId: resource.id } },
    create: { appId: app.id, resourceId: resource.id },
    update: {},
  });

  for (const [groupIndex, group] of MENU_GROUPS.entries()) {
    const groupNode = await prisma.appMenuNode.upsert({
      where: { appId_slug: { appId: app.id, slug: group.slug } },
      create: { appId: app.id, label: group.label, slug: group.slug, type: "GROUP", order: groupIndex, isVisible: true, permissionKeys: [] },
      update: { parentId: null, label: group.label, order: groupIndex, isVisible: true },
    });

    for (const [order, item] of group.items.entries()) {
      const key = `${item.slug}:read`;
      const node = { parentId: groupNode.id, label: item.label, href: item.href, icon: item.icon, order, isVisible: true, permissionKeys: [key] };
      await prisma.appMenuNode.upsert({
        where: { appId_slug: { appId: app.id, slug: item.slug } },
        create: { appId: app.id, slug: item.slug, type: "ITEM", ...node },
        update: node,
      });
      await prisma.resourceAction.upsert({
        where: { key },
        create: { resourceId: resource.id, name: item.label, key, description: `Open the ${item.label} page` },
        update: { name: item.label },
      });
      console.log(`  Menu: ${group.label} / ${item.label} → ${item.href} [${key}]`);
    }
  }

  for (const [name, actions] of Object.entries(OWN_RESOURCES)) {
    const own = await prisma.resource.upsert({
      where: { name },
      create: { name, description: `${name} API resource` },
      update: {},
    });
    for (const action of actions) {
      const key = `${name}:${action}`;
      await prisma.resourceAction.upsert({
        where: { key },
        create: { resourceId: own.id, name: `${name} ${action}`, key, description: `${action} on ${name}` },
        update: {},
      });
    }
    console.log(`  Resource: ${name} (${actions.join(", ")})`);
  }

  const existing = await prisma.organizationRole.findFirst({ where: { organizationId: org.id, role: ROLE } });
  // Parse up front so malformed JSON aborts instead of being overwritten.
  const permissionMap: Record<string, string[]> = existing ? (JSON.parse(existing.permission) as Record<string, string[]>) : {};
  const grant = (name: string, actions: string[]) => {
    permissionMap[name] = [...new Set([...(permissionMap[name] ?? []), ...actions])];
  };

  for (const item of ALL_ITEMS) grant(item.slug, ["read"]);
  for (const [name, actions] of Object.entries(FHIR_GRANTS)) {
    const fhir = await prisma.resource.findUnique({ where: { name } });
    if (!fhir) {
      console.warn(`  WARN: FHIR resource "${name}" not found, not granted. Run seed:app-admin-fhir, then re-run.`);
      continue;
    }
    await prisma.appResource.upsert({
      where: { appId_resourceId: { appId: app.id, resourceId: fhir.id } },
      create: { appId: app.id, resourceId: fhir.id },
      update: {},
    });
    grant(name, actions);
  }

  for (const [name, actions] of Object.entries(HMS_GRANTS)) {
    const own = await prisma.resource.findUnique({ where: { name } });
    if (!own) continue;
    await prisma.appResource.upsert({
      where: { appId_resourceId: { appId: app.id, resourceId: own.id } },
      create: { appId: app.id, resourceId: own.id },
      update: {},
    });
    grant(name, actions);
  }

  const permission = JSON.stringify(permissionMap);
  if (existing) await prisma.organizationRole.update({ where: { id: existing.id }, data: { permission } });
  else await prisma.organizationRole.create({ data: { id: randomUUID(), organizationId: org.id, role: ROLE, permission } });

  console.log(`\n✓ App "${APP.name}", role "${ROLE}" ${existing ? "updated" : "created"} in "${org.name}".`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
